import {spawn} from 'node:child_process'
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,readSync,watch,writeFileSync} from 'node:fs'
import {once} from 'node:events'
import {isAbsolute,join} from 'node:path'
import * as membership from './membership.mjs'
import {finishTurn,prompt,turnSchema} from './turn-protocol.mjs'
import {key} from '../src/shared/key.mjs'
import {jsonHash,requireThat as check} from '../src/research/files.mjs'
import {isClientBlocker,pinDrifted,validateClientPin} from '../src/research/client-pin.mjs'

function persist(file,content) {
  const fd=openSync(file,'wx',0o600)
  try {writeFileSync(fd,content);fsyncSync(fd)} finally {closeSync(fd)}
}
function alive(worker) {
  const match=/^pid-(\d+)-/.exec(worker)
  if (!match) return true
  try {process.kill(Number(match[1]),0);return true} catch (e) {return e.code!=='ESRCH'}
}

// The watcher reads only appended bytes. A notification is a hint, never
// evidence of completion. The bound terminal parser still checks the full file.
function watchOutput(file,client,ready,done) {
  let offset=0,partial='',observed=false
  const scan=()=>{
    let fd
    try {
      fd=openSync(file,'r')
      const buf=Buffer.alloc(16384)
      let size
      while ((size=readSync(fd,buf,0,buf.length,offset))) {
        offset+=size
        partial+=buf.toString('latin1',0,size)
      }
    } catch {return} finally {if (fd!==undefined) closeSync(fd)}
    const last=partial.lastIndexOf('\n')
    if (last<0) return
    const lines=partial.slice(0,last)
    partial=partial.slice(last+1)
    const complete=client==='codex'?/"type"\s*:\s*"turn\.completed"/:/"event"\s*:\s*"result"/
    const start=client==='codex'?/"type"\s*:\s*"turn\.started"/:/"event"\s*:\s*"init"/
    if (complete.test(lines)) done()
    else if (!observed && start.test(lines)) {observed=true;ready()}
  }
  const watcher=watch(file,{persistent:false},scan)
  watcher.on('error',()=>watcher.close())
  return watcher
}

// The CLI writes to a file descriptor, not a pipe owned by the supervisor.
// A restarted reader can recover the final turn without invoking the model again.
export function memberPort({db, root, spec, onChange, confirm, now=Date.now, inspect: liveInspect}, offline) {
  const live=db.status().environment==='member'
  check(live ? !offline : offline?.fixture===true && typeof offline.inspect==='function' &&
    typeof offline.command==='function', 'Separate test and member transports')
  const inspect=live ? (liveInspect ?? membership.inspectReady) : offline.inspect
  const command=live ? membership.commandFor:offline.command
  const boundSpec=(()=>{
    if (!live) return spec
    const dbPin=db.clientPins?.()?.[spec.client]
    validateClientPin(spec.client,dbPin,spec)
    if (spec.pin!==undefined) check(jsonHash(spec.pin)===jsonHash(dbPin),'Pinned client mismatch')
    return Object.freeze({
      client:spec.client,
      ...(spec.model!==undefined&&{model:spec.model}),
      pin:Object.freeze({...dbPin,evidence:Object.freeze({...dbPin.evidence})})
    })
  })()
  const active=new Map()
  let stopped=false,resumed
  const releaseWatch=()=>{resumed?.watcher.close();resumed=null}
  const changed=(ticket,source)=>{
    if (!stopped && !db.closed && db.pending()?.ticket.offer===ticket.offer) onChange(ticket,source)
  }
  const paths=t=>{
    check(/^[0-9A-F]{20}$/.test(t.offer),'Invalid local ticket')
    const dir=join(root,t.offer)
    return {dir,cwd:join(dir,'empty'),stream:join(dir,'stream.ndjson'),err:join(dir,'diagnostic.log'),
      schema:join(dir,'format.json'),absent:join(dir,'not-started'),done:join(dir,'closed'),
      release:join(dir,'release')}
  }
  const activeOffer=ticket=>{
    if (stopped || db.closed || now()>=ticket.until) return null
    const pending=db.pending()
    return pending && !pending.claimed && pending.ticket.offer===ticket.offer ? pending : null
  }
  async function preflight(ticket) {
    let ok
    try {
      ok=await inspect(boundSpec)
    } catch (e) {
      if (isClientBlocker(e?.code)) {
        db.blockClient(ticket,{code:e.code,client:boundSpec.client,id:key()})
        return {blocked:true}
      }
      throw e
    }
    if (!ok?.eligible) {
      if (isClientBlocker(ok?.code)) {
        db.blockClient(ticket,{code:ok.code,client:boundSpec.client,id:key()})
        return {blocked:true}
      }
      return {blocked:false,signal:{type:'auth-required',id:key()}}
    }
    if (live ? (!ok.pin || pinDrifted(boundSpec.pin,ok.pin)) :
        (boundSpec.pin && ok.pin && pinDrifted(boundSpec.pin,ok.pin))) {
      db.blockClient(ticket,{code:'client-drift',client:boundSpec.client,id:key()})
      return {blocked:true}
    }
    return {blocked:false}
  }
  async function notify(ticket) {
    releaseWatch()
    if (!activeOffer(ticket)) return
    const first=await preflight(ticket)
    if (first.blocked) return
    if (first.signal) return first.signal
    if (!activeOffer(ticket)) return
    let proof
    if (confirm) {
      try {
        proof=await confirm(ticket)
      } catch (e) {
        if (isClientBlocker(e?.code)) {
          db.blockClient(ticket,{code:e.code,client:e.client??'codex',id:key()})
          return
        }
        throw e
      }
      if (proof===false || !activeOffer(ticket)) return
      if (live) {
        try {
          membership.assertDispatchPin(boundSpec)
        } catch (e) {
          if (isClientBlocker(e?.code)) {
            db.blockClient(ticket,{code:e.code,client:boundSpec.client,id:key()})
            return
          }
          throw e
        }
      }
    }
    if (!activeOffer(ticket)) return
    const files=paths(ticket)
    const worker='pid-'+process.pid+'-'+key()
    const claim=db.take(ticket,worker,proof)
    if (!claim) return
    const {request}=claim
    let fd,err,child,watcher
    const absent=reason=>{
      if (!existsSync(files.absent)) {
        mkdirSync(files.cwd,{recursive:true,mode:0o700})
        persist(files.absent,reason)
      }
      changed(ticket,'absent')
    }
    try {
      mkdirSync(files.cwd,{recursive:true,mode:0o700})
      persist(files.schema,JSON.stringify(turnSchema(request)))
      fd=openSync(files.stream,'wx',0o600)
      err=openSync(files.err,'wx',0o600)
      try {
        watcher=watchOutput(files.stream,boundSpec.client,()=>{
          if (!stopped && !db.closed && db.pending()?.ticket.offer===ticket.offer)
            db.signal(ticket,{type:'client-ready',id:ticket.offer})
        },()=>changed(ticket,'output'))
      } catch { /* Child exit and the next reconciliation still read the stream. */ }
      let invocation
      try {
        invocation=live
          ? command(boundSpec,files.schema,prompt(request),{requirePin:true})
          : command(boundSpec,files.schema,prompt(request),request)
        check(typeof invocation?.file==='string' && isAbsolute(invocation.file),
          'Refusing to launch non-absolute client executable')
      } catch (e) {
        if (isClientBlocker(e?.code)) {
          db.blockClient(claim.ticket,{code:e.code,client:boundSpec.client,id:key()})
          return
        }
        throw e
      }
      const triggerAt=now()
      if (stopped || triggerAt>=ticket.until || !db.claimed(claim.ticket,{metadataOnly:true})) {
        absent('cancelled')
        return
      }
      child=spawn(invocation.file,invocation.args,{shell:false,windowsHide:true,
        stdio:['pipe',fd,err],env:membership.privateEnv(),cwd:files.cwd})
      active.set(ticket.offer,child)
      const timer=setTimeout(()=>child.kill(),Math.max(1,Math.min(2147483647,request.header.deadline-now())))
      child.on('error',()=>{if (!child.pid) absent('spawn failed')})
      child.stdin.on('error',()=>{})
      child.on('close',code=>{
        clearTimeout(timer)
        watcher?.close()
        active.delete(ticket.offer)
        if (stopped && !existsSync(files.dir)) return
        persist(files.done,JSON.stringify({code,at:now()}))
        changed(ticket,'closed')
      })
      await once(child,'spawn')
      if (stopped || now()>=ticket.until || !db.claimed(claim.ticket,{metadataOnly:true})) {
        child.kill()
        absent('no input released')
        return
      }
      persist(files.release,JSON.stringify({offer:ticket.offer,pid:child.pid,triggerAt}))
      if (now()>=ticket.until || !db.claimed(claim.ticket,{metadataOnly:true})) {
        child.kill()
        absent('no input released')
        return
      }
      child.stdin.end(invocation.stdin)
      return {type:'delivered',id:ticket.offer,triggerAt}
    } catch (e) {
      if (isClientBlocker(e?.code)) {
        db.blockClient(claim.ticket,{code:e.code,client:boundSpec.client,id:key()})
        return
      }
      if (!child?.pid) absent('launch failed')
      else throw e
    } finally {
      if (!child?.pid) watcher?.close()
      if (fd!==undefined) closeSync(fd)
      if (err!==undefined) closeSync(err)
    }
  }
  async function read(pending) {
    const {ticket,claimed,worker}=pending
    // Local invocation always acquires the ticket before spawning the process.
    if (!claimed) return now()<pending.due?null:{proof:{kind:'undelivered',id:key()}}
    const files=paths(ticket)
    const negative={proof:{kind:'not-started',worker,id:key()}}
    const absent=existsSync(files.absent) ||
      (!pending.delivery && !alive(worker) && !existsSync(files.release))
    if (!existsSync(files.stream)) return absent?negative:null
    // Establish that the single output channel has closed before inspecting
    // the final bytes. A dead host alone is never proof of a failed client.
    const closed=existsSync(files.done)
    let lost=false
    if (!closed && !alive(worker) && existsSync(files.release)) {
      const issued=JSON.parse(readFileSync(files.release,'utf8'))
      lost=issued.offer===ticket.offer && Number.isSafeInteger(issued.pid) && issued.pid>0 &&
        !alive('pid-'+issued.pid+'-')
    }
    if (!closed && !lost && !absent && !active.has(ticket.offer) && resumed?.offer!==ticket.offer) {
      releaseWatch()
      try {
        resumed={offer:ticket.offer,watcher:watchOutput(files.stream,boundSpec.client,()=>{},
          ()=>changed(ticket,'recovered-output'))}
      } catch { /* The next read still checks the durable stream. */ }
    }
    const bytes=readFileSync(files.stream)
    const text=bytes.toString('utf8')
    const result=membership.finalEvent(boundSpec.client,text)
    if (result || closed || lost || absent) releaseWatch()
    const claim=db.claimed(ticket)
    if (!claim) return null
    const evidence=membership.clientEvidence(boundSpec.client,text)
    const serviceModel=typeof evidence?.serviceModel==='string' && evidence.serviceModel ?
      evidence.serviceModel : 'unknown'
    const threadId=typeof evidence?.threadId==='string' && evidence.threadId ?
      evidence.threadId : null
    const started=!!evidence?.started
    const attempt=claim.request.header.attempt
    const pinnedModel=boundSpec.pin?.effectiveModel
    const failure=(kind,extra={})=>({interrupted:{worker,kind,bytes,...extra}})
    if (!result) {
      if (absent && !text.trim()) return negative
      if (!closed && !lost) return null
      if (pinnedModel && membership.hasModelConflict(boundSpec.client,text,pinnedModel)) {
        return failure('client-drift',{attempt,started,serviceModel,modelConflict:true,
          ...(threadId&&{threadId})})
      }
      let code
      if (closed) {
        try {code=JSON.parse(readFileSync(files.done,'utf8')).code} catch { /* Preserve the interrupted stream. */ }
      }
      const diagnostic=existsSync(files.err) ? readFileSync(files.err,'utf8') : ''
      const phase=membership.terminalFailure(boundSpec.client,text,code,diagnostic)
      if (phase==='not-started') return negative
      if (phase==='model-unavailable') {
        if (boundSpec.client==='codex')
          return failure('model-unavailable',{attempt,started,serviceModel,...(threadId&&{threadId})})
        return failure('failed')
      }
      if (phase==='failed') return failure(phase)
      // With both processes gone, an unfinished isolated CLI stream cannot
      // acquire any more bytes. Preserve it before a distinct retry attempt.
      if (!/"turn\.completed"|"status"\s*:\s*"SUCCESS"/.test(text)) return failure('lost-client')
      // A closed stream with an unusable terminal record cannot improve on reread.
      // Preserve the stream as an interruption, never as proof of non-delivery.
      return failure(claim.request.header.stage.endsWith('Check')?'probe-failed':'failed')
    }
    if (pinnedModel && membership.hasModelConflict(boundSpec.client,text,pinnedModel)) {
      return failure('client-drift',{attempt,started:true,serviceModel,modelConflict:true,
        ...(threadId||result.id ? {threadId:threadId??result.id} : {})})
    }
    try {
      const receipt=await finishTurn(claim,{source:'execution-log',id:ticket.offer,
        execution:result.id,raw:result.raw})
      receipt.original={bytes:Buffer.from(result.raw)}
      receipt.modelEvidence={client:boundSpec.client,attempt,started,serviceModel,
        ...(threadId&&{threadId})}
      return {receipt}
    } catch (error) {
      if (error.message==='Foreign final' && (closed || lost || claim.request.header.stage.endsWith('Check')))
        return failure('foreign')
      throw error
    }
  }
  function detach() {stopped=true;releaseWatch()}
  return {notify,read,detach,stop() {detach();for (const child of active.values()) child.kill()}}
}

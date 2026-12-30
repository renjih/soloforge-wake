import {spawn} from 'node:child_process'
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,readSync,watch,writeFileSync} from 'node:fs'
import {once} from 'node:events'
import {join} from 'node:path'
import {commandFor,finalEvent,privateEnv,inspectReady,terminalFailure} from './membership.mjs'
import {finishTurn,prompt,turnSchema} from './turn-protocol.mjs'
import {key} from '../src/shared/key.mjs'
import {requireThat as check} from '../src/research/files.mjs'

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
export function memberPort({db, root, spec, onChange, confirm, now=Date.now}, offline) {
  const live=db.status().environment==='member'
  check(live ? !offline : offline?.fixture===true && typeof offline.inspect==='function' &&
    typeof offline.command==='function', 'Separate test and member transports')
  const inspect=live ? inspectReady:offline.inspect
  const command=live ? commandFor:offline.command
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
  async function notify(ticket) {
    releaseWatch()
    const ok=await inspect(spec)
    if (!ok.eligible) return {type:'auth-required',id:key()}
    const files=paths(ticket)
    mkdirSync(files.cwd,{recursive:true,mode:0o700})
    const worker='pid-'+process.pid+'-'+key()
    const proof=await confirm?.(ticket)
    if(proof===false)return
    const claim=db.take(ticket,worker,proof)
    if (!claim) return
    const {request}=claim
    let fd,err,child,watcher
    const absent=reason=>{
      if (!existsSync(files.absent)) persist(files.absent,reason)
      changed(ticket,'absent')
    }
    try {
      persist(files.schema,JSON.stringify(turnSchema(request)))
      const invocation=command(spec,files.schema,prompt(request),request)
      fd=openSync(files.stream,'wx',0o600)
      err=openSync(files.err,'wx',0o600)
      try {
        watcher=watchOutput(files.stream,spec.client,()=>{
          if (!stopped && !db.closed) db.signal(ticket,{type:'client-ready',id:ticket.offer})
        },()=>changed(ticket,'output'))
      } catch { /* Child exit and the next reconciliation still read the stream. */ }
      const triggerAt=now()
      if (triggerAt>=ticket.until || !db.claimed(claim.ticket,{metadataOnly:true})) {
        absent('cancelled')
        return
      }
      child=spawn(invocation.file,invocation.args,{shell:false,windowsHide:true,
        stdio:['pipe',fd,err],env:privateEnv(),cwd:files.cwd})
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
        resumed={offer:ticket.offer,watcher:watchOutput(files.stream,spec.client,()=>{},
          ()=>changed(ticket,'recovered-output'))}
      } catch { /* The next read still checks the durable stream. */ }
    }
    const bytes=readFileSync(files.stream)
    const text=bytes.toString('utf8')
    const result=finalEvent(spec.client,text)
    if (result || closed || lost || absent) releaseWatch()
    const claim=db.claimed(ticket)
    if (!claim) return null
    const failure=kind=>({interrupted:{worker,kind,bytes}})
    if (!result) {
      if (absent && !text.trim()) return negative
      if (!closed && !lost) return null
      let code
      if (!text.trim() && closed) {
        try {code=JSON.parse(readFileSync(files.done,'utf8')).code} catch { /* Preserve the interrupted stream. */ }
      }
      const phase=terminalFailure(spec.client,text,code,code===2?readFileSync(files.err,'utf8'):'')
      if (phase==='not-started') return negative
      if (phase==='failed') return failure(phase)
      // With both processes gone, an unfinished isolated CLI stream cannot
      // acquire any more bytes. Preserve it before a distinct retry attempt.
      if (!/"turn\.completed"|"status"\s*:\s*"SUCCESS"/.test(text)) return failure('lost-client')
      // A closed stream with an unusable terminal record cannot improve on reread.
      // Preserve the stream as an interruption, never as proof of non-delivery.
      return failure(claim.request.header.stage.endsWith('Check')?'probe-failed':'failed')
    }
    try {
      const receipt=await finishTurn(claim,{source:'execution-log',id:ticket.offer,
        execution:result.id,raw:result.raw})
      receipt.original={bytes:Buffer.from(result.raw)}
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

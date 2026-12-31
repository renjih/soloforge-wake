import {RunStore} from '../../../wake/storage/run-store.mjs'
import {key} from '../../../wake/key.mjs'
import {vault, jsonHash, sha256, correctionFor, applyCorrection, requireThat as check} from '../../../wake/files.mjs'
import {OWNER, initial, finalModes, mode, trace, enqueue, wire, reserve, notice, matches,
  owns, scheduleRecovery, processResult, validId, finishJob, expand, retryClosed} from './flow.mjs'
import {summarize} from './metrics.mjs'
import {validateLedger} from './integrity.mjs'
import {recheckAllowed} from './repair.mjs'
import {candidateDue,fileOffer,needsCheck,observe,quietMs,release,reopen,resetPreview,sameFile,samePreview} from './settlement.mjs'
import {clientBlockerMessage,isClientBlocker,validServiceModel} from '../../../connectors/pin-record.mjs'

const time = (x, lo, hi) => Number.isSafeInteger(x) && x >= lo && x <= hi
const providerId=x=>typeof x==='string' && /^[A-Za-z0-9_.-]{1,256}$/.test(x)
const receiptSources = new Set(['direct','private-file','execution-log'])
const statuses = new Set(['configured','subscribed','event','delivered','dead-letter','offline',
  'unknown','auth-required','confirmation','unavailable','absent','client-ready','marker-dispatch','located','prepared','sent',
  'artifact','writing','verified-file'])

// This is a trusted host interface. Untrusted answers are data, never control operations.
export function openResearch(path, {project, run}, {policy, now = Date.now, readOnly = false} = {}) {
  check(validId(project) && validId(run) && policy && typeof now === 'function' && typeof readOnly === 'boolean', 'Missing study binding')
  check(typeof path === 'string' && (path === ':memory:' || path.endsWith('.wake.sqlite')), 'Use a private .wake.sqlite')
  const ref = {project,run}
  const db = new RunStore(path, OWNER, {artifacts:true, readOnly})
  const storage = vault(db,run)
  let closed=false
  function read() {
    const s = db.get(ref)
    check(s.policy === policy.id, 'Wrong research adapter')
    return s
  }
  function update(fn) {
    check(!readOnly, 'Read-only research database')
    return db.update(ref, s => {
      const at = Math.max(s.changed,now())
      check(s.policy === policy.id && time(at, s.changed, Number.MAX_SAFE_INTEGER), 'Invalid time or policy')
      const previous = s.mode, before = s.log.length
      s.mode = mode(s, at)
      if (s.mode !== previous) trace(s, at, s.mode)
      const result = fn(s, at)
      if (before !== s.log.length) { s.changed = at; s.revision++ }
      return result
    })
  }
  function start(config) {
    check(!readOnly, 'Read-only research database')
    const at = now(), s = initial({...config,...ref}, policy, at)
    if (s.protocol === 2) s.settlementVersion = 1
    db.create(s, () => {
      s.inputs = storage.put(config.files ?? [])
      if(config.archives?.length)s.inputArchives=storage.put(config.archives)
      enqueue(s, policy, 'hostCheck', at)
    })
    return status()
  }
  // Expiry is a durable fence, even when first observed through a status
  // query. A later wall-clock correction cannot re-open a closed grant.
  function currentState() {
    check(!readOnly, 'Read-only research database')
    const s=read()
    return mode(s,now())===s.mode ? s : update(state=>state)
  }
  function status() {
    if (!readOnly) return summarize(currentState(),policy,now())
    const s=read(), at=now(), effective=mode(s,at)
    return summarize(effective===s.mode ? s : {...s,mode:effective},policy,at)
  }
  function clientPins() {
    const s = read()
    return s.clientPins ? structuredClone(s.clientPins) : null
  }
  function grant() {
    const s = read()
    return {environment:s.environment,binding:s.binding,
      clientPins:s.clientPins ? structuredClone(s.clientPins) : null}
  }
  function offer() { return update(reserve) }
  // Reserve one private outbox, without attributing a pickup to the recipient.
  // A staged payload can be visible remotely. It cannot rotate on a missing hint.
  function stage(ticket) {
    return update((s,at)=>{
      if(s.mode!=='ACTIVE'||s.blocker||!matches(s,ticket)||at>=ticket.until)return null
      const j=s.current,o=j.offers.at(-1)
      if(j.claim||o.closed||o.replaceable||s.routes[j.actor].length!==1)return null
      if(!o.staged){
        o.staged={at}
        trace(s,at,'STAGED',{offer:o.id})
      }
      return wire(j,storage)
    })
  }
  // Keep one bounded event subscription for the receiving route. Persist
  // its identity before the request so a callback can beat the HTTP reply.
  function beginWatch(ticket) {
    return update((s,at)=>{
      if (s.mode!=='ACTIVE' || s.blocker || !matches(s,ticket) || at>=ticket.until ||
          s.current.offers.at(-1).closed || (s.watch && s.watch.expires>at)) return null
      s.watch={route:ticket.route,id:key(),requested:at,expires:s.deadline,events:0}
      trace(s,at,'WATCH_REQUESTED',{route:ticket.route,id:s.watch.id})
      return s.watch
    })
  }
  function observeWatch({id,resource,type,expires,sequence}) {
    return update((s,at)=>{
      const w=s.watch
      if (!w || id!==w.id || w.stopped!==undefined || at>=w.expires) return false
      if (type==='rejected' && !w.resource) {
        w.expires=w.rejected=at
        trace(s,at,'WATCH_REJECTED',{id})
        return true
      }
      if ((w.resource && w.resource!==resource) || !providerId(resource)) return false
      if (type==='stopped') {
        if (!w.resource) return false
        w.stopped=at
        trace(s,at,'WATCH_STOPPED',{id})
        return true
      }
      // A delayed acknowledgment can still identify a channel that needs
      // cleanup after a stop. It cannot release a job or reopen the grant.
      if ((finalModes.has(s.mode) || s.blocker) && !['ack','sync'].includes(type)) return false
      if (type==='ack') {
        if (w.ack!==undefined || !time(expires,at+1,s.deadline)) return false
        w.ack=at
        w.expires=expires
      } else if (type==='sync') {
        if (sequence!=='1' || w.sync!==undefined) return false
        w.sync=at
      } else if (type==='change') {
        if (!/^[1-9][0-9]{0,19}$/.test(sequence) || BigInt(sequence)<=BigInt(w.last??1)) return false
        w.last=sequence
        w.events++
      } else return false
      if (!w.resource) {
        w.resource=resource
        w.confirmed=at
        trace(s,at,'WATCH_CONFIRMED',{id,route:w.route})
      }
      trace(s,at,'WATCH_OBSERVED',{id,type,sequence})
      return true
    })
  }
  function signal(ticket, {type, id, triggerAt,evidence}) {
    check(statuses.has(type) && (validId(id)||['located','prepared','sent','artifact','writing',
      'verified-file','delivered'].includes(type)&&providerId(id)), 'Invalid observation')
    return update((s,at) => {
      if (!matches(s,ticket) || finalModes.has(s.mode) || s.blocker) return false
      const j = s.current, o = j.offers.at(-1)
      if (o.closed || s.log.some(x => x.offer === o.id && x.type === type && x.id === id)) return false
      if (type==='marker-dispatch' && (s.mode!=='ACTIVE' || at>=ticket.until || id!==o.id || j.claim))
        return false
      if(o.staged){
        if(['offline','dead-letter','unavailable','absent','auth-required'].includes(type))return false
        if(type==='located'){
          if(!fileOffer(j.header,o.route)||o.staged.candidate||o.staged.input||
            s.mode!=='ACTIVE'||at>=ticket.until||j.claim)return false
          o.staged.candidate=id
        }
        if(type==='unknown'&&o.staged.candidate&&o.staged.attempted===undefined)
          j.due=Math.min(j.due,at+5000)
        if(type==='prepared'){
          if(o.staged.input||s.mode!=='ACTIVE'||at>=ticket.until||j.claim)return false
          if(o.staged.candidate&&o.staged.candidate!==id)return false
          o.staged.input=id
        }
        if(type==='marker-dispatch'){
          if(!o.staged.input||o.staged.attempted!==undefined)return false
          release(s,at,evidence)
          o.staged.attempted=at
        }
        if(type==='sent'){
          if(o.staged.attempted===undefined||o.staged.sent)return false
          o.staged.sent=id
        }
      }else if(['sent','prepared','located'].includes(type))return false
      if (triggerAt !== undefined) {
        check(time(triggerAt,0,Number.MAX_SAFE_INTEGER) &&
          (o.triggerAt===undefined||triggerAt===o.triggerAt),'Bad trigger clock')
        if(time(triggerAt,o.created,at))o.triggerAt=triggerAt
        else{
          // Wall time can move between a local spawn and its acknowledgment.
          // Keep the existing exclusive claim. Discard only the timing sample.
          check(type==='delivered'&&!o.staged&&id===o.id&&j.claim?.offer===id,'Bad trigger clock')
          trace(s,at,'TRIGGER_CLOCK_MISMATCH',{offer:o.id,triggerAt})
        }
      }
      if (type === 'delivered') {
        check(!o.delivery || o.delivery === id, 'Conflicting delivery')
        o.delivery = id
      }
      if (type==='client-ready') o.clientReadyAt ??= at
      if(['artifact','writing','verified-file'].includes(type)&&o.staged?.attempted===undefined)return false
      const holdDue=candidateDue(s)!==null
      if(type==='artifact'&&o.staged.seenAt===undefined){
        o.staged.seenAt=at
        if(!holdDue)j.due=Math.min(j.due,at+20000)
      }
      if(type==='writing'&&o.staged.seenAt!==undefined&&!o.staged.writingAt){
        o.staged.writingAt=at
        if(!holdDue)j.due=Math.min(j.due,at+15000)
      }
      if(type==='verified-file')check(typeof evidence?.name==='string'&&evidence.name.length<=255&&
        Number.isSafeInteger(evidence.modified)&&/^[a-f0-9]{64}$/.test(evidence.sha256),'Invalid artifact record')
      if(type==='verified-file'){
        check(!o.staged.verified&&s.log.some(e=>e.event==='SIGNAL'&&e.type==='artifact'&&
          e.offer===o.id&&e.id===id),'Unbound verified file')
        o.staged.verified={id,sha256:evidence.sha256}
      }
      trace(s,at,'SIGNAL',{offer:o.id,type,id,...(type==='verified-file'&&{evidence})})
      if (!j.claim && ['offline','dead-letter','unavailable','absent','auth-required'].includes(type)) {
        o.closed = type
        scheduleRecovery(s,at,type,j.offers.length % s.routes[j.actor].length !== 0)
      }
      return true
    })
  }
  function take(ticket, worker,proof) {
    check(validId(worker), 'Invalid worker')
    return update((s,at) => {
      if (s.mode !== 'ACTIVE' || s.blocker || !matches(s,ticket) || s.current.claim) return null
      const j = s.current, o = j.offers.at(-1)
      if (o.closed || (o.staged && o.staged.attempted===undefined)) return null
      if (fileOffer(j.header,o.route)&&!o.staged?.capture)return null
      if(!o.staged)release(s,at,proof)
      const request = wire(j,storage)
      delete o.replaceable
      j.claim = {route:o.route, offer:o.id, token:key(), worker, at}
      // One early read covers a missing first result notification. Later
      // checks keep the ordinary recovery backoff.
      j.due = Math.min(s.deadline, at + Math.min(s.pickupMs,s.recoveryMs))
      trace(s,at,'PICKUP',{route:o.route,offer:o.id,worker})
      return {ticket:{...notice(s),token:j.claim.token}, request}
    })
  }
  function sourceFor(ticket){
    const s=currentState()
    if(s.mode!=='ACTIVE'||s.blocker||!matches(s,ticket)||!needsCheck(s))return null
    const j=expand(s.jobs.at(-1),storage),o=j.offers.at(-1)
    check(j.id===s.guard.job&&o.staged.capture,'Wrong release guard')
    return {ticket:notice({...s,current:j}),request:wire(j,storage),earliest:o.staged.attempted,
      captured:o.staged.capture}
  }
  function fileChanged(ticket,parent,expected){
    return update((s,at)=>{
      if(s.mode!=='ACTIVE'||s.blocker||!matches(s,ticket)||s.current.claim)return false
      if(!parent)return resetPreview(s,at,expected)
      if(s.guard?.job!==parent)return false
      reopen(s,at)
      return true
    })
  }
  // A provisional read cannot be claimed. Both valid and invalid versions
  // must survive a fresh read and a separate gate at downstream release.
  function captureFile(ticket,receipt,evidence,timing,expected) {
    const request=stage(ticket)
    if(!request||!fileOffer(request.header,ticket.route))return false
    const {id,source,execution,original}=receipt
    check(original?.bytes instanceof Uint8Array&&original.bytes.length>0&&source==='private-file'&&
      providerId(id)&&id===execution&&typeof original.version==='string'&&original.version&&
      policy.matchesOriginal(request,receipt,ticket.offer),'Unbound private capture')
    const {bytes,version}=original,hash=sha256(bytes)
    check(!evidence||evidence.sha256===hash,'Wrong captured bytes')
    const snapshot=read(),prior=snapshot.current?.offers.at(-1)?.staged?.preview
    if(expected!==undefined&&!samePreview(prior,expected))return false
    // The first read classifies the candidate. Admission reruns the
    // verifier. An unchanged positive preview needs no third execution.
    const repeated=sameFile(prior,{id,version,sha256:hash})&&!prior.defect
    const problem=repeated?undefined:policy.certify(request,receipt,
      policy.reference?.(snapshot.work,request.header.round,storage)).repair
    return update((s,at)=>{
      if(s.mode!=='ACTIVE'||s.blocker||!matches(s,ticket)||s.current.claim||at>=ticket.until)return false
      const j=s.current,p=j.offers.at(-1).staged
      if(p?.attempted===undefined||p.capture)return false
      const fields={offer:ticket.offer,id,sha256:hash,version,size:bytes.length}
      if(s.protocol===2){
        const editing=Boolean(policy.extendedRead?.(j.header,bytes))
        const candidate={...fields,...(editing&&{editing:true}),...(problem&&{defect:problem})}
        if(!observe(s,at,ticket.until,candidate,storage,bytes,timing,expected))return false
      }else if(problem){
        const prev=p.suspect
        if(!prev||prev.id!==id||prev.sha256!==hash||prev.version!==version||prev.reason!==problem){
          p.suspect={id,version,sha256:hash,at,reason:problem}
          trace(s,at,'SUSPECT_FILE',{...fields,reason:problem})
        }
        j.due=Math.min(ticket.until,p.suspect.at+15000)
        if(at<p.suspect.at+15000)return false
      }
      storage.write(bytes)
      const extra=s.protocol===2&&s.settlementVersion===1?{
        rereadStartedAt:timing.readStartedAt,
        rereadCompletedAt:timing.readCompletedAt,
        due:p.preview.due,
        ...(p.preview.editing&&{editing:true})
      }:{}
      p.capture={id,version,sha256:hash,size:bytes.length,at,...(evidence&&{evidence}),
        ...(problem&&{defect:problem}),...extra}
      j.due=at
      trace(s,at,'FILE_CAPTURED',{...fields,...(problem&&{defect:problem}),...extra})
      return true
    })
  }
  function running(ticket, {id, startedAt=null}) {
    check(validId(id), 'Invalid execution')
    return update((s,at) => {
      if (!owns(s,ticket) || finalModes.has(s.mode) || s.blocker) return false
      const j = s.current
      if (j.result || j.execution) return false
      check(startedAt === null || time(startedAt,j.claim.at,at), 'Invalid execution clock')
      check(!s.jobs.some(x => x.execution?.id === id || x.result?.execution === id), 'Reused execution')
      if ((startedAt ?? at) >= ticket.until) {
        s.mode='WRAPPED'
        trace(s,at,'LATE_START',{id,startedAt})
        return false
      }
      j.execution = {id,startedAt}
      trace(s,at,'EXECUTION',{id,startedAt})
      return true
    })
  }
  function receive(ticket, receipt) {
    check(!readOnly, 'Read-only research database')
    const {id, execution, source, job, input, challenge} = receipt
    let {data,files}=receipt, mismatch=false
    check(receiptSources.has(source) && receipt.final === true && providerId(id) && providerId(execution) &&
      data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(files), 'Missing original final evidence')
    // Verify the exact input and the actual programs outside the writer lock.
    // The transaction below fences every identity and time condition again.
    if (policy.certify) {
      const snapshot=read()
      const target=expand(snapshot.current?.id===job?snapshot.current:snapshot.jobs.find(j=>j.id===job),storage)
      check(target?.claim && target.claim.token===ticket?.token && target.digest===input &&
        target.header.challenge===challenge,'Foreign receipt')
      if (!finalModes.has(mode(snapshot,now()))) {
        const request=wire(target,storage)
        mismatch=!!receipt.original && !!policy.matchesOriginal &&
          !policy.matchesOriginal(request,receipt,target.claim.offer)
        if (!mismatch) {
          // A timeout or unstable guest can return a different result on a
          // third execution. A confirmed rejection cannot become an approval.
          const rejected=target.offers.at(-1)?.staged?.capture?.defect
          receipt=rejected&&policy.reject?policy.reject(receipt,rejected):
            policy.certify(request,receipt,policy.reference?.(snapshot.work,target.round,storage))
        }
        ;({data,files}=receipt)
      }
    }
    return update((s,at) => {
      const j = s.current?.id === job ? s.current : s.jobs.find(x => x.id === job)
      check(j && j.claim && ticket?.token === j.claim.token && ticket.route === j.claim.route &&
        ticket.offer === j.claim.offer && ticket.job === job && ticket.run === run && ticket.project === project &&
        input === j.digest && challenge === (j.challenge ?? j.header.challenge), 'Foreign receipt')
      check(!j.execution || execution === j.execution.id, 'Wrong execution')
      check(s.environment!=='member' || receipt.original,'Missing member original')
      const expected=j.offers.at(-1)?.staged?.verified
      if(expected)check(expected.id===id&&source==='private-file'&&receipt.original&&
        sha256(receipt.original.bytes)===expected.sha256,'Verified file changed before admission')
      const frozen=j.offers.at(-1)?.staged?.capture
      if(frozen)check(source==='private-file'&&frozen.id===id&&frozen.version===receipt.original?.version&&
        frozen.sha256===sha256(receipt.original.bytes),'Captured original changed before admission')
      const manifest = storage.put(files)
      const dataSha = storage.write(Buffer.from(JSON.stringify(data)))
      const digest = jsonHash({job,input,dataSha,manifest})
      if (j.result?.digest === digest ||
        s.archive.some(r=>r.digest===digest && r.reason!=='ORIGINAL_MISMATCH')) return 'DUPLICATE'
      const result = {job, id, source, execution, input, dataSha, files:manifest, digest, received:at}
      if (receipt.modelEvidence !== undefined) {
        const m = receipt.modelEvidence
        check(m && typeof m === 'object' && !Array.isArray(m) &&
          m.client === j.claim.route && m.attempt === j.header.attempt &&
          typeof m.started === 'boolean' && validServiceModel(m.serviceModel) &&
          (m.threadId === undefined || m.threadId === null || providerId(m.threadId)),
          'Invalid model evidence')
        if ((m.client === 'codex' || m.client === 'agy') && m.threadId) check(m.threadId === execution, 'Mismatched thread evidence')
        const pinned = s.clientPins?.[j.claim.route]?.effectiveModel
        if (pinned && m.serviceModel !== 'unknown')
          check(m.serviceModel === pinned, 'Observed service model does not match pinned model')
        result.modelEvidence = {client:m.client,attempt:m.attempt,started:m.started,
          serviceModel:m.serviceModel,...(m.threadId && {threadId:m.threadId})}
      } else if (s.clientPins?.[j.claim.route] && source === 'execution-log') {
        check(false, 'Missing model evidence')
      }
      if (receipt.original) {
        const {bytes,version}=receipt.original
        check(bytes instanceof Uint8Array && bytes.length>0,'Empty original')
        result.original = {sha256:storage.write(bytes),size:bytes.length,version:version ?? null}
      }
      if (mismatch) {
        if (!s.archive.some(r=>r.digest===digest && r.original?.sha256===result.original.sha256)) {
          s.archive.push({...result,reason:'ORIGINAL_MISMATCH'})
          trace(s,at,'ORIGINAL_MISMATCH',{original:job,digest})
        }
        return 'MISMATCH'
      }
      if (receipt.repair) {
        check(typeof receipt.repair === 'string' && manifest.length===1 &&
          manifest[0].name==='unmodified.json', 'Invalid repair request')
        result.repair = receipt.repair
        if(s.protocol===2&&receipt.reusable)result.reusable=receipt.reusable
      }
      if (j !== s.current || finalModes.has(s.mode) || s.blocker || j.result) {
        s.archive.push({...result, reason:finalModes.has(s.mode) ? s.mode : s.blocker ? 'CLIENT_BLOCKED' : 'SUPERSEDED'})
        trace(s,at,'ARCHIVE',{original:job,digest})
        return 'ARCHIVED'
      }
      check(!s.jobs.some(x => x.result?.id === id || x.result?.execution === execution ||
        x.execution?.id===execution), 'Reused receipt')
      j.result = result
      j.due = at
      trace(s,at,'ORIGINAL',{id,source,digest})
      return 'RECEIVED'
    })
  }
  function process() { return update((s,at) => processResult(s,at,storage,policy)) }
  function pending() {
    const s = currentState(), j = s.current, o = j?.offers.at(-1)
    if (!j || !o || o.closed || j.result || s.blocker || mode(s,now()) !== 'ACTIVE') return null
    return {ticket:{...notice(s), ...(j.claim && {token:j.claim.token})}, worker:j.claim?.worker,
      execution:j.execution, delivery:o.delivery, created:o.created, triggerAt:o.triggerAt,
      ...(o.staged&&{staged:o.staged}),
      claimAt:j.claim?.at, due:j.due, claimed:!!j.claim, replaceable:!!o.replaceable}
  }
  function claimed(ticket,{metadataOnly=false}={}) {
    const s = currentState()
    if (!owns(s,ticket) || s.current.result || s.blocker || mode(s,now()) !== 'ACTIVE') return null
    return metadataOnly ? {ticket} : {ticket,request:wire(s.current,storage)}
  }
  // Authenticated readback can defer a still-running job. Only proof of non-execution
  // permits releasing an already claimed package to another worker.
  function reconcile(ticket, evidence) {
    return update((s,at) => {
      const cancelling=s.mode==='PAUSED' && evidence.kind==='not-started'
      if ((s.mode !== 'ACTIVE' && !cancelling) || s.blocker || !matches(s,ticket) || s.current.result) return false
      const j=s.current, o=j.offers.at(-1)
      if (o.closed || (j.claim && !owns(s,ticket))) return false
      const {kind,id} = evidence
      if (o.staged && !['uncertain','running'].includes(kind)) return false
      check(validId(id) && ['running','uncertain','not-started','undelivered','auth-required','not-picked'].includes(kind),
        'Unknown recovery proof')
      if (kind === 'running') {
        check(j.claim && (!evidence.worker || evidence.worker===j.claim.worker),'Wrong worker proof')
        j.claim.confirmed=true
      }
      if (kind === 'not-picked') {
        if (j.claim) return false
        // During a backoff, keep the last notice useful. Replacing an offer
        // and revoking it are atomic with respect to concurrent pickup.
        if (at < j.due) return false
        if (j.offers.length % s.routes[j.actor].length) o.closed = kind
        else o.replaceable=true
      } else if (kind === 'not-started' || kind === 'undelivered') {
        if (j.claim?.confirmed || j.execution) return false
        check(kind === 'not-started' ? j.claim && evidence.worker === j.claim.worker : !j.claim,
          'Execution not ruled out')
        o.closed = kind
        delete j.claim
      }
      trace(s,at,'READBACK',{kind,id,offer:o.id})
      scheduleRecovery(s,at,kind,!!o.closed && j.offers.length % s.routes[j.actor].length !== 0)
      return true
    })
  }
  function control(action) {
    return update((s,at) => {
      if (finalModes.has(s.mode)) return s.mode
      if (action === 'stop') s.mode = 'STOPPED'
      else if (action === 'pause' && s.mode === 'ACTIVE' && !s.blocker) s.mode = 'PAUSED'
      else if (action === 'resume' && s.mode === 'PAUSED') {
        check(!s.blocker, 'Client blocker prevents resume under this grant')
        s.mode = 'ACTIVE'
        const j=s.current,p=j?.offers.at(-1)?.staged
        const cd=candidateDue(s)
        if(cd!==null)j.due=Math.max(at,cd)
        else if(s.protocol===2&&p?.preview&&!p.capture){
          const due=p.preview.at+quietMs(p.preview.defect||p.preview.editing)
          j.due=Math.max(at,Math.min(j.newWork?s.cutoff:s.deadline,due))
        }else if(j)j.due = at
      } else throw Error('Invalid transition')
      trace(s,at,s.mode)
      return s.mode
    })
  }
  function blockClient(scope, {code, client, id} = {}) {
    check(isClientBlocker(code) && validId(id), 'Invalid client blocker')
    check(scope && typeof scope === 'object', 'Invalid blocker scope')
    return update((s, at) => {
      if (finalModes.has(s.mode) || s.blocker) return false
      const j = s.current
      if (!j || scope.project !== s.project || scope.run !== s.run || scope.job !== j.id) return false
      if (scope.revision !== undefined && s.revision !== scope.revision) return false
      if (scope.mode !== undefined && s.mode !== scope.mode) return false
      if (scope.digest !== undefined && j.digest !== scope.digest) return false
      const o = j.offers.at(-1)
      let offer
      if (scope.offer !== undefined) {
        if (!o || o.id !== scope.offer) return false
        if (s.mode === 'ACTIVE') {
          if (o.closed || !matches(s, scope)) return false
        } else {
          if (scope.route !== undefined && o.route !== scope.route) return false
        }
        offer = o.id
      } else if (s.mode === 'ACTIVE') {
        check(Number.isSafeInteger(scope.revision), 'Active client blocker requires offer or revision scope')
        if (j.claim || j.result || (o && !o.closed)) return false
      } else {
        check(s.mode === 'PAUSED' || s.mode === 'HOLD', 'Invalid mode for client blocker')
      }
      const target = client ?? scope.route ?? o?.route
      check(validId(target) && [...s.routes.host, ...s.routes.peer].includes(target), 'Invalid client blocker')
      s.blocker = {code, client:target, job:j.id, ...(offer && {offer}), id, at, fromMode:s.mode,
        ...(s.hold !== undefined && {priorHold:s.hold})}
      s.mode = 'HOLD'
      s.hold = clientBlockerMessage(code)
      trace(s, at, 'CLIENT_BLOCKED', {code, client:target, ...(offer && {offer}), id})
      return true
    })
  }
  // Terminal failure is different from delivery uncertainty. A trusted local
  // port must have a closed process and a definitive failed turn. Preserve its
  // stream, release no result, and retry with a new attempt under the same grant.
  function interrupted(ticket,{worker,kind,bytes,attempt,started,serviceModel,threadId,modelConflict}) {
    return update((s,at)=>{
      if (s.mode!=='ACTIVE' || s.blocker || !owns(s,ticket) || s.current.result) return false
      const j=s.current
      const permanent=kind==='model-unavailable' || kind==='client-drift'
      check(worker===j.claim.worker &&
        ['failed','foreign','probe-failed','lost-client','model-unavailable','client-drift'].includes(kind) &&
        (kind!=='probe-failed' || j.stage.endsWith('Check')) && bytes instanceof Uint8Array,
        'Unverified interruption')
      if (permanent) {
        if (kind==='model-unavailable') check(j.claim.route==='codex','Model unavailable only applies to codex')
        const reported=serviceModel ?? 'unknown'
        check((attempt===undefined || attempt===j.header.attempt) && typeof started==='boolean' &&
          validServiceModel(reported) && (threadId===undefined || threadId===null || providerId(threadId)) &&
          (modelConflict===undefined || typeof modelConflict==='boolean'),
          'Invalid client failure metadata')
        if (kind==='client-drift') {
          const pinned=s.clientPins?.[j.claim.route]?.effectiveModel
          check(modelConflict!==false && bytes.length>0 && (
            (reported!=='unknown' && (!pinned || reported!==pinned)) ||
            (reported==='unknown' && modelConflict===true)
          ),'Invalid client drift evidence')
        } else {
          check(modelConflict===undefined || modelConflict===false,'Unexpected model conflict metadata')
        }
        if (started && threadId) {
          if (j.execution) check(j.execution.id===threadId,'Wrong execution')
          else {
            check(!s.jobs.some(x=>x.execution?.id===threadId || x.result?.execution===threadId),'Reused execution')
            j.execution={id:threadId,startedAt:null}
            trace(s,at,'EXECUTION',{id:threadId,startedAt:null})
          }
        }
        if (!started) check(!j.execution,'Unexpected failure execution')
        const conflict=modelConflict===true
        j.failure={kind,sha256:storage.write(bytes),size:bytes.length,attempt:j.header.attempt,
          started,serviceModel:reported,...(threadId && {threadId}),...(conflict && {modelConflict:true})}
        const blockId=key()
        s.blocker={code:kind,client:j.claim.route,job:j.id,offer:j.claim.offer,id:blockId,at,fromMode:s.mode,
          ...(s.hold !== undefined && {priorHold:s.hold})}
        s.mode='HOLD'
        s.hold=clientBlockerMessage(kind)
        trace(s,at,'INTERRUPTED',{kind,attempt:j.header.attempt,started,serviceModel:reported,
          ...(threadId && {threadId}),...(conflict && {modelConflict:true})})
        trace(s,at,'CLIENT_BLOCKED',{code:kind,client:j.claim.route,offer:j.claim.offer,id:blockId})
        return true
      }
      j.failure={kind,sha256:storage.write(bytes),size:bytes.length}
      trace(s,at,'INTERRUPTED',{kind})
      retryClosed(s,at,storage,policy,kind)
      return true
    })
  }
  function amendDelivery(s,at,{job,message,declared}) {
    check(s.mode==='ACTIVE' && !s.blocker && validId(message),'No active correction')
    const target=expand([...s.jobs,s.current].find(j=>j?.id===job),storage)
    check(target?.claim && target.offers.some(o=>o.id===target.claim.offer && o.delivery===message),
      'Unbound correction')
    const correction=correctionFor(wire(target,storage),message,declared)
    if (!correction) return null
    const prior=s.corrections.find(x=>x.job===job && x.message===message)
    if (prior) {
      check(prior.id===correction.id,'Conflicting declaration for one delivery')
      return null
    }
    const record={...correction,at}
    s.corrections.push(record)
    trace(s,at,'CORRECTION',{id:record.id,originalJob:job})
    return record
  }
  function correct(observation) {return update((s,at)=>amendDelivery(s,at,observation))}
  function restore(ticket,{message,declared}) {
    return update((s,at)=>{
      check(s.mode==='ACTIVE' && !s.blocker && owns(s,ticket) && !s.current.result && at<ticket.until,'Inactive receiver')
      const job=ticket.job
      const delta=amendDelivery(s,at,{job,message,declared})
      const request=wire(s.current,storage)
      const fix=delta??s.corrections.find(x=>x.job===job && x.message===message)
      if (fix) applyCorrection({...request,manifest:fix.declared},message,fix)
      return {request,correction:fix??null}
    })
  }
  function reviseCurrent(s,at,{job,kind,reason}) {
    const j=s.current
    check(!s.blocker, 'Client blocker prevents revision under this grant')
    check(s.mode === 'HOLD' && j?.result && at < s.cutoff &&
      ['revision','rerun'].includes(kind) && typeof reason === 'string' && reason.trim(), 'No matching hold')
    const target=j.id===job ? j : expand(s.jobs.find(item=>item.id===job),storage)
    check(target?.round===s.round && (target===j || policy.amendable?.(s.work).includes(job)),
      'Not a current-round revision target')
    const invalidated=target.stage.endsWith('Check') ? [] : policy.reopen?.(s.work,target.stage,job,kind,s.recheck)
    trace(s,at,'SUPERSEDED',{kind,target:job,invalidated})
    j.superseded = target===j?kind:'dependency'
    finishJob(s, storage)
    delete s.hold
    delete s.recheck
    s.mode = 'ACTIVE'
    const {revision,attempt} = target.header
    const amend={kind,job,reason,prior:target.result.digest}
    if (kind==='revision') {
      const {dataSha,files}=target.result
      amend.original={sha256:dataSha,size:storage.read(dataSha).length}
      amend.files=files
    }
    enqueue(s,policy,target.stage,at,kind==='revision'?revision+1:1,
      kind==='rerun'?attempt+1:attempt,amend)
    return s.current.id
  }
  function revise(change) {return update((s,at)=>{
    if(s.autoRepair)trace(s,at,'OPERATOR_REVISION',{target:change.job,round:s.round})
    return reviseCurrent(s,at,change)
  })}
  // A previous worker may have exhausted its per-author allowance despite
  // an authenticated, located defect on a changed draft. Reconstruct only
  // that proposal from the immutable review on an authorized resume. Never
  // convert a generic objection, permission hold or missing result.
  function recoverReview(){
    return update((s,at)=>{
      const j=s.current,r=j?.result
      if(s.blocker||!s.autoRepair||s.mode!=='HOLD'||s.recheck||at>=s.cutoff||!r?.original||r.repair||
        j.actor!=='host'||!policy.matchesOriginal||
        !s.log.some(e=>e.job===j.id&&e.event==='RECOVERY_LIMIT'))return false
      const request=wire(j,storage),data=JSON.parse(storage.read(r.dataSha))
      if(!data.recheck||!data.location||data.hold!==s.hold)return false
      const original={...r.original,bytes:storage.read(r.original.sha256)}
      const receipt={...r,original,data,files:storage.get(r.files)}
      if(!policy.matchesOriginal(request,receipt,j.claim.offer))return false
      const record={id:j.id,data,files:r.files,digest:r.digest}
      const {recheck}=policy.consume(structuredClone(s.work),j.stage,s.round,s.cap,record,j.header)
      const lookup=id=>expand(s.jobs.find(x=>x.id===id),storage)
      if(!recheck?.location||!recheckAllowed(s,recheck,at,lookup))return false
      s.recheck=recheck
      trace(s,at,'REVIEW_RESTORED',{target:recheck.job,round:s.round,digest:r.digest})
      return true
    })
  }
  function autoRecheck() {
    return update((s,at)=>{
      if (s.blocker || s.mode!=='HOLD' || !s.recheck || at>=s.cutoff) return false
      const lookup=id=>expand(s.jobs.find(x=>x.id===id),storage)
      if (!recheckAllowed(s,s.recheck,at,lookup)) {
        delete s.recheck
        if (s.autoRepair && !s.log.some(e=>e.job===s.current?.id&&e.event==='RECOVERY_LIMIT'))
          trace(s,at,'RECOVERY_LIMIT',{round:s.round,stage:s.current.stage})
        return false
      }
      const batch=Array.isArray(s.recheck.items)&&s.recheck.items.length>0
      trace(s,at,'AUTO_RECHECK',{target:s.recheck.job,round:s.round,...(s.recheck.slot&&{slot:s.recheck.slot}),
        ...(s.recheck.location&&{location:s.recheck.location}),
        ...(s.recheck.focus&&{focus:s.recheck.focus}),
        ...(batch&&{items:structuredClone(s.recheck.items),
          ...(Number.isSafeInteger(s.recheck.candidates)&&{candidates:s.recheck.candidates})})})
      return reviseCurrent(s,at,{...s.recheck,kind:'revision'})
    })
  }
  function audit({withSummary=false}={}) {
    const s = readOnly ? read() : currentState(), observedAt=now()
    storage.verify(s.inputs)
    if(s.inputArchives)storage.verify(s.inputArchives)
    s.jobs = s.jobs.map(j => expand(j,storage))
    const jobs=validateLedger(s,policy,storage.read)
    for(const event of s.log)if(event.event==='FILE_OBSERVED')
      check(storage.read(event.sha256).length===event.size,'Invalid provisional source')
    for (const j of jobs.values()) {
      wire(j,storage)
      const captured=j.offers.at(-1)?.staged?.capture
      if(captured)check(storage.read(captured.sha256).length===captured.size,'Invalid capture')
      if (j.failure) check(storage.read(j.failure.sha256).length===j.failure.size,'Failure evidence changed')
      if (j.result) {
        const {dataSha, files:manifest} = j.result
        storage.read(dataSha)
        storage.verify(manifest)
        if (j.result.original) storage.read(j.result.original.sha256)
      }
    }
    for (const fix of s.corrections) {
      const j=jobs.get(fix.job)
      check(j?.offers.some(o=>o.id===j.claim?.offer && o.delivery===fix.message),'Wrong correction source')
      applyCorrection({...wire(j,storage),manifest:fix.declared},fix.message,fix)
    }
    for (const item of s.archive) {
      storage.read(item.dataSha)
      storage.verify(item.files)
      if (item.original) storage.read(item.original.sha256)
    }
    return withSummary ? {evidence:s,summary:{...summarize(s,policy,observedAt),observedAt}} : s
  }
  return Object.freeze({start,status,clientPins,grant,offer,stage,signal,captureFile,sourceFor,fileChanged,take,running,receive,process,pending,claimed,reconcile,
    beginWatch,observeWatch,
    control,blockClient,correct,restore,revise,recoverReview,autoRecheck,interrupted,audit,bytes:storage.read,get closed(){return closed},
    close(){if (!closed) db.close();closed=true}})
}

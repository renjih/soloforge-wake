import {connectedApps} from './connected-apps.mjs'
import * as membership from './membership.mjs'
import {jsonHash,requireThat as check,sha256} from '../wake/files.mjs'
import {isClientBlocker,pinDrifted,validateClientPin} from './pin-record.mjs'
import {key} from '../wake/key.mjs'
import {sameFile} from '../wake/versions.mjs'

export function createEmailPort({db,spec,root,codex,now=Date.now,inspect:liveInspect},offline,
    {workspaceMail,finishTurn,needsConfirmation,labelFor,needsCapture,decodeSaved,provesDelivery}) {
  let channel
  const live=db.status().environment==='member'
  check(live?!offline:offline?.fixture===true,'Separate test and member transports')
  const inspectCodex=live?(liveInspect??membership.inspectReady):offline.inspect
  const boundCodex=(()=>{
    if(!live)return null
    const dbPin=db.clientPins?.()?.codex
    validateClientPin('codex',dbPin,codex)
    if(codex?.pin!==undefined)check(jsonHash(codex.pin)===jsonHash(dbPin),'Pinned Codex mismatch')
    return Object.freeze({
      client:'codex',
      ...(codex?.model!==undefined&&{model:codex.model}),
      pin:Object.freeze({...dbPin,evidence:Object.freeze({...dbPin.evidence})})
    })
  })()
  function blockIfDrift(ticket,error){
    if(!isClientBlocker(error?.code))return false
    channel?.close()
    channel=null
    db.blockClient(ticket,{code:error.code,client:error.client??(live?'codex':ticket.route),id:key()})
    return true
  }
  async function workspace(){
    if(!channel||channel.closed){
      const g=live?workspaceMail(spec,await connectedApps(root,boundCodex)):offline
      try{await g.verify()}catch(e){g.close();throw e}
      channel=g
    }
    return channel
  }
  const sameTicket=(a,b)=>!!a&&!!b&&a.offer===b.offer&&a.job===b.job&&
    a.route===b.route&&a.digest===b.digest&&a.token===b.token
  const previewBlocked=p=>!p.claimed&&!!p.staged?.preview&&!p.staged.capture&&
    now()<Math.max(p.due,p.staged.preview.due??p.due)
  async function confirm(ticket){
    if(!needsConfirmation(ticket))return
    const prior=db.sourceFor(ticket)
    if(!prior)return
    let fresh,current,sourceReadStartedAt,sourceReadCompletedAt
    try{
      const g=await workspace()
      fresh=db.sourceFor(ticket)
      if(!fresh||!sameTicket(fresh.ticket,prior.ticket)||
        !sameFile(fresh.captured,prior.captured)||now()>=ticket.until)return false
      sourceReadStartedAt=now()
      current=await g.original(fresh.ticket,fresh.earliest,fresh.request)
      sourceReadCompletedAt=now()
    }catch(e){
      if(blockIfDrift(ticket,e))return false
      throw e
    }
    const after=db.sourceFor(ticket)
    if(!after||!sameTicket(after.ticket,fresh.ticket)||
      !sameFile(after.captured,fresh.captured)||now()>=ticket.until)return false
    const proof=current&&{parent:fresh.ticket.job,offer:ticket.offer,
      id:current.id,version:current.version,sha256:sha256(current.bytes),
      sourceReadStartedAt,sourceReadCompletedAt}
    if(sameFile(fresh.captured,proof))return proof
    db.fileChanged(ticket,fresh.ticket.job)
    return false
  }
  async function dispatch(ticket){
    const current=()=>{
      const p=db.pending()
      return p&&!p.claimed&&sameTicket(p.ticket,ticket)&&now()<p.ticket.until?p:null
    }
    const initial=current()
    if(!initial||initial.staged?.sent)return
    if(initial.staged?.attempted===undefined){
      // Inspect Codex account and model before any new email commitment
      // (including recovered PREPARED outbox), never between confirm and marker-dispatch.
      if(live || typeof inspectCodex==='function'){
        const activeCodex=live?boundCodex:codex
        let ok
        try{ok=await inspectCodex(activeCodex)}catch(e){
          if(blockIfDrift(ticket,e))return
          throw e
        }
        if(!ok?.eligible){
          if(isClientBlocker(ok?.code)){
            db.blockClient(ticket,{code:ok.code,client:'codex',id:key()})
            return
          }
          return {type:initial.staged?'unknown':'auth-required',id:key()}
        }
        if(live ? (!ok.pin || pinDrifted(activeCodex.pin,ok.pin)) :
            (activeCodex?.pin && ok.pin && pinDrifted(activeCodex.pin,ok.pin))){
          db.blockClient(ticket,{code:'client-drift',client:'codex',id:key()})
          return
        }
        if(!current())return
      }
    }
    const request=db.stage(ticket)
    if(!request)return
    const p=current()
    if(!p?.staged||p.staged.sent)return
    const label=labelFor(request)
    let input=p.staged.input
    // Persist the point of no automatic resend BEFORE the external write.
    // After an unknown write, look for the same sent copy or the validated final.
    let id
    if(p.staged.attempted===undefined){
      let g,checked
      try{
        g=await workspace()
        // A worker can die with a prepared input. Recheck that exact document's
        // owner, sharing and full bytes without editing or replacing it.
        const recovery=needsCapture(ticket,request)?{candidate:p.staged.candidate,
          remember:id=>db.signal(ticket,{type:'located',id})}:undefined
        checked=await g.input(ticket,request,p.created,current,input,recovery)
      }catch(e){
        if(blockIfDrift(ticket,e))return
        throw e
      }
      if(input)check(checked===input,'Different saved input')
      else{
        input=checked
        if(!current()||!db.signal(ticket,{type:'prepared',id:input}))return
      }
      const evidence=await confirm(ticket)
      if(evidence===false)return
      if(live){
        try{membership.assertDispatchPin(boundCodex)}catch(e){
          if(blockIfDrift(ticket,e))return
          throw e
        }
      }
      if(!current()||!db.signal(ticket,{type:'marker-dispatch',id:ticket.offer,evidence}))return
      try{id=await g.submit(ticket,input,label)}catch(e){
        if(blockIfDrift(ticket,e))return
        throw e
      }
    }else{
      try{
        const g=await workspace()
        id=await g.sent(ticket,input,label)
      }catch(e){
        if(blockIfDrift(ticket,e))return
        throw e
      }
    }
    if(id)db.signal(ticket,{type:'sent',id})
  }
  async function read(p){
    if(!p)return null
    const {ticket}=p
    if(!p.staged||p.staged.attempted===undefined){
      const signal=await dispatch(ticket)
      return signal?{signal}:null
    }
    // Coalesce duplicate notifications. The scheduled read still verifies
    // the full document and version, followed by the release check.
    if(previewBlocked(p))return null
    const request=p.claimed?db.claimed(ticket)?.request:db.stage(ticket)
    if(!request)return null
    const captured=p.staged.capture
    let original,timing,observedPreview
    if(captured){
      const {id,sha256,version,evidence}=captured,bytes=db.bytes(sha256)
      const body=decodeSaved(bytes,ticket,request,version)
      check(body,'Invalid frozen response')
      original={id,execution:id,source:'private-file',version,bytes,evidence,...body}
    }else{
      try{
        const g=await workspace()
        p=db.pending()
        if(!p||!sameTicket(p.ticket,ticket)||(!p.claimed&&now()>=p.ticket.until)||
          !p.staged||p.staged.attempted===undefined||p.staged.capture)return null
        if(previewBlocked(p))return null
        observedPreview=p.staged.preview??null
        const readStartedAt=now()
        original=await g.original(ticket,p.staged.attempted,request,
          (type,id)=>db.signal(ticket,{type,id}))
        const readCompletedAt=now()
        timing={readStartedAt,readCompletedAt}
      }catch(e){
        if(blockIfDrift(ticket,e))return null
        throw e
      }
    }
    if(!original){
      if(observedPreview)db.fileChanged(ticket,undefined,observedPreview)
      const latest=db.pending()
      if(latest&&sameTicket(latest.ticket,ticket)&&latest.staged&&!latest.staged.sent&&
        !latest.claimed&&now()<latest.ticket.until)await dispatch(ticket)
      return null
    }
    const receipt=await finishTurn({request},original)
    receipt.original={bytes:original.bytes,version:original.version}
    if(needsCapture(ticket,request)&&!captured&&
      !db.captureFile(ticket,receipt,original.evidence,timing,observedPreview))return null
    p=db.pending()
    if(!p||!sameTicket(p.ticket,ticket)||!p.staged||(!p.claimed&&now()>=p.ticket.until))return null
    if(original.evidence){
      const pinned=p.staged.verified
      if(pinned)check(pinned.id===original.id&&pinned.sha256===original.evidence.sha256,
        'Verified file changed before admission')
      else db.signal(ticket,{type:'verified-file',id:original.id,evidence:original.evidence})
    }
    if(provesDelivery(receipt,request)){
      // A sent message alone does not prove delivery. The calling protocol identifies its proof.
      if(!p.delivery)db.signal(ticket,{type:'delivered',id:original.id})
    }
    return {receipt,provenWorker:'private-'+ticket.offer}
  }
  return {notify:dispatch,read,confirm,close:()=>channel?.close()}
}

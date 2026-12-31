import {requestFor} from '../protocol/ask.mjs'
import {verifyLaneReadback,verifyStoredStatus} from '../relay/history.mjs'
import {validateSnapshot,pairOf,markerCount} from '../relay/snapshot.mjs'
import {actionFor,reserve,confirmStored,confirmMarker} from './outbox.mjs'

// No provider write in this module. A reservation authorizes one attempt.
// Reopening an unfinished reservation can only verify it or request review.
export function dispatchStep(s,now,x,allowWrite){
  const rows=validateSnapshot(s,x,now),box=s.outbox
  const {marker,text,key}=requestFor(s)
  if(rows.length===s.round*2)return {decision:'RESULT_AVAILABLE'}
  if(box.stage==='ASK_RESERVED'){
    if(rows.length!==s.round*2-1)return {decision:'VERIFY_ASK'}
    if(x.receipt==null){
      if(s.profile!=='continuous'||!x.status)return {decision:'VERIFY_ASK'}
      const id=verifyStoredStatus(x.status,s,rows.at(-1))
      return confirmStored(s,now,id)
    }
    verifyLaneReadback({pair:pairOf(s),rosters:x.rosters,conversationId:s.conversationId,
      anchor:s.anchor,history:x.history,receipt:x.receipt,run:s.run,n:s.round,profile:s.profile})
    return confirmStored(s,now,x.receipt.message_id)
  }
  const sent=markerCount(s,x,marker)
  if(box.stage==='MARKER_RESERVED'){
    if(rows.length!==s.round*2-1||sent!==1)return {decision:'VERIFY_MARKER'}
    return confirmMarker(s,now)
  }
  const kind=actionFor(box)
  if(!kind||!allowWrite)return {decision:'HOLD'}
  if(sent||rows.length!==2*s.round-(kind==='ASK'?2:1))return {decision:'CONFLICT'}
  const command=kind==='ASK'
    ?{kind,as:s.agents.chatgpt,to:s.agents.gemini,conversationId:s.conversationId,
      workspace:s.workspace,text,idempotency_key:key}
    :{kind,route:s.route,subject:marker,body:marker,mime:'text/plain'}
  return reserve(s,now,command)
}

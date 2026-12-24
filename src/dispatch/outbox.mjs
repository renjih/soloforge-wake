// Durable intent and reservation state. Only reserve() can issue a command.
// The caller persists the reservation before giving the command to a transport.
const steps={ASK_READY:'ASK',MARKER_READY:'MARKER'}
export function pending(round){
  return {round,stage:'ASK_READY'}
}
export function reserve(s,now,command){
  const box=s.outbox,kind=steps[box?.stage]
  if(!kind||box.round!==s.round||kind!==command.kind||s.mode!=='ACTIVE')
    throw Error('No matching pending action')
  box.stage=kind+'_RESERVED'
  box.since=now
  s.changed=now
  return {decision:'RESERVED',command}
}
export function confirmStored(s,now,id){
  if(s.outbox?.stage!=='ASK_RESERVED'||s.outbox.round!==s.round||
    typeof id!=='string'||!id.trim()||id.length>180||s.ids.includes(id))throw Error('Invalid ASK confirmation')
  s.ids.push(id)
  s.outbox={round:s.round,stage:'MARKER_READY'}
  s.changed=now
  s.phase='WAIT_WAKE'
  return {decision:'ASK_STORED'}
}
export function confirmMarker(s,now){
  if(s.outbox?.stage!=='MARKER_RESERVED'||s.outbox.round!==s.round)throw Error('Invalid marker confirmation')
  s.outbox={round:s.round,stage:'WAIT_RESULT'}
  s.changed=now
  s.phase='WAIT_RESULT'
  return {decision:'MARKER_OBSERVED'}
}
export function actionFor(box){return steps[box?.stage]??null}

import {projectProof} from './project-proof.mjs'
import {millis,stats} from './trace.mjs'
const check=x=>{if(!x)throw Error('Inconsistent project trial')}
const delta=(a,b)=>(millis(b)-millis(a))/1000
export function reuseProof(d){
  check(d.named===true&&d.parallelVerification===true&&d.rows.length===d.turns.length)
  const v=projectProof(d)
  const rows=d.rows.map((r,i)=>{
    const [ask,result]=d.messages.slice(i*2,i*2+2).map(m=>m.created_at)
    const t=d.turns[i],start=new Date(t.startedAt*1000).toISOString()
    const ack=new Date(t.completedAt*1000).toISOString(),inbox=d.inbox[i].at
    const reads=r.readAttempts
    check(r.ordinal===i+1&&r.signalMatched===true&&r.assisted===(i===0)&&
      ['queued_offline','queued_unconfirmed','queued_online','delivered','queued'].includes(r.askQueue))
    const queued=r.provider
    check(queued.ordinal===i+1&&queued.messageId===d.messages[2*i].message_id&&
      millis(queued.observed)>=millis(ask)&&queued.initial==='queued'&&queued.status==='queued'&&
      queued.modelRead==='unverified'&&['read','accepted','ack','delivered'].every(k=>queued[k]===null)&&
      queued.reasonAtSend===(i===0?'roster_reports_offline':'session_readiness_unavailable'))
    if(i===0){
      const f=r.fault
      check(reads.length===2&&f.tool==='read_relay_conversation'&&f.status===503&&
        f.operation==='authenticate_agent'&&f.code==='auth_unavailable'&&f.retryAfter===1&&
        f.action==='STOP_THEN_ASSISTED'&&millis(f.at)>=millis(reads[0])&&
        millis(reads[1])>=millis(f.at)+1000)
    }else check(r.fault===null&&reads.length===1)
    const points=[ask,r.signalSent,inbox,...reads,r.sendAttempt,result,start,r.bind,r.eventRead,ack].map(millis)
    check(points.every((x,j)=>!j||points[j-1]<=x))
    check(t.items.length===6&&v.toolCalls[i]===4)
    return {ordinal:r.ordinal,assisted:r.assisted,mailToReadCall:delta(inbox,reads[0]),
      mailToResult:delta(inbox,result),resultToStart:delta(result,start),workToAck:delta(start,ack),
      resultToAck:delta(result,ack),elapsed:delta(ask,ack)}
  })
  const normal=rows.filter(x=>!x.assisted)
  return {mode:'OFFLINE_REUSE_REPLAY',separateSeeds:rows.length,rows,
    unassisted:normal.length,automaticRecoveryVerified:false,
    normalAck:stats(normal.map(x=>x.resultToAck)),liveRunVerified:false}
}

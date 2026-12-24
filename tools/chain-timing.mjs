// Evidence to the common 18-stage schema. Unknown times stay null.
// "resultRead" is the completion of the worker's matching event lookup.
import {timeline,millis,stats} from './trace.mjs'
import {verifyIsolated,verifyLatency,verifyLanes} from './isolated.mjs'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
const at=(source,utc)=>({source,utc})
// Never promote completion of a read into an acknowledgement.
export function returnBreakdown(proof,source){
  const rows=proof.timeline.map((s,i)=>{
    const t=proof.timing[i],finish=millis(s.ack)
    const row={beforeStart:s.resultToWork,
      startToIdentity:(millis(source.rows[i].bindReturn)-millis(s.work))/1000,
      identityToChecks:(millis(t.readsReturned)-millis(source.rows[i].bindReturn))/1000,
      checksToEnd:(finish-millis(t.readsReturned))/1000}
    if(Object.values(row).some(x=>x<0)||Math.abs(Object.values(row).reduce((v,x)=>v+x,0)-s.resultToAck)>0.001)
      throw Error('Inconsistent return breakdown')
    return {...row,worker:s.workToAck,total:s.resultToAck}
  })
  const prior=rows.slice(0,-1)
  return {forwarding:Object.fromEntries(Object.keys(prior[0]).map(k=>[k,stats(prior.map(x=>x[k]))])),
    terminal:rows.at(-1),causalEffect:null}
}
export function chainTiming(d){
  const proof=d.parallelVerification===true?(d.rounds===10?verifyLanes(d):verifyLatency(d)):verifyIsolated(d)
  const rows=proof.timeline.map((s,i)=>{
    const next=proof.timeline[i+1],row=d.rows[i]
    const observed={relayReceived:at('dm-log',s.ask),mailSent:at('mail-sent',row.mailSent),
      mailArrived:at('mail-inbox',s.mail),resultSubmitted:at('dm-log',s.result),
      originTriggered:at('worker-log',s.work),resultRead:at('worker-log',s.get),
      accepted:at('chat-history',s.ack)}
    if(next)observed.nextStarted=at('dm-log',next.ask)
    return timeline({route:'relay-event',round:i+1,observed})
  })
  const combined=proof.timeline.reduce((sum,s)=>sum+s.elapsed,0)
  const overlap=rows.reduce((sum,r)=>sum+(r.seconds.overlapBeforeAck||0),0)
  const idle=proof.timeline.slice(1).reduce((sum,r,i)=>
    sum+Math.max(0,millis(r.ask)-millis(proof.timeline[i].ack))/1000,0)
  if(Math.abs(combined-overlap+idle-proof.firstAskToLastAck)>0.001)throw Error('Unexplained wall time')
  return {mode:'OFFLINE_TIMING_REPLAY',rows,combined,overlap,idle,
    wall:proof.firstAskToLastAck,...(proof.timing?{breakdown:returnBreakdown(proof,d)}:{}),readToFinal:stats(proof.timeline.map(t=>(millis(t.ack)-millis(t.get))/1000)),
    liveRunVerified:false}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const data=['relay-isolated','relay-latency','relay-lanes'].map(x=>
    chainTiming(JSON.parse(readFileSync(new URL('../evidence/'+x+'.json',import.meta.url),'utf8'))))
  console.log(JSON.stringify(data,null,2))
}

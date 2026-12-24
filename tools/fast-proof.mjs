// Consistency replay of redacted observations. No access to provider accounts.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {timeline,millis,stats} from './trace.mjs'
import {verifyLanes} from './isolated.mjs'
const delta=(a,b)=>(millis(b)-millis(a))/1000
const at=(source,utc)=>({source,utc})
const check=x=>{if(!x)throw Error('Inconsistent fast receipt evidence')}
const load=file=>JSON.parse(readFileSync(new URL('../evidence/'+file+'.json',import.meta.url),'utf8'))
function windows(calls,expected,start,end){
  check(calls.length===expected.length)
  const match=new Map()
  for(const [tool,request,reply,status] of calls){
    check(expected.includes(tool)&&!match.has(tool)&&status==='ok'&&
      delta(start,request)>=0&&delta(request,reply)>=0&&delta(reply,end)>=-1)
    match.set(tool,reply)
  }
  return match
}
export function fastProof(data){
  const {rows}=data
  check(data.schema==='wake-fast-1'&&rows.length===10&&data.scopeVerified===true&&data.threadTurns===10&&
    data.sent===10&&data.received===10&&data.messages===20&&data.events===10&&data.saved===10)
  check(['first-assisted','automatic'].includes(data.variant))
  const unique=new Set()
  const traces=[],intervals=rows.map((r,i)=>{
    const n=i+1,next=rows[i+1]
    check(r.n===n&&r.slot===n&&r.askValue===18*2**i-1&&r.value===r.askValue*2&&r.finalValue===r.value&&
      r.senderMatched&&r.eventMatched&&r.originalMatched&&r.cloudOnlyReads&&r.committed&&r.revision===5*n&&
      r.acceptedRound===n&&r.turnCompleted&&r.trigger==='relay.message'&&r.recovery===false&&r.readFailures===0)
    check(r.assistedLocal===(data.variant==='first-assisted'&&n===10)&&
      Number.isInteger(r.compactions)&&r.compactions>=0&&(!r.assistedLocal||r.compactions===1))
    for(const id of [r.turn,r.event,r.dmAsk,r.dmResult,r.original]){
      check(typeof id==='string'&&/^[a-z]+[0-9]+$/.test(id)&&!unique.has(id));unique.add(id)
    }
    check(r.eventResult===r.dmResult&&r.turnEvent===r.event&&r.inboxOriginal===r.original)
    check(Number.isInteger(r.reads)&&r.reads>=1&&r.reads===r.polls.length&&r.polls.length<=30)
    const gem=windows(r.gemini,['list_relay_agents','read_relay_conversation','send_relay_message'],r.inbox,r.started)
    const worker=windows(r.worker,['use_relay_identity','list_relay_agents','read_relay_conversation','get_event'],r.started,r.ack)
    const first=r.gemini[0][1],last=r.gemini.at(-1)
    check(last[0]==='send_relay_message'&&delta(last[1],r.result)>=-1&&delta(r.result,last[2])>=0&&
      delta(gem.get('list_relay_agents'),last[1])>=0&&delta(gem.get('read_relay_conversation'),last[1])>=0)
    const bind=worker.get('use_relay_identity'),get=worker.get('get_event')
    const checks=r.worker.map(x=>x[2]).sort().at(-1)
    check(r.worker[0][0]==='use_relay_identity'&&r.worker.slice(1).every(x=>delta(bind,x[1])>=0))
    const order=[r.created,r.askAttempt,r.ask,r.askVerified,r.mailAttempt,r.sent,r.inbox,first,r.result,
      r.started,bind,get,checks,r.ack,r.observed,r.saved,...(next?[next.created]:[])]
    // Gmail internalDate in this dataset has whole-second granularity.
    // Compare the send boundary at common precision. Keep raw times unchanged.
    check(order.slice(1).every((x,i)=>i===4?
      Math.floor(millis(order[i])/1000)<=Math.floor(millis(x)/1000):delta(order[i],x)>=0))
    check(r.polls.every((x,i)=>delta(i?r.polls[i-1]:r.sent,x)>= (i?5:60))&&delta(r.polls.at(-1),r.observed)>=0)
    const observed={created:at('worker-log',r.created),submit:at('worker-log',r.askAttempt),
      relayReceived:at('dm-log',r.ask),mailSent:at('mail-sent',r.sent),mailArrived:at('mail-inbox',r.inbox),
      resultSubmitted:at('dm-log',r.result),originTriggered:at('worker-log',r.started),
      resultRead:at('worker-log',get),accepted:at('chat-history',r.ack)}
    if(next)observed.nextStarted=at('dm-log',next.ask)
    const trace=timeline({route:'relay-event',round:n,observed})
    traces.push(trace)
    return {askToInbox:delta(r.ask,r.inbox),inboxToFirstCall:delta(r.inbox,first),inboxToResult:delta(r.inbox,r.result),
      askToResult:delta(r.ask,r.result),resultToStart:delta(r.result,r.started),workToAck:delta(r.started,r.ack),
      startToBind:delta(r.started,bind),bindToChecks:delta(bind,checks),checksToAck:delta(checks,r.ack),
      resultToRead:trace.seconds.returnToRead,resultToAck:trace.seconds.returnToAck,askToAck:delta(r.ask,r.ack),
      ackToObserved:delta(r.ack,r.observed),observedToSave:delta(r.observed,r.saved),resultToSave:delta(r.result,r.saved),
      ackToNext:next?delta(r.ack,next.ask):null,resultToNext:trace.seconds.resultToNext,
      askToNext:next?delta(r.ask,next.ask):null,threadObservations:r.reads}
  })
  const metrics=Object.fromEntries(Object.keys(intervals[0]).map(k=>[k,stats(intervals.map(s=>s[k]))]))
  const wall=delta(rows[0].ask,rows.at(-1).ack)
  check(intervals.reduce((sum,r)=>sum+r.askToAck+(r.ackToNext??0),0)===wall)
  return {mode:'OFFLINE_CONSISTENCY_ONLY',liveRunVerified:false,wall,metrics,intervals,traces,
    assistedLocal:rows.filter(r=>r.assistedLocal).length,
    within60:intervals.filter(r=>r.resultToAck<=60).length,
    observations:rows.reduce((sum,r)=>sum+r.reads,0)}
}
export function compare(){
  const a=verifyLanes(load('relay-lanes')),b=fastProof(load('relay-fast'))
  check(b.assistedLocal===0)
  const prev=a.timeline.slice(0,-1)
  const baseline={wall:a.firstAskToLastAck,resultToAck:stats(a.timeline.map(r=>r.resultToAck)),
    resultToNext:stats(prev.map((r,i)=>delta(r.result,a.timeline[i+1].ask))),
    askToNext:stats(prev.map((r,i)=>delta(r.ask,a.timeline[i+1].ask)))}
  return {baseline,...b,causalEffect:null}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(compare(),null,2))

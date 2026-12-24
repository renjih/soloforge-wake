// Redacted chain verifier. Does not contact a provider or certify an account.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {millis,stats,timeline} from './trace.mjs'
const need=x=>{if(!x)throw Error('Inconsistent continuous evidence')}
const seconds=(a,b)=>a==null||b==null?null:(millis(b)-millis(a))/1000
function calls(rows,names,start,end){
  need(Array.isArray(rows))
  const pending=new Set(names),times={}
  for(const [tool,a,b,status] of rows){
    need(names.includes(tool)&&seconds(start,a)>=-1&&seconds(a,b)>=0&&seconds(b,end)>=-1)
    if(status==='ok'){
      need(pending.delete(tool))
      times[tool]=b
    }else need(status==='error'&&pending.has(tool)&&['list_relay_agents','read_relay_conversation'].includes(tool))
  }
  need(pending.size===0&&rows.length<=names.length+1)
  return times
}
export function continuousProof(data){
  const {rows}=data
  need(data.schema==='wake-continuous-1'&&data.route==='relay-gmail-event'&&data.target===30&&
    Array.isArray(rows)&&rows.length>0&&rows.length<=30&&data.committed===rows.length&&
    data.monitors===10&&data.monitorReadback===true&&data.onlineHost===true)
  const cross=data.crossCheck,boot=data.initialAttempt
  need(cross?.messages===2*rows.length&&cross.unique===cross.messages&&cross.identity===true&&
    cross.workerTurns===rows.length&&cross.gmail.length===2&&cross.gmail.every(x=>x===rows.length))
  if(boot){
    need(boot.status===503&&boot.operation==='send_direct_message'&&boot.code==='unlisted_code'&&
      boot.retryAfterSeconds===2&&boot.sameKeyByHost&&boot.providerKeyRedacted&&
      rows[0].reissued&&rows[0].engineer&&rows[0].path==='restart'&&
      rows[0].retries[0].failed===boot.failure&&seconds(boot.created,boot.submit)>=0&&
      seconds(boot.submit,boot.failure)>=0&&seconds(boot.failure,boot.engineerRestart)>=0&&
      seconds(boot.engineerRestart,rows[0].created)>=0)
  }
  const ids=new Set(),traces=[],groups=Array.from({length:10},()=>[])
  const at=(source,utc)=>utc==null?null:{source,utc}
  let revision=0
  const intervals=rows.map((r,i)=>{
    const n=i+1,next=rows[i+1]
    need(n===r.n&&r.slot===1+i%10&&r.askValue===18*2**i-1&&r.value===2*r.askValue&&
      r.value===r.finalValue&&r.value===r.committedValue&&r.trigger==='relay.message'&&
      r.original===r.inboxOriginal&&r.event===r.turnEvent&&r.resultId===r.eventMessage&&
      r.resultId===r.sentResult&&r.turn===r.savedTurn&&r.event===r.savedEvent)
    groups[r.slot-1].push(n)
    for(const id of [r.original,r.event,r.askId,r.resultId,r.turn]){
      need(typeof id==='string'&&/^[a-z]+\d+$/.test(id)&&!ids.has(id))
      ids.add(id)
    }
    need(['normal','restart','backfill','automatic-retry'].includes(r.path)&&
      typeof r.engineer==='boolean'&&typeof r.reissued==='boolean'&&
      r.bound===true&&r.cloudReadOnly===true&&r.trusted===true&&r.mailVerified===true)
    if(r.lookup!=null)need(r.path==='backfill'&&seconds(r.result,r.lookup)>=60)
    if(r.path==='backfill')need(r.lookup!=null)
    if(r.path==='restart')need(r.engineer)
    if(r.path==='automatic-retry')need(!r.engineer&&(r.retries.length||r.worker.length>4||r.gemini.length>3))
    if(r.path==='normal')need(!r.engineer&&!r.reissued&&!r.retries.length&&r.lookup==null&&r.worker.length===4&&r.gemini.length===3)
    if(r.reissued)need(r.retries.some(x=>x.tool==='send_relay_message'&&seconds(x.failed,x.retry)>=2))
    for(const e of r.retries){
      need(e.status===503&&['send_relay_message','read_relay_conversation','list_relay_agents'].includes(e.tool))
      if(e.retry!=null)need(seconds(e.failed,e.retry)>=(e.tool==='send_relay_message'?2:1))
    }
    revision+=5+Number(r.reissued)+Number(r.lookup!=null)
    need(r.revision===revision)
    const b=calls(r.gemini,['list_relay_agents','read_relay_conversation','send_relay_message'],r.inbox,r.ack)
    const a=calls(r.worker,['use_relay_identity','get_event','list_relay_agents','read_relay_conversation'],r.started,r.ack)
    const bind=a.use_relay_identity,reads=Object.values(a).sort().at(-1),first=r.gemini[0][1]
    need(r.worker[0][0]==='use_relay_identity'&&r.worker.slice(1).every(x=>seconds(bind,x[1])>=0))
    const send=r.gemini.at(-1)
    need(send[0]==='send_relay_message'&&seconds(send[1],r.result)>=-1&&seconds(r.result,send[2])>=0&&
      seconds(b.list_relay_agents,send[1])>=0&&seconds(b.read_relay_conversation,send[1])>=0)
    const order=[r.created,r.attempt,r.ask,r.readBack,r.mailAttempt,r.sent,r.inbox,first,r.result,r.started,bind,
      reads,r.ack,r.observed,r.committed,r.stored,...(next?[next.created]:[])]
    need(order.every(x=>typeof x==='string')&&order.slice(1).every((x,j)=>
      j===4?Math.floor(millis(x)/1000)>=Math.floor(millis(order[j])/1000):seconds(order[j],x)>=0))
    need(r.polls.length>=1&&r.polls.length<=30&&r.polls.every((p,j)=>
      seconds(j?r.polls[j-1]:r.sent,p)>=(j?5:0))&&seconds(r.polls.at(-1),r.observed)>=0)
    const observed={created:at('worker-log',r.created),submit:at('worker-log',r.attempt),
      relayReceived:at('dm-log',r.ask),mailSent:at('mail-sent',r.sent),mailArrived:at('mail-inbox',r.inbox),
      resultSubmitted:at('dm-log',r.result),originTriggered:at('worker-log',r.started),
      resultRead:at('worker-log',a.get_event),accepted:at('chat-history',r.ack),
      nextStarted:at('dm-log',next?.ask)}
    const detail=timeline({profile:'continuous',route:r.lookup?'relay-recovery':'relay-event',round:n,observed})
    traces.push(detail)
    return {askToInbox:seconds(r.ask,r.inbox),inboxToFirstCall:seconds(r.inbox,first),
      inboxToResult:seconds(r.inbox,r.result),askToResult:seconds(r.ask,r.result),
      resultToStart:seconds(r.result,r.started),startToFirstCall:seconds(r.started,r.worker[0][1]),
      startToBind:seconds(r.started,bind),bindToReads:seconds(bind,reads),readsToAck:seconds(reads,r.ack),
      workToAck:seconds(r.started,r.ack),resultToRead:detail.seconds.returnToRead,
      resultToAck:detail.seconds.returnToAck,askToAck:seconds(r.ask,r.ack),ackToObserved:seconds(r.ack,r.observed),
      observedToSave:seconds(r.observed,r.committed),resultToSave:seconds(r.result,r.committed),
      resultToNext:seconds(r.result,next?.ask),ackToNext:seconds(r.ack,next?.ask),
      askToNext:seconds(r.ask,next?.ask),observations:r.polls.length}
  })
  const aggregate=set=>Object.fromEntries(Object.keys(intervals[0]).map(k=>[k,stats(set.map(x=>x[k]))]))
  const normal=intervals.filter((_,i)=>rows[i].path==='normal')
  const wall=seconds(rows[0].ask,rows.at(-1).ack)
  need(intervals.reduce((s,x)=>s+x.askToAck+(x.ackToNext??0),0)===wall)
  return {mode:'OFFLINE_CONSISTENCY_ONLY',liveRunVerified:false,wall,rows:rows.length,normal:normal.length,
    within60:intervals.filter(x=>x.resultToAck<=60).length,
    engineer:rows.filter(x=>x.engineer).length,backfill:rows.filter(x=>x.lookup!=null).length,
    metrics:aggregate(intervals),normalMetrics:aggregate(normal),groups,intervals,traces}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const src=new URL('../evidence/relay-continuous.json',import.meta.url)
  const result=continuousProof(JSON.parse(readFileSync(src,'utf8')))
  console.log(JSON.stringify(result,null,2))
}

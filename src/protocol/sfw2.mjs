// Read-only SFW2 one-round pilot. Input from the authenticated A side.
// An ACCEPT must be independently matched to the event, thread and final output
// before the adapter supplies it. A marker or delivery receipt cannot stand in.
import {agentNames} from '../identity/pair.mjs'
import {millis} from '../shared/time.mjs'
const check=value=>{if(!value)throw Error('Invalid or ambiguous project history')}
const key=x=>typeof x==='string'&&x.length>0&&x.trim()===x
export function checkProject({project,agents,until,now,messages,complete,accepted=[],inbox=[]}){
  check(typeof project==='string'&&/^[A-Z][A-Z0-9]{3,11}$/.test(project)&&complete===true&&
    [messages,accepted,inbox].every(Array.isArray))
  const names=agentNames(agents),cutoff=millis(until),clock=millis(now)
  const prefix='SFW2 '+project+' ',ids=new Set(),events=new Set(),runs=new Map()
  let prev=-Infinity,active
  for(const m of messages){
    check(typeof m?.text==='string')
    if(m.text.trim().split(/\s+/,2).join(' ')!=='SFW2 '+project)continue
    const match=m.text.slice(prefix.length).match(/^([A-F0-9]{20}) (1 ASK\n17|1 RESULT\n34|CONTROL (?:STOP|PAUSE|RESUME))$/)
    check(m.text.startsWith(prefix)&&match&&key(m.message_id)&&!ids.has(m.message_id))
    ids.add(m.message_id)
    const [,run,op]=match,reply=op==='1 RESULT\n34',time=millis(m.created_at)
    check(time>=prev&&time<=clock&&time<cutoff&&m.mine===!reply&&
      m.sender===(reply?names.gemini:names.chatgpt))
    prev=time
    if(op==='1 ASK\n17'){
      check(!runs.has(run)&&runs.size<3&&!active)
      active={run,ask:time,state:'WAIT_MARKER'}
      runs.set(run,active)
    }else{
      check(active?.run===run)
      if(op==='CONTROL STOP'){active.state='STOPPED';active=null}
      else if(op==='CONTROL PAUSE'){check(active.state==='WAIT_MARKER');active.state='PAUSED'}
      else if(op==='CONTROL RESUME'){check(active.state==='PAUSED');active.state='WAIT_MARKER'}
      else{
        check(reply&&active.state==='WAIT_MARKER')
        active.result=time;active.resultId=m.message_id;active.state='WAIT_ACCEPT';active=null
      }
    }
  }
  for(const r of inbox){
    const s=runs.get(r.run),ts=millis(r.at)
    check(s&&s.mail===undefined&&r.exact===true&&ts>=s.ask&&ts<=clock&&ts<cutoff&&
      (s.result===undefined||ts<=s.result))
    s.mail=ts
    if(s.state==='WAIT_MARKER')s.state='WAIT_WAKE'
  }
  for(const a of accepted){
    const s=runs.get(a.run),ts=millis(a.at)
    check(s&&s.state==='WAIT_ACCEPT'&&a.verified===true&&a.messageId===s.resultId&&
      key(a.eventId)&&!events.has(a.eventId)&&ts>=s.result&&ts<=clock&&ts<cutoff)
    events.add(a.eventId)
    s.state='ACCEPTED';s.ack=ts
  }
  const data=[...runs.values()]
  const rows=data.map((s,i)=>{
    if(i+1<data.length&&s.state!=='STOPPED')check(s.ack<=data[i+1].ask)
    const closed=['ACCEPTED','STOPPED'].includes(s.state)
    const state=closed?s.state:clock>=cutoff?'EXPIRED':s.state
    const wait=state.startsWith('WAIT_')?(clock-(s.result??s.mail??s.ask))/1000:null
    return {ordinal:i+1,state,waitSeconds:wait,overTarget:wait!==null&&wait>60,
      markerObserved:s.mail!==undefined,mailToResult:s.result!=null&&s.mail!=null?(s.result-s.mail)/1000:null,
      resultToAck:s.ack!=null?(s.ack-s.result)/1000:null}
  })
  return {rows,remaining:3-rows.length,canStart:clock<cutoff&&rows.length<3&&
    rows.every(x=>x.state==='ACCEPTED'||x.state==='STOPPED'),automaticRetry:false}
}

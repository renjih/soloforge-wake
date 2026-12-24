import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

// Preserve absence. Never substitute "next ask" for ACK or model start.
export const stages=['created','signal','submit','relayReceived','eventDelivered','webhookReceived',
  'mailSent','mailArrived','triggered','claimed','started','completed','resultSubmitted',
  'reverseSignal','originTriggered','resultRead','accepted','nextStarted']
const refs=new Set(['dm-log','mail-sent','mail-inbox','event-log','chat-history','worker-log',
  'script-log','provider-receipt','operator','local-test'])
import {millis} from '../src/shared/time.mjs'
export {millis}
export function stats(samples){
  if(!Array.isArray(samples)||samples.some(x=>x!==null&&!Number.isFinite(x)))throw Error('bad sample')
  const a=samples.filter(x=>x!==null).sort((x,y)=>x-y),n=a.length
  const round=x=>Number(x.toFixed(3))
  return {n,missing:samples.length-n,mean:n?round(a.reduce((s,t)=>s+t,0)/n):null,
    median:n?round((a[(n-1)>>1]+a[n>>1])/2):null,p95:n?a[Math.ceil(.95*n)-1]:null,max:n?a[n-1]:null}
}
const diff=(a,b)=>a==null||b==null?null:(millis(b)-millis(a))/1000
export function timeline({route,round,observed,profile}){
  if(!['relay-event','relay-recovery','relay-webhook','simulation'].includes(route)||
    !Number.isInteger(round)||round<1||round>(profile==='continuous'?30:10)||!observed||Array.isArray(observed)||
    typeof observed!=='object'||Object.keys(observed).some(x=>!stages.includes(x)))throw Error('unknown trace')
  const events={},t={}
  for(const key of stages){
    const e=observed[key]
    if(e==null){events[key]=null;continue}
    millis(e.utc)
    if(!refs.has(e.source)||e.source==='local-test'&&route!=='simulation')throw Error('invalid evidence')
    t[key]=e.utc
    events[key]={utc:e.utc,source:e.source}
  }
  for(const chain of [
    ['created','signal','submit','relayReceived','eventDelivered','webhookReceived'],
    ['created','mailSent','mailArrived','triggered','claimed','started','completed','resultSubmitted'],
    // A worker may dispatch its next ASK before it posts its own final answer.
    // These milestones share a prefix but neither can prove the other occurred.
    ...['accepted','nextStarted'].map(end=>['created','submit','relayReceived','claimed','started',
      'completed','resultSubmitted','reverseSignal','originTriggered','resultRead',end])
  ]){
    let prev=-Infinity
    for(const k of chain)if(t[k]){
      if(millis(t[k])<prev)throw Error('clock or ordering conflict')
      prev=millis(t[k])
    }
  }
  const seconds={
    relay:diff(t.submit,t.relayReceived),webhook:diff(t.eventDelivered,t.webhookReceived),
    mail:diff(t.mailSent,t.mailArrived),wake:diff(t.mailArrived,t.triggered),
    execution:diff(t.started,t.completed),returnToStart:diff(t.resultSubmitted,t.originTriggered),
    returnToRead:diff(t.resultSubmitted,t.resultRead),returnToAck:diff(t.resultSubmitted,t.accepted),
    resultToNext:diff(t.resultSubmitted,t.nextStarted),
    overlapBeforeAck:t.nextStarted&&t.accepted?Math.max(0,diff(t.nextStarted,t.accepted)):null,
    total:diff(t.created,t.accepted),
    outboundToStart:diff(t.created,t.started),finishToAck:diff(t.completed,t.accepted)}
  seconds.outsideTargetExecution=seconds.total==null||seconds.execution==null?null:
    Number((seconds.total-seconds.execution).toFixed(3))
  if(Object.values(seconds).some(x=>x!==null&&x<0))throw Error('clock or ordering conflict')
  return {route,round,events,seconds}
}
function distribution(rows,fields){
  return Object.fromEntries(fields.map(([name,a,b])=>[name,stats(rows.map(r=>diff(r[a],r[b])))]))
}
export function historical(){
  const load=name=>JSON.parse(readFileSync(new URL('../evidence/'+name+'-20261223.json',import.meta.url),'utf8'))
  const {oneShot,recurring}=load('relay'),{rounds,nativeEvent}=load('control')
  const relayFields=[['askToReturn','ask','result'],['askToInbox','ask','mail'],
    ['inboxToReturn','mail','result'],['returnToNextAsk','result','next'],['askToNextAsk','ask','next']]
  return {
    relay:distribution(oneShot,relayFields),recurring:distribution(recurring,relayFields),
    offhandEvent:distribution(nativeEvent.rows,[...relayFields,['returnToAck','result','ack'],['askToAck','ask','ack']]),
    control:distribution(rounds,[['askToReturn','ask','returned'],['returnToStart','returned','started'],
      ['startToAck','started','ack'],['returnToAck','returned','ack'],['askToAck','ask','ack'],
      ['scheduleDeviation','plan','started']])}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const out=process.argv[2]==='--stdin'?JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,'')).map(timeline):historical()
    console.log(JSON.stringify(out,null,2))
  }catch{console.error('Invalid or incomplete evidence format');process.exitCode=1}
}

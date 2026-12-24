import vm from 'node:vm'
import {readFileSync} from 'node:fs'
import {createHmac} from 'node:crypto'
export const cfg={run:'LABRUN01',geminiEmail:'gemini@example.invalid',chatgptEmail:'gpt@example.invalid',
  gemini:'gemini',chatgpt:'chatgpt',timeoutMinutes:10,rounds:2,live:true}
export const env={CHATGPT_ID:'a1',GEMINI_ID:'b2',WORKSPACE_ID:'lab',
  RUN:cfg.run,BRIDGE_KEY:'a'.repeat(64),RELAY_SECRET:'b'.repeat(64),
  SCRIPT_URL:'https://script.google.com/macros/s/example/exec'}
export const hmac=(key,data)=>createHmac('sha256',key).update(data).digest('hex')
export function sim(mode,overrides={}) {
  const props=new Map([['CONFIG',JSON.stringify({...cfg,mode,...overrides})],['BRIDGE_KEY',env.BRIDGE_KEY]])
  const store={getProperty:k=>props.get(k),setProperty:(k,v)=>props.set(k,v),deleteProperty:k=>props.delete(k)}
  const s={sent:[],props,held:false,time:Date.now()-1000,quota:5,read:()=>JSON.parse(props.get('SESSION')),
    clocks:[],fetch:()=>{throw Error('network disabled')}}
  const api={
    Date:{now:()=>s.time},console:{log(){}},PropertiesService:{getScriptProperties:()=>store},
    LockService:{getScriptLock:()=>({tryLock:()=>{if(s.held)return false;s.held=true;return true},
      releaseLock:()=>s.held=false})},
    ScriptApp:{getProjectTriggers:()=>s.clocks,deleteTrigger:t=>s.clocks=s.clocks.filter(x=>x!==t),
      newTrigger:name=>({timeBased:()=>({everyMinutes:()=>({create:()=>s.clocks.push({getHandlerFunction:()=>name})})})})},
    ContentService:{MimeType:{JSON:'application/json'},createTextOutput:v=>({setMimeType:()=>v})},
    Utilities:{Charset:{UTF_8:1},computeHmacSha256Signature:(v,k)=>createHmac('sha256',k).update(v).digest()},
    MailApp:{getRemainingDailyQuota:()=>s.quota,sendEmail:(...args)=>{s.sent.push(args);if(s.fail) throw Error()}},
    UrlFetchApp:{fetch:(url,opt)=>{const out=s.fetch(url,opt)
      return {getResponseCode:()=>out.status||200,getContentText:()=>typeof out==='string'?out:JSON.stringify(out)}}}
  }
  vm.createContext(api)
  for(const f of ['Wake','Offhand']) vm.runInContext(readFileSync(new URL('../apps-script/'+f+'.gs',import.meta.url),'utf8'),api)
  s.api=api
  s.testTransport=async (url,opts)=>{
    s.envelope=opts.body
    return new Response(api.doPost({postData:{contents:opts.body}}))
  }
  if(mode==='offhand')props.set('OAUTH',JSON.stringify({id:'app',access:'mock',refresh:'refresh',expires:s.time+3600000}))
  if(overrides.live!==false) api.startWake()
  return s
}
export function dm(n,reverse=false) {
  const [sender,receiver,kind]=reverse?['b2','a1','RESULT']:['a1','b2','ASK']
  return {type:'dm.received',workspace_id:'lab',timestamp:new Date().toISOString(),data:{
    message:{id:'event-'+n+kind,agent_id:sender,text:'SFW1 LABRUN01 '+n+' '+kind+'\nprivate task'},
    recipients:[{agent_id:receiver,agent_name:'test',delivery_id:'d',seq:n}]}}
}
export function post(worker,s,event,override={},key=env.RELAY_SECRET) {
  const body=JSON.stringify(event)
  const req=new Request('https://example.invalid/relay',{method:'POST',body,
    headers:{'x-relay-signature':'sha256='+hmac(key,body)}})
  return worker.fetch(req,{...env,...override},s)
}

// Operator utility. Never send the workspace token to the Worker or Apps Script.
import {pathToFileURL} from 'node:url'
const ensure=(ok,why)=>{if(!ok)throw Error(why)}
export async function manage(command,env,send=fetch){
  const {CALLBACK,CHATGPT_ID,GEMINI_ID,RELAY_SECRET,RELAY_TOKEN,RELAY_HOST,SUBSCRIPTION_ID}=env
  const ids=[CHATGPT_ID,GEMINI_ID]
  ensure(ids.every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]+$/.test(x))&&ids[0]!==ids[1],'Set distinct agent IDs')
  ensure(/^https:\/\/[a-z0-9.-]+\/relay$/.test(CALLBACK),'Set CALLBACK to the Worker HTTPS /relay endpoint')
  const spec={events:['dm.received'],filter:{recipients:ids},url:CALLBACK,signature_scheme:'legacy'}
  if(command==='preview')return spec
  ensure(['inspect','health','install','uninstall'].includes(command),'Choose preview, inspect, health, install or uninstall')
  ensure(['cast.agentrelay.com','armadillo.agentrelay.com'].includes(RELAY_HOST),'Check RELAY_HOST')
  ensure(RELAY_TOKEN,'Missing RELAY_TOKEN')
  ensure(!RELAY_TOKEN.startsWith('rk_')||RELAY_HOST==='cast.agentrelay.com','Use cast for hosted rk_ keys')
  ensure(!RELAY_TOKEN.startsWith('ar_')||RELAY_HOST==='armadillo.agentrelay.com','Use armadillo for ar_ keys')
  async function request(method,path='',body){
    const r=await send('https://'+RELAY_HOST+'/v1/subscriptions'+path,{
      method,redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+RELAY_TOKEN,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined})
    ensure(r.ok,'Subscription API returned HTTP '+r.status)
    if(method==='DELETE')return
    return (await r.json()).data
  }
  const response=await request('GET')
  const list=Array.isArray(response)?response:response?.subscriptions
  ensure(Array.isArray(list),'Unexpected subscription list. No action.')
  const hits=list.filter(x=>x.url===CALLBACK)
  if(command==='inspect')return hits.map(x=>({id:x.id,active:x.is_active,events:x.events,filter:x.filter}))
  if(command==='install'){
    ensure(hits.length===0,'URL already subscribed. Inspect first.')
    ensure(/^[a-f0-9]{64}$/.test(RELAY_SECRET),'Set the 64-hex Relay signing secret')
    const entry=await request('POST','',{...spec,secret:RELAY_SECRET})
    ensure(entry?.id,'Inspect subscriptions before retrying.')
    return {created:entry.id}
  }
  ensure(typeof SUBSCRIPTION_ID==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(SUBSCRIPTION_ID)&&
    hits.length===1&&hits[0].id===SUBSCRIPTION_ID,'No matching unique URL and ID. No action.')
  const h=hits[0],rec=h.filter?.recipients
  ensure(Array.isArray(h.events)&&h.events.length===1&&h.events[0]==='dm.received'&&
    Array.isArray(rec)&&rec.length===2&&ids.every(i=>rec.includes(i))&&
    Object.keys(h.filter).length===1&&(!h.signature_scheme||h.signature_scheme==='legacy'),
    'Scope has changed. No action.')
  if(command==='health'){
    const page=await request('GET','/'+SUBSCRIPTION_ID+'/deliveries?limit=100')
    const rows=Array.isArray(page)?page:page?.deliveries
    ensure(Array.isArray(rows)&&rows.length<=100,'Unknown delivery response')
    const counts={pending:0,succeeded:0,failed:0,dead_letter:0}
    for(const row of rows){
      ensure(typeof row?.status==='string'&&Object.hasOwn(counts,row.status),'Unknown delivery status')
      counts[row.status]++
    }
    return {active:typeof h.is_active==='boolean'?h.is_active:null,counts,
      window:'latest page only',agentExecution:null}
  }
  await request('DELETE','/'+encodeURIComponent(SUBSCRIPTION_ID))
  return {removed:SUBSCRIPTION_ID}
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {console.log(JSON.stringify(await manage(process.argv[2]||'preview',process.env),null,2))}
  catch(err){console.error(err.message);process.exitCode=1}
}

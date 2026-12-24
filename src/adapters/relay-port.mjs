import {retryableAuth} from '../recovery/auth.mjs'

// Only the private connector boundary may call this, using the actual tool
// invocation and failed MCP envelope. Never pass DM, mail or transcript text.
const reads=new Set(['list_relay_agents','read_relay_conversation'])
const prefix="Relay operation failed. If a send was attempted, its outcome may be unknown. Retry only with the same supplied idempotency_key; if you omitted it and received no receipt, check the conversation before retrying. Upstream diagnostic: operation=authenticate_agent status=503 code=auth_unavailable. Relay asked to wait 1s before retrying (retry_after=1s).\ncorrelation_id: "
const correlation=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
export function readDiagnostic(name,res){
  if(!reads.has(name)||res?.isError!==true||res.content_truncated||
    (res.tool_name!==undefined&&res.tool_name!==name))return null
  const d=res.structuredContent?.diagnostic
  const diagnostic={operation:'authenticate_agent',status:503,code:'auth_unavailable',retryAfterMs:1000}
  if(res.structuredContent!=null)return retryableAuth(d)?diagnostic:null
  if(!Array.isArray(res.content)||res.content.length!==1||res.content[0]?.type!=='text')return null
  const s=res.content[0].text
  if(typeof s!=='string'||!s.startsWith(prefix)||s.length!==prefix.length+36||
    !correlation.test(s.slice(prefix.length)))return null
  return diagnostic
}
export function directDiagnostic(name,res){
  const direct=prefix.replace('authenticate_agent','send_direct_message').replace('auth_unavailable','unlisted_code')
    .replaceAll('1s','2s')
  if(name!=='send_relay_message'||res?.isError!==true||res.content_truncated||
    (res.tool_name!==undefined&&res.tool_name!==name)||res.structuredContent!=null||
    !Array.isArray(res.content)||res.content.length!==1||res.content[0]?.type!=='text')return null
  const s=res.content[0].text
  if(typeof s!=='string'||!s.startsWith(direct)||s.length!==direct.length+36||
    !correlation.test(s.slice(direct.length)))return null
  return {operation:'send_direct_message',status:503,code:'unlisted_code',retryAfterMs:2000}
}
export function relayPort(invoke,{directRecovery=false}={}){
  const permitted=new Set([...reads,'get_event','get_recent_events','get_relay_message_status','send_relay_message'])
  return async function relay(name,args){
    if(!permitted.has(name))throw Error('Unexpected Relay operation')
    let response
    try{response=await invoke(name,args)}catch{throw Error('Relay transport unavailable')}
    if(response?.isError)throw readDiagnostic(name,response)??
      (directRecovery===true?directDiagnostic(name,response):null)??Error('Unverified Relay error')
    const data=response?.structuredContent??JSON.parse(response?.content?.[0]?.text??'null')
    if(!data||typeof data!=='object'||Array.isArray(data)||data.error)throw Error('Invalid Relay result')
    return data
  }
}

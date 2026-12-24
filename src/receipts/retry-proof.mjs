import {retryableAuth} from '../shared/auth.mjs'

// scope.retryEvidence is an independent, authenticated provider trace supplied
// exclusively by the trusted host. Never copy it from a turn, email, DM or
// model output. Without that source, a five-call turn remains unconfirmed.
// The two attempts use the same IDs as the MCP calls on the authenticated
// thread. All timestamps here are UTC milliseconds. Turn bounds are seconds.
export function receiptCalls(calls,turn,scope){
  const reject=()=>{throw Error('Unverified cloud receipt')}
  const completed=calls.filter(c=>c.status==='completed')
  if(completed.length!==4||completed.some(c=>c.error||c.isError||c.result?.isError))reject()
  const proof=scope.retryEvidence
  if(calls.length===4&&proof==null)return {completed}
  const prefix='agent_relay_in_chatgpt.'
  const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0
  if(calls.length!==5||calls.some(c=>!id(c.id))||new Set(calls.map(c=>c.id)).size!==5||
    !proof||proof.authenticated!==true||proof.complete!==true||
    proof.thread!==scope.actualThread||proof.job!==scope.job||proof.turnId!==turn.id||
    proof.run!==scope.run||proof.round!==scope.round||!id(proof.eventId)||
    proof.eventId!==completed.find(c=>c.tool===prefix+'get_event')?.arguments?.eventId||
    !Array.isArray(proof.attempts)||proof.attempts.length!==2)reject()
  const failed=calls.find(c=>c.status==='failed')
  if(!failed||!['list_relay_agents','read_relay_conversation'].some(k=>failed.tool===prefix+k))reject()
  const repeated=completed.filter(c=>c.tool===failed.tool)
  if(repeated.length!==1||calls.indexOf(failed)>=calls.indexOf(repeated[0]))reject()
  const [first,second]=proof.attempts
  const signature=failed.arguments
  const allowed=failed.tool===prefix+'list_relay_agents'?
    ['status','include_stale']:['agent','limit','as','conversation_id']
  // Only exact, flat, scoped arguments are accepted. The mandatory keys and
  // values are validated again by finalReceipt on the four successful calls.
  const sameArgs=x=>signature&&x&&typeof x==='object'&&!Array.isArray(x)&&
    Object.keys(x).length===Object.keys(signature).length&&Object.keys(x).every(k=>
      allowed.includes(k)&&Object.hasOwn(signature,k)&&x[k]===signature[k]&&
      ['string','number','boolean'].includes(typeof x[k]))
  const matches=(e,c)=>e?.id===c.id&&e.status===c.status&&e.tool===c.tool&&
    sameArgs(c.arguments)&&sameArgs(e.arguments)&&
    Number.isSafeInteger(e.startedMs)&&Number.isSafeInteger(e.completedMs)&&
    e.startedMs>=turn.startedAt*1000&&e.startedMs<=e.completedMs&&
    e.completedMs<(turn.completedAt+1)*1000
  if(!matches(first,failed)||!matches(second,repeated[0])||!retryableAuth(first.diagnostic)||
    second.diagnostic!=null||second.error!=null||second.isError===true||
    second.startedMs-first.completedMs<first.diagnostic.retryAfterMs)reject()
  return {completed,retry:{tool:failed.tool.slice(prefix.length),waitMs:second.startedMs-first.completedMs}}
}

import {receiptCalls} from './retry-proof.mjs'

// Validate a final answer independently of the local storage receipt.
// Only provider-authenticated thread data, never mail or assistant summaries.
export function finalReceipt(turn,scope){
  const {run,round,rounds=10,historyLimit=30,job,thread,receiver,peer}=scope
  const reject=()=>{throw Error('Unverified cloud receipt')}
  if(!/^[A-F0-9]{20}$/.test(run)||![10,30].includes(rounds)||![10,30].includes(historyLimit)||
    !Number.isInteger(round)||round<1||round>rounds||
    !thread||scope.actualThread!==thread||!job||!turn?.id||turn.status!=='completed'||turn.error||
    !Number.isSafeInteger(turn.startedAt)||!Number.isSafeInteger(turn.completedAt)||
    turn.completedAt<turn.startedAt||!Array.isArray(turn.items))reject()
  const [head,...items]=turn.items,tail=items.pop(),txt=head?.content?.[0]?.text
  // The webhook wrapper can XML-escape its body. Encode the locally
  // pinned rule exactly once. Never unescape an incoming message.
  const body=typeof scope.action==='string'&&scope.action.replaceAll('&','&amp;')
    .replaceAll('<','&lt;').replaceAll('>','&gt;')
  const bound=typeof txt==='string'&&body&&(txt.includes('<body>')?
    [body,scope.action].some(x=>txt.includes('<body>'+x+'\n\nIMPORTANT: This is a persistent webhook automation.')||
      txt.includes('<body>'+x+'</body>')):txt.includes(scope.action))
  if(head?.type!=='userMessage'||!txt?.startsWith('<codex_automation_message>')||
    !txt.includes('<automation_id>'+job+'</automation_id>')||!txt.includes('Webhook family: mcp_server/event')||
    !txt.includes('Run '+run+',')||!bound)reject()
  const calls=items.filter(x=>x.type==='mcpToolCall')
  // The provider can compact context between the final read and the answer.
  // Only an empty metadata record may be ignored. No content or tool fields.
  const metadata=x=>x.type==='contextCompaction'&&typeof x.id==='string'&&x.id.length>0&&
    Object.keys(x).every(k=>k==='type'||k==='id')
  if(items.some(x=>!calls.includes(x)&&!metadata(x)&&x.type!=='reasoning'&&!(x.type==='agentMessage'&&x.text==='')))reject()
  const {completed,retry}=receiptCalls(calls,turn,scope)
  const prefix='agent_relay_in_chatgpt.'
  const args=k=>completed.find(c=>c.tool===prefix+k)?.arguments
  const bind=args('use_relay_identity'),get=args('get_event'),read=args('read_relay_conversation'),list=args('list_relay_agents')
  if(!receiver||!peer||receiver===peer||calls[0].tool!==prefix+'use_relay_identity'||bind?.name!==receiver||
     !get?.eventId||typeof get.eventId!=='string'||read?.agent!==peer||read.limit!==historyLimit||
     (read.as!==undefined&&read.as!==receiver)||read.before||
     (read.conversation_id!==undefined&&read.conversation_id!==scope.conversationId)||
     list?.status!=='all'||list.include_stale!==true)reject()
  const expected=36*2**(round-1)-2
  if(tail?.type!=='agentMessage'||tail.phase!=='final_answer'||tail.text?.trim()!=='SFW ACCEPT '+run+' '+round+' '+expected)reject()
  return {eventId:get.eventId,round,value:expected,startedAt:turn.startedAt,completedAt:turn.completedAt,
    ...(retry?{retry}:{}),
    calls:calls.map(c=>({tool:c.tool.slice(prefix.length),ms:c.durationMs??null}))}
}

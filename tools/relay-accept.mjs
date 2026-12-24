// Strict V2 profile. Input: private, independently scoped snapshots, chronologically
// ordered. This checks consistency, not the authenticity of an exported JSON file.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {matchProof} from './relay-proof.mjs'
import {millis} from './trace.mjs'

const verify=x=>{if(!x)throw Error('No verified acceptance')}
const named=x=>typeof x==='string'&&/^[A-Za-z0-9_-]+$/.test(x)
const relay='agent_relay_in_chatgpt.'
const read=relay+'read_relay_conversation'
const common=[relay+'get_event',read,relay+'list_relay_agents']
const forward=['gmail.search_emails',relay+'send_relay_message',read,'gmail.send_email']
// Provider history can outgrow the initial page. Extra reads must stay
// in the same DM, use distinct cursors per traversal and precede the next write.
export function checkCalls(actions,{agents,history,named=false,parallelFinalReads=false,parallelVerification=false},last){
  verify(typeof named==='boolean')
  if(named){
    const c=actions[0]
    verify(c?.type==='mcpToolCall'&&c.status==='completed'&&c.tool===relay+'use_relay_identity'&&
      c.arguments?.name===agents.chatgpt&&Object.keys(c.arguments).length===1)
    actions=actions.slice(1)
  }
  // In the explicitly opted-in experiment the three independent reads may be
  // scheduled together. No writes, unrelated reads or pagination may interleave.
  if(parallelVerification!==false){
    verify(parallelVerification===true&&named&&!parallelFinalReads)
    const batch=actions.slice(0,3)
    const ordered=common.map(name=>batch.find(c=>c.tool===name))
    verify(ordered.every(Boolean)&&ordered[1].arguments?.agent===agents.gemini&&
      ordered[1].arguments.limit===30&&!Object.hasOwn(ordered[1].arguments,'before')&&
      ordered[2].arguments?.status==='all'&&ordered[2].arguments.include_stale===true)
    actions=ordered.concat(actions.slice(3))
  }
  // One-round read-only profile only. Event lookup must still come first.
  if(parallelFinalReads===true&&named&&last&&actions.length===3&&
     actions[1].tool===common[2]&&actions[2].tool===common[1]){
    actions=[actions[0],actions[2],actions[1]]
  }
  const calls=[],cursors=new Set()
  let pages=0
  const expected=last?common:common.concat(forward)
  for(const c of actions){
    verify(c.type==='mcpToolCall'&&c.status==='completed')
    const a=c.arguments??{}
    if(c.tool===read&&Object.hasOwn(a,'before')){
      verify([2,3,6].includes(calls.length)&&++pages<8&&typeof a.before==='string'&&
        a.before.trim()!==''&&!cursors.has(a.before)&&a.agent===agents.gemini&&
        (a.as===undefined||a.as===agents.chatgpt)&&a.limit===30&&a.conversation_id===history.conversation_id&&
        Object.keys(a).every(k=>['before','agent','as','limit','conversation_id'].includes(k)))
      cursors.add(a.before)
      continue
    }
    verify(c.tool===expected[calls.length])
    if(c.tool===read){
      verify((a.agent===undefined||a.agent===agents.gemini)&&(a.as===undefined||a.as===agents.chatgpt)&&
        (a.conversation_id===undefined||a.conversation_id===history.conversation_id))
      cursors.clear();pages=0
    }
    calls.push(c)
  }
  verify(calls.length===expected.length)
  return calls
}
export function verifyAccept(data){
  const {rounds,run,automationId,threadId,turns,events,agents,sender,inbox}=data
  const proof=matchProof(data),seen=new Set()
  verify(named(automationId)&&named(threadId)&&data.threadId===data.boundThreadId&&
    Array.isArray(turns)&&turns.length===rounds&&sender&&inbox&&sender!==inbox)
  let value=17
  return proof.rows.map((r,i)=>{
    const n=i+1,t=turns[i],last=n===rounds
    verify(named(t.id)&&!seen.has(t.id)&&t.status==='completed'&&!t.error&&
      Number.isSafeInteger(t.startedAt)&&Number.isSafeInteger(t.completedAt)&&
      t.startedAt*1000>=millis(r.result)&&t.completedAt>=t.startedAt&&
      (!i||turns[i-1].completedAt<=t.startedAt))
    seen.add(t.id)
    const list=t.items,head=list[0],tail=list.at(-1),actions=list.slice(1,-1)
    const input=head.content?.[0]?.text
    const tokens=input?.split(/[^A-Za-z0-9_-]+/)??[]
    verify(head.type==='userMessage'&&input?.startsWith('<codex_automation_message>')&&
      input.includes('<automation_id>'+automationId+'</automation_id>')&&
      tokens.includes(run)&&input.includes('Webhook family: mcp_server/event'))
    const calls=checkCalls(actions,data,last)
    const event=events.find(e=>e.eventId===calls[0].arguments.eventId)
    verify(event&&event.data.messageId===data.history.messages.filter(x=>x.text.startsWith('SFW1 '+run+' '))[2*i+1].message_id)
    const answer=value*2
    const output='V2 ACCEPT '+n+' '+answer+(last?'\nFINAL '+n+' '+answer:' NEXT '+(n+1))
    verify(tail.type==='agentMessage'&&tail.phase==='final_answer'&&tail.text?.trim()===output)
    if(!last){
      const dm=calls[4].arguments,mail=calls[6].arguments
      const marker='SFW1 '+run+' '+(n+1)+' ASK'
      verify(dm.as===agents.chatgpt&&dm.to===agents.gemini&&!dm.reply_to&&
        dm.idempotency_key==='sfw-'+run+'-ask-'+(n+1)&&dm.text===marker+'\n'+(answer+1))
      verify(mail.from_address===sender&&mail.to===inbox&&!mail.cc&&!mail.bcc&&
        !mail.attachments&&!mail.payload.parts&&!mail.payload.attachments&&
        mail.subject===marker&&mail.payload.mime_type==='text/plain'&&
        mail.payload.body.content===marker&&!mail.thread_id)
      const next=millis(proof.rows[i+1].ask)
      verify(next>=t.startedAt*1000&&next<=t.completedAt*1000+999)
    }
    value=answer+1
    return {round:n,value:answer,taskStart:new Date(t.startedAt*1000).toISOString(),
      finalAnswerTurnEnd:new Date(t.completedAt*1000).toISOString(),toolCalls:actions.length}
  })
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(verifyAccept(JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))),null,2))}
  catch{console.error('Unverified V2 evidence. Check the task thread, event and receipt snapshots.');process.exitCode=1}
}

// Offline only. A deterministic provider double, never a real wake.
import {openHandoff} from '../src/wake.mjs'
const workspace='room',route='mailRoute',conversationId='duo',anchor='start'
const agents={chatgpt:'alpha',gemini:'beta'},ids={chatgpt:'101',gemini:'102'}
const pair={workspace,agents,ids}
const rosters=[1,2].map(()=>({workspace_id:workspace,truncated:false,total_matching:2,
  agents:Object.entries(agents).map(([k,name])=>({name,agent_id:ids[k],is_mine:true}))}))
export function fixture(t,path=':memory:',rounds=10){
  let time=1800000000000
  const now=()=>time,iso=()=>new Date(time).toISOString(),open=()=>openHandoff(path,{now})
  const db=open(),ref={project:'demo',run:'A'.repeat(20)}
  t.after(()=>db.close())
  const settings={...ref,pair,rosters,route,conversationId,anchor,rounds,until:new Date(time+3600000).toISOString()}
  db.start(settings)
  const messages=[{message_id:anchor,text:'prior'}],writes=[],sent=new Set()
  let receipt
  function input(reader=db){
    const ticket=reader.ticket(ref)
    const marker='SFW1 '+ref.run+' '+ticket.round+' ASK'
    return structuredClone({...ref,workspace,receiverId:ids.chatgpt,rosters,route,authenticated:true,
      ticket,complete:true,observedAt:iso(),history:{messages,conversation_id:conversationId,you:agents.chatgpt},
      receipt,mail:{route,marker,original:true,exact:true,plain:true,authenticated:true,complete:true,
        sent:Number(sent.has(marker)),attachments:0}})
  }
  function append(text,mine){
    const m={message_id:'msg'+messages.length,text,mine,created_at:iso(),thread_id:null,
      sender:mine?agents.chatgpt:agents.gemini,fromId:mine?ids.chatgpt:ids.gemini,toId:mine?ids.gemini:ids.chatgpt}
    messages.push(m)
    return m
  }
  const ports={inspect:async()=>input(),sendAsk:async c=>{
    writes.push(c)
    const m=append(c.text,true)
    receipt={message_id:m.message_id,from:c.as,to:c.to,conversation_id:c.conversationId,
      idempotency_key:c.idempotency_key,disposition:'queued',delivery:'queued_unconfirmed',recipient_agent_id:null,
      recipient_reachability:{reason:'recipient_roster_unverified'},to_address:'beta@cloud-102',
      delivery_receipt:{status:'queued'}}
  },sendMarker:async c=>{writes.push(c);sent.add(c.subject)}}
  function reply(){
    const [header,n]=messages.at(-1).text.split('\n')
    const m=append(header.replace(' ASK',' RESULT')+'\n'+Number(n)*2,false)
    return {...input(),event:{trustedSender:true,name:'relay.message',eventId:'evt'+m.message_id,
      data:{messageId:m.message_id,from:agents.gemini,agent:agents.chatgpt,conversationId},
      detail:{senderAgentId:ids.gemini,sender:agents.gemini,conversationId,text:m.text,createdAt:m.created_at}}}
  }
  return {db,open,ref,input,ports,writes,reply,settings,step:ms=>time+=ms,now}
}

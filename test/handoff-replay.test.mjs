import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {openHandoff} from '../src/wake.mjs'

// Replay the actual redacted chain. Installation, mail, clock and provider
// authentication are synthetic. No live status or speed is inferred.
test('offline compatibility: reproduce all ASK bodies and consume all ten archived events',async t=>{
  const d=JSON.parse(readFileSync(new URL('../evidence/relay-lanes.json',import.meta.url)))
  const {agents,receiverId:a,peerId:b,until,run,rounds}=d
  const ref={project:'replay',run},workspace='room',route='alias',anchor='before'
  const pair={workspace,agents,ids:{chatgpt:a,gemini:b}}
  const rosters=[0,1].map(()=>({workspace_id:workspace,truncated:false,total_matching:2,
    agents:Object.entries(agents).map(([k,name])=>({name,agent_id:pair.ids[k],is_mine:true}))}))
  const messages=[{message_id:anchor,text:'previous'}]
  let at=Date.parse(d.history.messages[0].created_at)
  const db=openHandoff(':memory:',{now:()=>at})
  t.after(()=>db.close())
  db.start({...ref,pair,rosters,conversationId:d.history.conversation_id,route,anchor,rounds,until})
  for(let i=0;i<10;i++){
    const [ask,result]=d.history.messages.slice(2*i,2*i+2)
    let receipt,marker=ask.text.split('\n')[0],sent=0
    const read=()=>({...ref,workspace,receiverId:a,rosters,route,authenticated:true,complete:true,
      observedAt:new Date(at).toISOString(),history:{...d.history,messages},ticket:db.ticket(ref),receipt,
      mail:{route,marker,sent,authenticated:true,complete:true,original:true,plain:true,exact:true,attachments:0}})
    const ports={inspect:read,sendAsk:c=>{
      assert.equal(c.text,ask.text)
      receipt={...d.receipts[i],idempotency_key:c.idempotency_key}
      messages.push({...ask,fromId:a,toId:b})
    },sendMarker:c=>{assert.equal(c.subject,marker);sent++}}
    at=Date.parse(ask.created_at)
    assert.equal((await db.dispatch(ref,ports)).decision,'READBACK_REQUIRED')
    assert.equal(db.verify(ref,read()).decision,'ASK_STORED')
    at=Date.parse(d.rows[i].mailSent)
    assert.equal((await db.dispatch(ref,ports)).decision,'READBACK_REQUIRED')
    assert.equal(db.verify(ref,read()).decision,'MARKER_OBSERVED')
    at=Date.parse(result.created_at)
    messages.push({...result,fromId:b,toId:a})
    assert.equal(db.event(ref,{...read(),event:d.events[i]}).decision,'LOCAL_RECEIPT')
  }
  assert.equal(db.status(ref).mode,'COMPLETE')
  assert.equal(db.receipts(ref).at(-1).value,18430)
})

// Synthetic state transitions only, no mail, cloud tools or clocks from providers.
import test from 'node:test'
import assert from 'node:assert/strict'
import {RelayLedger} from '../tools/relay-ledger.mjs'
test('simulation: 100 isolated projects x 10 interleaved rounds with missing and repeated signals',async t=>{
  let now=1800000000000
  const c=new RelayLedger(':memory:',()=>now)
  t.after(()=>c.close())
  const refs=Array.from({length:100},(_,i)=>{
    const project='P'+i,run='ISOLATED'+i
    c.begin({project,run,a:'a',b:'b',workspace:project,rounds:10,until:new Date(now+7200000).toISOString()})
    return {project,run,messages:[],v:17}
  })
  let ack=0,recovered=0,duplicate=0
  for(let n=1;n<=10;n++){
    for(const ref of refs){
      const {run,messages,project}=ref
      const append=(ask,value)=>messages.push({sender:ask?'Example-ChatGPT':'Example-Gemini',
        text:'SFW1 '+run+' '+n+(ask?' ASK':' RESULT')+'\n'+value,created_at:new Date(now).toISOString(),
        message_id:'id'+messages.length,fromId:ask?'a':'b',toId:ask?'b':'a'})
      const signal=()=>({messages,workspace:project,trusted:true,complete:true,source:'EVENT',
        actorId:messages.length%2?'b':'a',eventMessageId:messages.at(-1).message_id})
      append(true,ref.v)
      const grant=c.observe(ref,signal())
      assert.equal(grant.decision,'WORK')
      assert.equal(grant.value,ref.v)
      assert.equal(c.observe(ref,signal()).decision,'ALREADY_RESERVED')
      c.confirm(ref,{...grant,action:'START'})
      c.confirm(ref,{...grant,action:'FINISH'})
      append(false,ref.v*2)
      if(n%2===0)continue
      const a=c.observe(ref,signal())
      assert.equal(a.decision,'ACCEPT')
      assert.equal(c.observe(ref,signal()).decision,'ALREADY_RESERVED')
      c.confirm(ref,{...a,action:'ACCEPT'})
      ack++;duplicate++;ref.v=ref.v*2+1
    }
    now+=120000
    if(n%2===0)for(const ref of refs){
      const e={workspace:ref.project,actorId:'a',messages:ref.messages,trusted:true,complete:true}
      const a=await c.reconcile(ref,async()=>e)
      assert.equal(a.decision,'ACCEPT')
      assert.equal(a.value,ref.v*2)
      assert.equal(c.observe(ref,{...e,source:'EVENT',eventMessageId:e.messages.at(-1).message_id}).decision,'ALREADY_RESERVED')
      c.confirm(ref,{...a,action:'ACCEPT'})
      recovered++;duplicate++;ref.v=ref.v*2+1
    }
  }
  assert.deepEqual([ack,recovered,duplicate],[500,500,1000])
  for(const ref of refs){
    assert.equal(ref.v-1,18430)
    assert.equal(c.list(ref.project)[0].mode,'COMPLETE')
  }
})

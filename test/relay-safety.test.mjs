import test from 'node:test'
import assert from 'node:assert/strict'
import {recoverAsk} from '../tools/recover-ask.mjs'
import {timeline} from '../tools/trace.mjs'
import {RelayLedger} from '../tools/relay-ledger.mjs'
const run='LABTASK7',at=s=>new Date(1800000000000+s*1000).toISOString()
const dm=(n,v,b=false)=>({sender:'Example-'+(b?'Gemini':'ChatGPT'),message_id:n+'-'+b,
  fromId:b?'B':'A',toId:b?'A':'B',created_at:at(n*10+Number(b)),
  text:'SFW1 '+run+' '+n+(b?' RESULT':' ASK')+'\n'+v})
test('partial history cannot create a later ASK, or switch its input',async()=>{
  const history=[],config={round:2,number:35,run,read:async()=>history,send:async()=>{history.push(dm(2,35))}}
  await assert.rejects(recoverAsk(config),/Conflict/)
  history.push(dm(1,17),dm(1,34,true))
  await assert.rejects(recoverAsk({...config,number:36}),/Conflict/)
  assert.equal(history.length,2)
  assert.equal((await recoverAsk(config)).state,'RECOVERED')
  assert.equal((await recoverAsk(config)).state,'PREEXISTING')
})
test('racing result suppresses redundant wake even if the send reply is lost',async()=>{
  const history=[],config={round:1,number:17,run,read:async()=>history,send:async()=>{
    history.push(dm(1,17),dm(1,34,true));throw Error('lost')
  }}
  assert.deepEqual(await recoverAsk(config),{state:'ALREADY_RETURNED'})
  history.push(dm(1,34,true))
  await assert.rejects(recoverAsk(config),/Conflict/)
})
test('late work start expires the short claim window without a duplicate execution',()=>{
  let ms=Date.parse(at(0))
  const c=new RelayLedger(':memory:',()=>ms)
  try{
    const ref=c.begin({project:'LAB',run,until:at(3600),workspace:'WS',a:'A',b:'B'})
    ms+=10000
    const e={workspace:'WS',complete:true,trusted:true,actorId:'B',source:'EVENT',messages:[dm(1,17)],eventMessageId:'1-false'}
    const work=c.observe(ref,e)
    ms+=120000
    assert.equal(c.inspect(ref).decision,'READ_ONLY')
    assert.equal(c.observe(ref,{...e,source:'RECOVERY'}).decision,'ALREADY_RESERVED')
    c.confirm(ref,{...work,action:'START'})
    ms+=125000
    assert.equal(c.inspect(ref).decision,'WAIT')
    c.control(ref,'STOP')
    assert.equal(c.confirm(ref,{...work,action:'FINISH'}).decision,'HOLD')
  }finally{c.close()}
})
test('time outside execution requires both model timestamps and plausible ordering',()=>{
  const o=x=>({utc:at(x),source:'provider-receipt'})
  const observed={created:o(0),started:o(40),completed:o(1240),accepted:o(1291)}
  const calc=()=>timeline({route:'relay-event',round:1,observed}).seconds
  assert.equal(calc().outsideTargetExecution,91)
  delete observed.started
  assert.equal(calc().outsideTargetExecution,null)
  observed.resultSubmitted=o(1220)
  assert.throws(calc,/ordering/)
})

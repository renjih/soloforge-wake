import {test} from 'node:test'
import assert from 'node:assert/strict'
import {manage} from '../tools/subscription.mjs'
const options={CHATGPT_ID:'a',GEMINI_ID:'b',RELAY_HOST:'cast.agentrelay.com',RELAY_TOKEN:'rk_example',
  CALLBACK:'https://example.invalid/relay',SUBSCRIPTION_ID:'sub-1'}
const h={...await manage('preview',options),id:options.SUBSCRIPTION_ID,is_active:true}
const fake=(list,rows)=>async(url,req)=>{
  assert.equal(req.method,'GET')
  assert.equal(req.redirect,'error')
  if(url.endsWith('/subscriptions'))return Response.json({data:{subscriptions:list}})
  assert(url.endsWith('/sub-1/deliveries?limit=100'))
  return Response.json({data:{deliveries:rows}})
}
test('webhook health never reports model execution, discloses no payload or credentials',async()=>{
  const rows=['pending','failed','dead_letter','succeeded'].map(status=>({status,body:'private'}))
  const r=await manage('health',options,fake([h],rows))
  assert.deepEqual(r,{active:true,counts:{pending:1,succeeded:1,failed:1,dead_letter:1},window:'latest page only',agentExecution:null})
  await assert.rejects(manage('health',options,fake([h],[{status:'unknown'}])),/Unknown/)
  assert.equal((await manage('health',options,fake([h],[]))).agentExecution,null)
})
test('overlapping or changed subscriptions cannot be removed or attributed to this project',async()=>{
  for(const list of [[h,h],[{...h,events:['*']}],[{...h,filter:{recipients:['a','other']}}],
    [{...h,filter:{recipients:['a','b'],channel:'other'}}],[{...h,signature_scheme:'other'}]])
    for(const op of ['health','uninstall'])await assert.rejects(manage(op,options,fake(list,[])),/No action/)
})

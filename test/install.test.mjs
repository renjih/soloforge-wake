import {test} from 'node:test'
import assert from 'node:assert/strict'
import {manage} from '../tools/subscription.mjs'
import {env} from './sim.mjs'
const options={...env,RELAY_HOST:'cast.agentrelay.com',RELAY_TOKEN:'rk_example',CALLBACK:'https://example.invalid/relay'}
test('installer preview is offline; installs once; removes only the specified subscription',async()=>{
  let list=[]
  const mock=async(url,req)=>{
    assert(url.startsWith('https://cast.agentrelay.com/v1/subscriptions'))
    if(req.method==='GET')return Response.json({data:list})
    if(req.method==='DELETE'){list=[];return new Response(null,{status:204})}
    const body=JSON.parse(req.body)
    assert.deepEqual(body.events,['dm.received'])
    assert.deepEqual(body.filter.recipients,['a1','b2'])
    list=[{...body,id:'sub1'}]
    return Response.json({data:list[0]},{status:201})
  }
  const preview=await manage('preview',options,()=>assert.fail())
  assert(!preview.secret)
  assert.deepEqual(await manage('install',options,mock),{created:'sub1'})
  assert(!JSON.stringify(await manage('inspect',options,mock)).includes(env.RELAY_SECRET))
  await assert.rejects(manage('install',options,mock),/already/)
  await assert.rejects(manage('uninstall',{...options,SUBSCRIPTION_ID:'other'},mock),/No matching/)
  await manage('uninstall',{...options,SUBSCRIPTION_ID:'sub1'},mock)
  assert.equal(list.length,0)
})
test('no credentials sent to an unknown host',async()=>{
  await assert.rejects(manage('install',{...options,RELAY_HOST:'example.invalid'},()=>assert.fail()),/HOST/)
})

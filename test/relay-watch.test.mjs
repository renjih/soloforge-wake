import test from 'node:test'
import assert from 'node:assert/strict'
import {diagnose,checkBinding} from '../tools/relay-watch.mjs'

test('distinct verified receiver identities may use the same sender, unknown ownership fails closed',()=>{
  const f=fixture()
  Object.assign(f.jobBefore,{prompt:'relay.message beta'})
  f.complete=true
  f.jobs=[{...f.jobBefore},{...f.jobBefore,id:'other',thread_id:'second'}]
  assert.equal(checkBinding(f).decision,'HOLD')
  f.jobs[1].prompt='relay.message from a different sender'
  assert.equal(checkBinding(f).decision,'HOLD')
  const own={task:'other',thread:'second',agent:'different',authenticated:true}
  f.verifiedOwners=[own]
  assert.equal(checkBinding(f).decision,'VERIFY_BINDING')
  f.verifiedOwners=[{...own,agent:'alpha'}]
  f.jobs[1].prompt='another condition'
  assert.equal(checkBinding(f).decision,'HOLD')
  f.verifiedOwners=[{...own,thread:'stale'}]
  assert.throws(()=>checkBinding(f))
  f.verifiedOwners=[{...own,authenticated:false}]
  assert.throws(()=>checkBinding(f))
})
test('only superseded records in the same scope with no outstanding deliveries can be historical',()=>{
  for(const patch of [null,{active:true},{id:'private'},{pending_deliveries:1},
    {status:'paused'},{arguments:{from:'other'}},{event:'different'}]){
    const f=fixture(),a=f.current.subscriptions
    a.unshift({...a[0],id:'old',active:false,status:'superseded',...patch})
    if(patch)assert.throws(()=>diagnose(f))
    else assert.equal(diagnose(f).pending,0)
  }
})
test('a replacement needs a fresh baseline even if its peer and task did not change',()=>{
  const f=fixture(),a=f.current.subscriptions
  a.push({...a[0],id:'new',status:'active'})
  Object.assign(a[0],{active:false,status:'superseded'})
  assert.throws(()=>diagnose(f),/Route changed/)
  f.baseline=structuredClone(f.current)
  assert.equal(diagnose(f).acceptedAt,null)
})
test('a competing enabled task mentioning the same peer blocks new seeds despite one current filter',()=>{
  const f=fixture()
  f.jobBefore.prompt='relay.message from beta'
  f.jobs=[{...f.jobBefore}]
  f.complete=true
  assert.equal(checkBinding(f).decision,'VERIFY_BINDING')
  f.jobs.push({...f.jobBefore,id:'second',prompt:'other relay.message from beta'})
  f.current.subscriptions[0].id='new'
  const warning=checkBinding(f)
  assert.deepEqual(warning.flags,['SUBSCRIPTION_CHANGED','POSSIBLE_SHARED_PEER'])
  assert.equal(warning.decision,'HOLD')
  assert(!warning.providerBindingVerified&&!warning.automaticRetry)
  assert(!JSON.stringify(warning).includes('beta'))
  f.complete=false
  assert.throws(()=>checkBinding(f))
})
function fixture(){
  const agents={chatgpt:'alpha',gemini:'beta'}
  const baseline={connector:{subscribed:false,filtered_subscriptions:1,active_subscriptions:0},
    settings:{allowed_senders:['beta'],delivery_paused:false},subscriptions:[{id:'private',
      active:true,event:'relay.message',agent:'alpha',arguments:{from:'beta'},
      pending_deliveries:0,last_delivery_at:null}]}
  const jobBefore={id:'private-job',thread_id:'private-thread',is_enabled:true,timing_mode:'condition_watch',last_run_time:null}
  return {agents,baseline,current:structuredClone(baseline),jobBefore,jobAfter:{...jobBefore},
    resultAt:'2024-06-13T10:38:49Z'}
}
test('a filtered subscription and later task run are separate from acceptance',()=>{
  const f=fixture()
  f.current.subscriptions[0].last_delivery_at='2024-06-13T10:45:17.834Z'
  f.jobAfter.last_run_time='2024-06-13T10:45:36.615424+00:00'
  const r=diagnose(f)
  assert.deepEqual([r.resultToSubscriptionUpdateSeconds,r.resultToTaskRunSeconds,r.subscriptionToTaskSeconds],
    [388.834,407.615,18.781])
  assert.equal(r.acceptedAt,null)
  assert.equal(r.eventAttribution,null)
  assert(!JSON.stringify(r).includes('private'))
})
test('stale counters and pending deliveries do not establish an event or a run',()=>{
  const f=fixture(),b=f.current.subscriptions[0]
  b.pending_deliveries=1
  b.last_delivery_at='2024-06-13T10:19:00Z'
  f.jobAfter.last_run_time=f.jobBefore.last_run_time='2024-06-13T10:40:00Z'
  const r=diagnose(f)
  assert.deepEqual([r.pending,r.resultToSubscriptionUpdateSeconds,r.resultToTaskRunSeconds],[1,null,null])
})
test('isolation fails closed if jobs, peer or filters change',()=>{
  for(const mutate of [f=>f.current.subscriptions[0].arguments.from='other',
    f=>f.jobAfter.id='changed',f=>f.current.connector.active_subscriptions++,
    f=>f.current.subscriptions[0].id='changed',f=>f.current.settings.delivery_paused=true]){
    const f=fixture()
    mutate(f)
    assert.throws(()=>diagnose(f))
  }
})

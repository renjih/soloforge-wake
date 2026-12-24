import test from 'node:test'
import assert from 'node:assert/strict'
import {recordResult} from '../tools/receive-result.mjs'
import {ResultInbox} from '../tools/relay-intake.mjs'
import {rehearsal,loadIncident} from '../tools/incident.mjs'
const example=()=>{
  const d=rehearsal(loadIncident())
  const {workspace,agents,a,b}=d.registry[0]
  d.pair={workspace,agents,ids:{chatgpt:a,gemini:b}}
  d.rosters=[0,1].map(()=>({workspace_id:workspace,total_matching:2,truncated:false,
    agents:[{name:'a',agent_id:a,is_mine:true},{name:'b',agent_id:b,is_mine:true}]}))
  Object.assign(d.provider,{paused:false,observedAt:d.now})
  return d
}
test('paired adapter verifies both rosters, live clock, freshness and delivery controls',()=>{
  const db=new ResultInbox(':memory:')
  try{
    for(const edit of [d=>d.provider.paused=true,d=>d.provider.observedAt='2024-06-13T12:41:03Z',
      d=>d.provider.observedAt='2024-06-13T12:44:00Z',d=>d.rosters[1].agents[0].is_mine=false,
      d=>d.registry[0].b='102',d=>d.rosters[1].truncated=true,d=>d.rosters.pop()]){
      const d=example();edit(d)
      assert.throws(()=>recordResult(d,db,d.now))
    }
    const d=example()
    d.provider.observedAt=d.registry[0].until
    assert.equal(recordResult(d,db,d.registry[0].until).decision,'HOLD')
  }finally{db.close()}
})
test('adapter returns no message text or project keys and preserves a prior receipt',()=>{
  const db=new ResultInbox(':memory:'),d=example()
  try{
    const res=recordResult(d,db,d.now)
    assert.deepEqual(res,{decision:'RECORDED',firstSource:'RECOVERY',send:false,cloudAck:false})
    assert.equal(recordResult(d,db,d.now).decision,'DUPLICATE')
  }finally{db.close()}
})

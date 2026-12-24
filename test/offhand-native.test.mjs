import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkOffhand} from '../tools/check-offhand.mjs'

const run='LABTEST1'
function fixture(){
  let x=17
  return Array.from({length:10},(_,i)=>{
    const input=x,result=x*2
    x=result+1
    return ['ASK','RESULT'].map((kind,j)=>({
      title:'SFW1 '+run+' '+(i+1)+' '+kind,uuid:'private-'+i+'-'+j,
      details:String(j?result:input),status:'done',isDone:true,
      assignedBy:j?'google':'chatgpt',assignedTo:j?'chatgpt':'google',
      agentNote:(j?'ACCEPT ':'')+result
    }))
  }).flat()
}
test('Offhand native unordered snapshot validates 10 pairs without disclosing IDs',()=>{
  const r=checkOffhand(fixture().reverse(),{run})
  assert.equal(r.rows.at(-1).result,18430)
  assert(r.tasksComplete)
  assert(!JSON.stringify(r).includes('private'))
})
test('an event alone or an unfinished return never counts as acceptance',()=>{
  const a=fixture().slice(0,2)
  a[1].status='open';a[1].isDone=false
  assert.equal(checkOffhand(a,{run}).waiting.status,'open')
  assert.equal(checkOffhand(a.slice(0,1),{run}).rows.length,0)
})
test('reject duplicates, gaps, wrong actors, wrong arithmetic and late rounds',()=>{
  for(const change of [{assignedBy:'other'},{agentNote:'35'},{details:'017'},{uuid:'PRIVATE-0-1'},{status:'blocked'}]){
    const a=fixture()
    Object.assign(a[0],change)
    assert.throws(()=>checkOffhand(a,{run}))
  }
  assert.throws(()=>checkOffhand(fixture().slice(1),{run}))
  assert.throws(()=>checkOffhand(fixture(),{run,rounds:9}))
  assert.throws(()=>checkOffhand([...fixture(),{...fixture()[0],uuid:'new'}],{run}))
})

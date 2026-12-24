import {test} from 'node:test'
import assert from 'node:assert/strict'
import {check} from '../tools/check-relay.mjs'
const run='LABTEST1'
test('malformed extra records for this run cannot hide behind whitespace',()=>{
  for(const text of [' SFW1 LABTEST1 1 ASK\n17','SFW1 LABTEST1','SFW1 LABTEST1\t2 ASK\n35',null])
    assert.throws(()=>check([...entries,{text}],run,2))
})
const entries=[17,34,35,70].map((v,i)=>({message_id:'private'+i,created_at:new Date(i*1000).toISOString(),sender:i%2?'Example-Gemini':'Example-ChatGPT',text:'SFW1 '+run+' '+(i<2?1:2)+' '+(i%2?'RESULT':'ASK')+'\n'+v}))
test('transcript verifier distinguishes partial pairs and strips identifiers',()=>{
 assert.equal(check(entries,run).transcriptComplete,false)
 assert.equal(check(entries.slice(0,3),run).pairs,1)
 const r=check(entries,run,2)
 assert(r.transcriptComplete)
 assert(!JSON.stringify(r).includes('private'))
})
test('wrong value, duplicate payload with new ID and reversed roles fail closed',()=>{
 for(const alter of [{sender:'other'},{text:entries[1].text.replace('34','35')},{message_id:'private0'},{created_at:'invalid'}])
  assert.throws(()=>check([entries[0],{...entries[1],...alter}],run))
 assert.throws(()=>check([...entries,{...entries[3],message_id:'extra'}],run))
})

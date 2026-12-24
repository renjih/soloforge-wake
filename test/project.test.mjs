import test from 'node:test'
import assert from 'node:assert/strict'
import {checkProject} from '../tools/check-project.mjs'
const ts=n=>new Date(1800000000000+n*1000).toISOString()
const tok=n=>String(n).padStart(20,'A')
const msg=(i,t,what='1 ASK\n17')=>({text:'SFW2 LAB4 '+tok(i)+' '+what,
  created_at:ts(t),sender:what.includes('RESULT')?'b':'a',mine:!what.includes('RESULT'),message_id:'private'+t})
const setup=()=>({project:'LAB4',agents:{chatgpt:'a',gemini:'b'},now:ts(180),until:ts(240),
  complete:true,messages:[msg(1,0),msg(1,25,'1 RESULT\n34'),msg(2,60)],
  accepted:[{run:tok(1),messageId:'private25',eventId:'evt1',verified:true,at:ts(50)}],
  inbox:[{run:tok(1),at:ts(3),exact:true},{run:tok(2),at:ts(64),exact:true}]})
test('distinct run IDs share a project, a late wake is visible and never a retry',()=>{
  const result=checkProject(setup())
  assert.equal(result.rows[0].state,'ACCEPTED')
  assert.equal(result.rows[1].state,'WAIT_WAKE')
  assert.equal(result.rows[1].waitSeconds,116)
  assert(result.rows[1].overTarget&&!result.canStart&&!result.automaticRetry)
  assert(!/private|AAAA/.test(JSON.stringify(result)))
})
test('mail retention cannot change a completed run, expired work cannot restart',()=>{
  const result=checkProject({...setup(),now:ts(300),inbox:[]})
  assert.deepEqual(result.rows.map(x=>x.state),['ACCEPTED','EXPIRED'])
  assert(!result.canStart)
})
test('authenticated stop is terminal, pause protects against late results',()=>{
  const p=setup()
  p.messages.push(msg(2,80,'CONTROL PAUSE'))
  assert.equal(checkProject(p).rows[1].state,'PAUSED')
  assert.throws(()=>checkProject({...p,messages:p.messages.concat(msg(2,81,'1 RESULT\n34'))}))
  p.messages.push(msg(2,90,'CONTROL RESUME'),msg(2,92,'CONTROL STOP'))
  assert(checkProject(p).canStart)
  p.messages.push(msg(2,93,'CONTROL RESUME'))
  assert.throws(()=>checkProject(p))
})
test('overlaps, missing acceptance, forged delivery, duplicate inbox copy or extra task fail closed',()=>{
  for(const mutate of [p=>p.messages.push(msg(3,90)),p=>p.accepted.pop(),p=>p.inbox[1].exact=false,
    p=>p.inbox.push(p.inbox[1]),p=>p.accepted[0].messageId='different',p=>p.messages[0].mine=false,
    p=>p.messages[0].text+='\n',p=>p.messages[0].text=' '+p.messages[0].text,p=>p.complete=false]){
    const p=setup();mutate(p);assert.throws(()=>checkProject(p))
  }
  const p=setup()
  p.messages.push(msg(2,90,'CONTROL STOP'),msg(3,100),msg(3,110,'CONTROL STOP'))
  assert(!checkProject(p).canStart)
  p.messages.push(msg(4,120))
  assert.throws(()=>checkProject(p))
})

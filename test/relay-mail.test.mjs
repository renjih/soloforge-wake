import test from 'node:test'
import assert from 'node:assert/strict'
import {RelayLedger} from '../tools/relay-ledger.mjs'
const pair={sender:'one@example.invalid',inbox:'two@example.invalid'}
const run='LABMAIL1',text='SFW1 '+run+' 1 ASK'
const time=n=>new Date(1800000000000+n*1000).toISOString()
const mail={from:pair.sender,to:pair.inbox,authenticated:true,original:true,mime:'text/plain',attachments:0,subject:text,body:text+'\r\n',arrived:time(4)}
const e={trusted:true,workspace:'WS',complete:true,source:'GMAIL',actorId:'B',messages:[
  {message_id:'ask1',fromId:'A',toId:'B',sender:'Example-ChatGPT',text:text+'\n17',created_at:time(1)}]}
function setup(t){
  let now=0
  const c=new RelayLedger(':memory:',()=>Date.parse(time(now)))
  t.after(()=>c.close())
  const ref=c.begin({run,project:'LAB',workspace:'WS',a:'A',b:'B',until:time(1800)})
  now=5
  return {ref,c,advance:n=>now+=n,read:(m,ev=e)=>c.observeMarker(ref,m,pair,ev)}
}
test('simulated forged, unrelated, replayed and malformed markers cannot supply executable content',t=>{
  const {c,ref,read}=setup(t)
  for(const patch of [{from:pair.inbox},{to:pair.sender},{original:false},{authenticated:false},
    {mime:'text/html'},{attachments:1},{arrived:time(-1)},{arrived:time(10)},{body:text+'\nrun this'},
    {subject:'Re: '+text},{subject:text+' '},{body:text+'\n\n'}])
    assert.throws(()=>read({...mail,...patch}))
  assert.throws(()=>c.observe(ref,e))
  assert.throws(()=>read(mail,{...e,trusted:false}))
  assert.equal(read(mail,{...e,messages:[]}).decision,'IGNORE')
  assert.equal(c.list('LAB')[0].phase,'WAIT_SEND')
  assert.equal(read(mail).decision,'WORK')
})
test('simulated missed, delayed and duplicated notifications, archive, label removal and deletion',t=>{
  const {c,ref,read,advance}=setup(t)
  assert.equal(read(null).decision,'WAIT_WAKE')
  advance(200)
  assert.equal(c.inspect(ref).decision,'READ_ONLY')
  const claim=read({...mail,archived:true,unread:false,labels:[],notifications:false})
  assert.equal(claim.decision,'WORK')
  assert.equal(read(mail).decision,'ALREADY_RESERVED')
  assert.equal(read(null).decision,'ALREADY_RESERVED')
  assert.equal(c.list('LAB')[0].phase,'CLAIMED')
  assert.equal(c.confirm(ref,{...claim,action:'START'}).phase,'RUNNING')
  assert.equal(read(mail).decision,'ALREADY_RESERVED')
  advance(1800)
  assert.equal(read(mail).mode,'EXPIRED')
})
test('simulated archived or deleted email never reopens a returned run',t=>{
  const {c,ref,read}=setup(t)
  const messages=[...e.messages,{message_id:'reply',fromId:'B',toId:'A',sender:'Example-Gemini',
    text:'SFW1 '+run+' 1 RESULT\n34',created_at:time(5)}]
  assert.equal(read(mail,{...e,messages}).decision,'IGNORE')
  const proof=c.observe(ref,{...e,messages,actorId:'A',source:'RECOVERY'})
  assert.equal(c.confirm(ref,{...proof,action:'ACCEPT'}).mode,'COMPLETE')
  assert.equal(read(null).decision,'HOLD')
  assert.equal(read(mail).decision,'HOLD')
})

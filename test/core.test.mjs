import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {connect,openWake} from '../src/index.mjs'
import * as old from '../split/wake/index.mjs'

function port() {
  const result=new EventEmitter()
  result.wires=[]
  result.postMessage=m=>result.wires.push(m)
  return result
}
test('direct path remains independent and the previous public import works',()=>{
  assert.equal(old.connect,connect)
  assert.equal(old.default,openWake)
  const root=new URL('../src/',import.meta.url)
  for(const name of readdirSync(root,{recursive:true}).filter(x=>x.endsWith('.mjs'))){
    const source=readFileSync(new URL(name.replaceAll('\\','/'),root),'utf8')
    assert.doesNotMatch(source.replace(/\/\/[^\n]*/g,''),/connectors\/|fetch\(|node:(?:net|http|child_process)|research|review|verdict|model|github|google|claude|codex|gemini|grok/i)
  }
})
test('two-way delivery keeps text, filenames, binary data, ids and multiple replies', {timeout:4000}, async t=>{
  const body='  α\n\t世界\r\n/quit - & " \n'
  const files=[{name:'一/a.txt',text:body},{name:'bin',base64:'AP+A'}]
  const seen=[],answers=[],errors=[],done=Promise.withResolvers()
  const side={onError:e=>{errors.push(e);done.reject(e)},onMessage(m,reply){
    seen.push(m)
    reply(m.text,m.files)
    reply(m.text+'2')
  },onReply(m){
    answers.push(m)
    if(answers.length===4)done.resolve()
  }}
  const c=connect(side,side)
  t.after(c.close)
  const ids=[c.left.send(body,files),c.right.send('hello')]
  files[0].text='changed'
  await done.promise
  assert.deepEqual(errors,[])
  assert.equal(seen.length,2)
  assert.equal(c.left.status(ids[0]).delivered,true)
  assert.equal(c.right.status(ids[1]).delivered,true)
  assert.deepEqual(new Set(answers.map(x=>x.inReplyTo)),new Set(ids))
  const a=answers.find(x=>x.inReplyTo===ids[0])
  assert.equal(a.text,body)
  assert.equal(a.files[0].text,body)
  assert.equal(a.files[1].base64,'AP+A')
  assert.equal(c.left.status(ids[0]).replies.length,2)
})
test('out-of-order concurrent replies use the original ids', {timeout:4000},async t=>{
  const gate=Promise.withResolvers(),done=Promise.withResolvers(),ids=[]
  const c=connect({onMessage(m){ ids.push(m.inReplyTo);if(ids.length===2)done.resolve()}},
   {async onMessage(m,reply){ if(m.text==='a')await gate.promise;reply(m.text);gate.resolve() }})
  t.after(c.close)
  const a=c.left.send('a'),b=c.left.send('b')
  await done.promise
  assert.deepEqual(ids,[b,a])
})
test('lost receipt, duplicate delivery and restart cannot duplicate the callback',t=>{
  const dir=mkdtempSync(join(tmpdir(),'mail-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const a=port(),b=port()
  let count=0,delivered=0
  const options={path:join(dir,'peer.sqlite'),onMessage:()=>count++}
  const left=openWake(a,{onMessage(){},onDelivered(){delivered++}})
  let right=openWake(b,options)
  try{
    const id=left.send('hello')
    b.emit('message',a.wires[0])
    right.close()
    right=openWake(b,options)
    assert.deepEqual(left.pending(),[id])
    assert.ok(left.retry(id))
    assert.equal(a.wires[1],a.wires[0])
    b.emit('message',a.wires[1])
    assert.equal(count,1)
    a.emit('message',b.wires[1])
    a.emit('message',b.wires[0])
    assert.equal(delivered,1)
    assert.equal(left.retry(id),false)
    assert.equal(right.read(id).text,'hello')
    assert.deepEqual(left.pending(),[])
  }finally{left.close();right.close()}
})
test('damaged files and mismatched receipts are never accepted',()=>{
  const a=port(),b=port(),errors=[]
  const options={onMessage:()=>assert.fail('corrupt'),onError:e=>errors.push(e)}
  const s=openWake(a,options),r=openWake(b,options)
  try{
    const id=s.send('text',[{name:'data',text:'abc'}])
    const frame=JSON.parse(a.wires[0])
    frame.files[0].text='edited'
    b.emit('message',JSON.stringify(frame))
    assert.equal(b.wires.length,0)
    a.emit('message',JSON.stringify({kind:'received',protocol:'wake/1',id,digest:'wrong'}))
    assert.equal(s.status(id).delivered,false)
    assert.throws(()=>s.send('',[{name:'../a',text:'bad'}]))
    assert.throws(()=>s.reply(id,'no'))
    assert.equal(errors.length,2)
  }finally{s.close();r.close()}
})
test('receiver failure retains the same item until explicit redelivery',()=>{
  const a=port(),b=port()
  const left=openWake(a,{onMessage(){}})
  let called=0
  const right=openWake(b,{onMessage(){if(++called===1)throw Error('broken')},onError(){}})
  try{
    const id=left.send('')
    b.emit('message',a.wires[0])
    assert.deepEqual(right.unread(),[id])
    assert.ok(right.redeliver(id))
    assert.equal(right.redeliver(id),false)
    assert.equal(called,2)
    assert.deepEqual(right.unread(),[])
  }finally{left.close();right.close()}
})

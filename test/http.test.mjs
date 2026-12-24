// Real loopback sockets, synthetic providers. All listeners bind to loopback only.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {sim,dm,hmac,env} from './sim.mjs'
import worker from '../worker/worker.mjs'

async function listen(t,handler) {
  const server=createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    try {await handler(req,res,body)} catch {res.writeHead(500);res.end()}
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  return 'http://127.0.0.1:'+server.address().port
}
test('HTTP loopback: lost response after send, concurrent redelivery and late replay',async t=>{
  const s=sim('relay')
  let lose=true
  const bridge=await listen(t,(req,res,body)=>{
    const result=s.api.doPost({postData:{contents:body}})
    if(lose){lose=false;res.destroy();return}
    res.end(result)
  })
  const base=await listen(t,async(req,res,body)=>{
    const r=await worker.fetch(new Request('https://example.invalid'+req.url,{
      body,method:'POST',headers:req.headers}),env,{testTransport:(_,init)=>fetch(bridge,init)})
    res.writeHead(r.status);res.end(await r.text())
  })
  async function emit(event){
    const body=JSON.stringify(event)
    const r=await fetch(base+'/relay',{method:'POST',body,
      headers:{'x-relay-signature':'sha256='+hmac(env.RELAY_SECRET,body)}})
    await r.text()
    return r.status
  }
  assert.equal(await emit(dm(1)),503)
  assert.equal(s.sent.length,1)
  const codes=await Promise.all(Array.from({length:24},()=>emit(dm(1))))
  assert(codes.every(x=>x===200));assert.equal(s.sent.length,1)
  assert.equal(await emit(dm(1,true)),200)
  assert.equal(await emit(dm(2)),200)
  assert.equal(await emit(dm(1)),200)
  assert.equal(await emit(dm(2,true)),200)
  assert.equal(s.sent.length,2);assert.equal(s.read().state,'COMPLETE')
})

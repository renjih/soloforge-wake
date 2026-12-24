// Real loopback transport, synthetic provider. No external Relay or account calls.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {pathToFileURL} from 'node:url'
import {performance} from 'node:perf_hooks'
import assert from 'node:assert/strict'
import {verifiedReads} from '../tools/relay-read.mjs'
import {check} from '../tools/check-relay.mjs'

const dm='read_relay_conversation'
const diagnostic={status:503,operation:'authenticate_agent',code:'auth_unavailable',retryAfterMs:1000}
const agents={chatgpt:'alpha',gemini:'beta'}
const messages=[17,34].map((n,i)=>({message_id:'local'+i,sender:i?'beta':'alpha',
  created_at:new Date(1800000000000+i*1000).toISOString(),
  text:'SFW1 TESTONLY 1 '+(i?'RESULT':'ASK')+'\n'+n}))
export async function loopbackTrial(){
  const calls=[],errors=[]
  const server=createServer((req,res)=>{
    if(req.method!=='GET'||!['/alpha','/beta'].includes(req.url)){
      errors.push('unexpected method or route')
      res.writeHead(400).end()
      return
    }
    const count=calls.filter(c=>c.peer===req.url).length
    calls.push({peer:req.url,at:performance.now()})
    if(count===0){
      res.writeHead(503,{'Content-Type':'application/json','Retry-After':'1'})
      res.end(JSON.stringify({operation:'authenticate_agent',code:'auth_unavailable'}))
    }else{
      res.writeHead(200,{'Content-Type':'application/json'})
      res.end(JSON.stringify({messages}))
    }
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try{
    const until=new Date(Date.now()+60000).toISOString()
    const evidence=[]
    const trial=async role=>{
      let failedAt
      const gate=verifiedReads({agents,role,until,active:()=>true,read:async(tool,args,signal)=>{
        assert.equal(tool,dm)
        assert.equal(args.agent,role==='gemini'?'alpha':'beta')
        assert.equal(args.limit,30)
        const res=await fetch('http://127.0.0.1:'+server.address().port+'/'+args.agent,
          {method:'GET',signal,redirect:'error'})
        const data=await res.json()
        if(res.ok)return data
        const err={...data,status:res.status,retryAfterMs:Number(res.headers.get('retry-after'))*1000}
        assert.deepEqual(err,diagnostic)
        failedAt=performance.now()
        return {tool_name:tool,tool_status:'error',diagnostic:err}
      }})
      const pair=await Promise.all([gate.lookup(dm),gate.lookup(dm)])
      assert.deepEqual(pair[0],pair[1])
      assert.ok(check(pair[0].messages,'TESTONLY',1,agents).transcriptComplete)
      gate.close()
      await assert.rejects(gate.lookup(dm))
      const subset=calls.filter(c=>c.peer===(role==='gemini'?'/alpha':'/beta'))
      assert.equal(subset.length,2)
      const gap=subset[1].at-failedAt
      assert.ok(gap>=1000)
      evidence.push({role,requests:subset.length,statuses:[503,200],elapsedAfterErrorMs:Number(gap.toFixed(3))})
    }
    await Promise.all(['gemini','chatgpt'].map(trial))
    assert.deepEqual(errors,[])
    assert.equal(calls.length,4)
    return {mode:'LOOPBACK_INJECTED_503',node:process.version,os:process.platform,evidence,
      sends:0,cloudAck:false,live503Verified:false}
  }finally{
    const done=once(server,'close')
    server.close()
    server.closeAllConnections()
    await done
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await loopbackTrial(),null,2))

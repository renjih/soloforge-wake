import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {PassThrough} from 'node:stream'
import {connectedApps} from '../tools/connected-apps.mjs'
import {CLIENT_DRIFT,accountDigestFor} from '../tools/client-pin.mjs'
import {sha256} from '../src/research/files.mjs'

const ALL_TOOLS=Object.fromEntries([
  'gmail.get_profile','gmail.search_emails','gmail.read_email','gmail.send_email',
  'google_drive.get_profile','google_drive.search','google_drive.get_file_metadata',
  'google_drive.get_document_text','google_drive.get_document','google_drive.create_file',
  'google_drive.batch_update_document','google_drive.fetch'
].map(name=>[name,{}]))

function setupConnector(t, options={}) {
  const dir=mkdtempSync(join(tmpdir(),'sfw-connector-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const rawFile=join(dir,'codex.bin')
  const initialBytes=Buffer.from('FAKE-CODEX-BINARY-V1')
  writeFileSync(rawFile,initialBytes)
  const file=realpathSync(rawFile)
  const email='pinned@example.invalid'
  const accountDigest=accountDigestFor('codex',{kind:'chatgpt',email})
  const spec={
    client:'codex',
    pin:{
      client:'codex',
      file,
      sha256:sha256(initialBytes),
      source:'explicit',
      version:'codex-test 1.0.0',
      mode:'catalog-default',
      requestedModel:'unknown',
      catalogDefault:'gpt-test',
      effectiveModel:'gpt-test',
      serviceModel:'unknown',
      accountDigest,
      evidence:{
        binary:'explicit',
        version:'--version',
        account:'account/read',
        catalog:'model/list',
        catalogDefault:'unique-default',
        quota:'account/rateLimits/read'
      }
    }
  }

  let spawns=0
  let accountReads=0
  const toolCalls=[]
  let accountHandler=options.onAccountRead??(()=>({result:{account:{type:'chatgpt',email}}}))

  const probes={
    async execFile(_bin, args) {
      assert.deepEqual(args,['login','status'])
      return {stdout:'Logged in using ChatGPT\n',stderr:''}
    },
    spawn() {
      spawns++
      const child=new EventEmitter()
      const stdin=new PassThrough()
      const stdout=new PassThrough()
      let killed=false
      const lines=createInterface({input:stdin})
      child.stdin=stdin
      child.stdout=stdout
      child.kill=()=>{
        if (killed) return
        killed=true
        lines.close()
        stdout.end()
        child.emit('exit',0,null)
        child.emit('close',0,null)
      }
      const send=msg=>{
        if (!killed) stdout.write(JSON.stringify(msg)+'\n')
      }
      lines.on('line',line=>{
        const req=JSON.parse(line)
        if (req.id===undefined) return
        if (req.method==='initialize') return send({id:req.id,result:{}})
        if (req.method==='account/read') {
          accountReads++
          const reply=accountHandler(accountReads,child)
          if (reply===null) return
          if (reply?.error) return send({id:req.id,error:reply.error})
          return send({id:req.id,result:reply.result})
        }
        if (req.method==='thread/start') return send({id:req.id,result:{thread:{id:'thr-1'}}})
        if (req.method==='mcpServerStatus/list') {
          return send({id:req.id,result:{data:[{name:'codex_apps',tools:ALL_TOOLS}]}})
        }
        if (req.method==='mcpServer/tool/call') {
          toolCalls.push(req.params)
          return send({id:req.id,result:{structuredContent:{ok:true,tool:req.params.tool,call:toolCalls.length}}})
        }
        return send({id:req.id,error:{code:-32601,message:'unknown method'}})
      })
      return child
    }
  }

  return {
    dir,
    file,
    spec,
    probes,
    get spawns(){return spawns},
    get accountReads(){return accountReads},
    toolCalls,
    setAccountHandler(fn){accountHandler=fn}
  }
}

test('positive control executes consecutive harmless calls on one active connector',async t=>{
  const env=setupConnector(t)
  const g=await connectedApps(env.dir,env.spec,{},env.probes)
  t.after(()=>g.close())
  const first=await g.call('gmail.get_profile',{link_id:'l1'})
  const second=await g.call('google_drive.get_profile',{})
  assert.deepEqual(first,{ok:true,tool:'gmail.get_profile',call:1})
  assert.deepEqual(second,{ok:true,tool:'google_drive.get_profile',call:2})
  assert.equal(env.spawns,1)
  assert.equal(env.accountReads,3)
  assert.equal(env.toolCalls.length,2)
  assert.equal(g.closed,false)
})

test('transient account/read errors including 429 block tool call and close without client-drift',async t=>{
  for (const rpcError of [
    {code:429,message:'upstream-secret 429 RESOURCE_EXHAUSTED'},
    {code:-32603,message:'upstream-secret temporary backend failure'}
  ]) {
    const env=setupConnector(t)
    const g=await connectedApps(env.dir,env.spec,{},env.probes)
    t.after(()=>g.close())
    env.setAccountHandler(()=>({error:rpcError}))
    await assert.rejects(
      g.call('gmail.get_profile',{link_id:'l1'}),
      err=>{
        assert.notEqual(err.code,CLIENT_DRIFT)
        assert.doesNotMatch(err.message,/upstream-secret/)
        return true
      }
    )
    assert.equal(g.closed,true)
    assert.equal(env.toolCalls.length,0)
  }
})

test('actual account change triggers client-drift before tool call and closes',async t=>{
  const env=setupConnector(t)
  const g=await connectedApps(env.dir,env.spec,{},env.probes)
  t.after(()=>g.close())
  env.setAccountHandler(()=>({result:{account:{type:'chatgpt',email:'other@example.invalid'}}}))
  await assert.rejects(
    g.call('gmail.get_profile',{link_id:'l1'}),
    err=>err.code===CLIENT_DRIFT
  )
  assert.equal(g.closed,true)
  assert.equal(env.toolCalls.length,0)
})

test('same-size binary overwrite with changed bytes while alive causes drift and zero calls',async t=>{
  const env=setupConnector(t)
  const g=await connectedApps(env.dir,env.spec,{},env.probes)
  t.after(()=>g.close())
  writeFileSync(env.file,Buffer.from('FAKE-CODEX-BINARY-V2'))
  await assert.rejects(
    g.call('google_drive.get_profile',{}),
    err=>err.code===CLIENT_DRIFT
  )
  assert.equal(g.closed,true)
  assert.equal(env.toolCalls.length,0)
})

test('account check proving unsupported (-32601) or forbidden auth causes drift with zero calls',async t=>{
  for (const reply of [
    {error:{code:-32601,message:'secret-method-missing'}},
    {result:{account:{type:'apiKey',email:'pinned@example.invalid'}}}
  ]) {
    const env=setupConnector(t)
    const g=await connectedApps(env.dir,env.spec,{},env.probes)
    t.after(()=>g.close())
    env.setAccountHandler(()=>reply)
    await assert.rejects(
      g.call('gmail.get_profile',{link_id:'l1'}),
      err=>{
        assert.equal(err.code,CLIENT_DRIFT)
        assert.doesNotMatch(err.message,/secret-method-missing/)
        return true
      }
    )
    assert.equal(g.closed,true)
    assert.equal(env.toolCalls.length,0)
  }
})

test('empty successful account evidence on second account/read causes drift with zero calls',async t=>{
  for (const result of [{},{detail:'upstream-secret-shape'}]) {
    const env=setupConnector(t)
    const g=await connectedApps(env.dir,env.spec,{},env.probes)
    t.after(()=>g.close())
    env.setAccountHandler(()=>({result}))
    await assert.rejects(
      g.call('gmail.get_profile',{link_id:'l1'}),
      err=>{
        assert.equal(err.code,CLIENT_DRIFT)
        assert.match(err.message,/verifiable account evidence/i)
        assert.doesNotMatch(err.message,/upstream-secret-shape|pinned@example\.invalid/)
        return true
      }
    )
    assert.equal(env.accountReads,2)
    assert.equal(g.closed,true)
    assert.equal(env.toolCalls.length,0)
  }
})

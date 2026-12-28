import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync,symlinkSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {fixture,step,simulated} from './research-fixture.mjs'
import {key} from '../src/runs/state.mjs'
import {sha256,jsonHash} from '../src/research/files.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {main} from '../tools/study.mjs'

test('a linked installation emits CLI results and verifies a completed run',async t=>{
  const f=fixture(t)
  const alias=join(f.folder,'linked install')
  symlinkSync(fileURLToPath(new URL('../',import.meta.url)),alias,process.platform==='win32'?'junction':'dir')
  const call=(name,...args)=>{
    const r=spawnSync(process.execPath,[join(alias,'tools',name+'.mjs'),...args],
      {windowsHide:true,timeout:15000,encoding:'utf8'})
    assert.equal(r.status,0,r.stderr)
    assert.ok(r.stdout.trim(),'The CLI exited without executing its command')
    return JSON.parse(r.stdout)
  }
  try {
    assert.equal(call('study','validate',join(alias,'examples','study-app.example.json')).configuration,'valid')
    assert.equal((await simulated(f).wake()).counts.accepted,2)
    const out=join(f.folder,'done')
    exportStudy(f.db,out)
    assert.equal(call('verify-export',out).replayedAcceptances,2)
  } finally {unlinkSync(alias)}
})

test('replay refuses undisclosed files in a blind request even with rebuilt file hashes',async t=>{
  const f=fixture(t)
  await simulated(f).wake()
  const path=join(f.folder,'finished')
  exportStudy(f.db,path)
  const record=join(path,'evidence.json'),manifest=join(path,'manifest.json')
  const state=JSON.parse(readFileSync(record))
  const plan=state.jobs.find(j=>j.stage==='plan')
  const j=state.jobs.find(j=>j.stage==='answer')
  const hidden=plan.result.files.find(f=>f.name.startsWith('solution/report'))
  assert.ok(hidden)
  j.files.push({...hidden,name:'amendment/files/copied.md'})
  j.digest=j.result.input=jsonHash({header:j.header,manifest:j.files})
  const {job,input,dataSha,files}=j.result
  j.result.digest=jsonHash({job,input,dataSha,manifest:files})
  writeFileSync(record,JSON.stringify(state))
  const index=JSON.parse(readFileSync(manifest))
  index.find(x=>x.name==='evidence.json').sha256=sha256(readFileSync(record))
  writeFileSync(manifest,JSON.stringify(index))
  assert.throws(()=>verifyExport(path),/Wrong research dependencies/)
  const original=join(f.folder,'restored')
  exportStudy(f.db,original)
  assert.equal(verifyExport(original).replayedAcceptances,2)
})

test('an export stays on one revision while a concurrent control action changes the host',async t=>{
  const f=fixture(t)
  for(let i=0;i<7;i++) step(f)
  const path=join(f.folder,'snapshot')
  const before=f.db.status()
  const changing={...f.db,audit(options){
    const snapshot=f.db.audit(options)
    f.db.control('pause')
    return snapshot
  }}
  exportStudy(changing,path)
  assert.equal(f.db.status().mode,'PAUSED')
  const report=verifyExport(path)
  assert.equal(report.mode,'ACTIVE')
  assert.equal(report.replayedAcceptances,1)
  const summary=join(path,'summary.json'),manifest=join(path,'manifest.json')
  const {observedAt,...during}=JSON.parse(readFileSync(summary))
  assert.deepEqual(during,before)
  f.db.control('resume')
  assert.equal((await simulated(f).wake()).counts.accepted,2)
  // A rewritten summary is inconsistent even if the manifest was rewritten too.
  during.memberEvidence.accepted=1
  writeFileSync(summary,JSON.stringify({...during,observedAt}))
  const index=JSON.parse(readFileSync(manifest))
  index.find(f=>f.name==='summary.json').sha256=sha256(readFileSync(summary))
  writeFileSync(manifest,JSON.stringify(index))
  assert.throws(()=>verifyExport(path),/Inconsistent study summary/)
})

test('the CLI can register an App tool before authorization but never release a study', {timeout:15000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wake discovery '))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
  const sample=JSON.parse(readFileSync(new URL('../examples/study-app.example.json',import.meta.url)))
  const listen=createServer().listen(0,'127.0.0.1')
  await once(listen,'listening')
  const port=listen.address().port
  await new Promise(resolve=>listen.close(resolve))
  Object.assign(sample.clients[1],{port,senderGrant:join(dir,'sender.json'),receiverGrant:join(dir,'receiver.json')})
  const file=join(dir,'config.json')
  writeFileSync(file,JSON.stringify(sample))
  assert.equal((await main(['validate',file])).executionVerified,false)
  await assert.rejects(main(['start',file,'--authorize',sample.run]),/Authorize exactly/)
  const secret=key()+key()
  const cli=fileURLToPath(new URL('../tools/study.mjs',import.meta.url))
  const processTool=spawn(process.execPath,[cli,'discover',file],{windowsHide:true,
    env:{...process.env,WAKE_PROXY_SECRET:secret},stdio:['ignore','pipe','inherit']})
  const end=once(processTool,'exit')
  t.after(async()=>{processTool.kill();await end})
  const lines=createInterface({input:processTool.stdout})
  const ready=await Promise.race([once(lines,'line').then(([s])=>JSON.parse(s)),end.then(()=>null)])
  assert.deepEqual(ready,{mode:'DISCOVERY_ONLY',port,researchAccess:false})
  const rpc=async (method,params={})=>{
    const res=await fetch('http://127.0.0.1:'+port+'/mcp',{method:'POST',
      headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
    return (await res.json()).result
  }
  assert.equal((await rpc('tools/list')).tools[0].name,'wake_pickup')
  const pickup=await rpc('tools/call',{name:'wake_pickup',arguments:{offer:key(),execution:key()}})
  assert.equal(pickup.isError,true)
  assert.match(pickup.content[0].text,/Do not start/)
  assert.equal(existsSync(join(dir,'.wake')),false)
})

test('storage preflight checks both grant identities and the private folder without mail or watch activity',async t=>{
  const root=mkdtempSync(join(tmpdir(),'wake grants '))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const spec=JSON.parse(readFileSync(new URL('../examples/study-app.example.json',import.meta.url)))
  const app=spec.clients[1],file=join(root,'test.json')
  for (const side of ['sender','receiver']) {
    const path=join(root,side+'.json')
    writeFileSync(path,'\uFEFF'+JSON.stringify({client_id:'local',client_secret:'fixture',refresh_token:side}))
    app[side+'Grant']=path
  }
  writeFileSync(file,'{"brief":"DO-NOT-PRINT-PRIVATE-STUDY",}')
  await assert.rejects(main(['validate',file]),{message:'Cannot load private study configuration'})
  writeFileSync(file,'\uFEFF'+JSON.stringify(spec))
  assert.equal((await main(['validate',file])).configuration,'valid')
  const calls=[]
  let replace=false
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push([url,options.method])
    if (url==='https://oauth2.googleapis.com/token') return Response.json({token_type:'Bearer',
      access_token:options.body.get('refresh_token'),expires_in:3600})
    assert.equal(options.method,'GET')
    const identity=options.headers.Authorization.split(' ')[1]
    if (url.endsWith('/profile')) return Response.json({emailAddress:app[identity]})
    assert.ok(url.includes('/files/'+app.folder+'?'))
    assert.equal(identity,'receiver')
    return Response.json({id:app.folder,shared:false,trashed:false,
      owners:[{emailAddress:replace ? app.sender:app.receiver}],mimeType:'application/vnd.google-apps.folder'})
  })
  const healthy=await main(['check-storage',file])
  assert.equal(healthy.privateFolderVerified,true)
  assert.equal(healthy.executionVerified,false)
  assert.equal(healthy.subscriptionVerified,false)
  assert.equal(calls.filter(([url])=>url.endsWith('/token')).length,2)
  replace=true
  await assert.rejects(main(['check-storage',file]),/Wrong or shared/)
  writeFileSync(app.senderGrant,'{"refresh_token":"DO-NOT-PRINT-PRIVATE-GRANT",}')
  await assert.rejects(main(['check-storage',file]),{message:'Cannot load private Google grant'})
  assert.equal(existsSync(join(root,'.wake')),false)
})

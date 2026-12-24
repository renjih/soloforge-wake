// Temporary offline ledgers only. No host, cloud credentials or provider.
import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync,readFileSync,readdirSync,statSync,writeFileSync,linkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {openHandoff} from '../src/wake.mjs'
import {wake30} from '../tools/wake30.mjs'
import {fixture} from './handoff-fixture.mjs'

function scratch(t){
  const dir=mkdtempSync(join(tmpdir(),'wake30 cli '))
  const files={dir,path:join(dir,'privatefile.wake.sqlite')}
  t.after(()=>{files.db?.close();rmSync(dir,{recursive:true,force:true})})
  return files
}
function local(t,patch={}){
  const f=fixture(t),files=scratch(t),{dir,path}=files
  const db=files.db=openHandoff(path,{now:f.now})
  const settings={...f.settings,profile:'continuous',rounds:30,route:'dedicated',...patch}
  db.start(settings)
  const input=()=>{
    const data=f.input(db)
    data.route=data.mail.route=settings.route
    return data
  }
  return {...f,db,settings,path,dir,input,cli:(op,...flags)=>wake30([op,path,...flags],f.now)}
}
function unchanged(path,fn){
  const before=readFileSync(path),mtime=statSync(path).mtimeMs
  fn()
  assert.deepEqual(readFileSync(path),before)
  assert.equal(statSync(path).mtimeMs,mtime)
}

test('wake30 offline status is read-only, bounded and redacted even when run as a command',t=>{
  const f=local(t)
  f.step(12500)
  unchanged(f.path,()=>{
    const text=f.cli('status')
    for(const s of ['round 1/30','accepted 0/30','waiting to dispatch','unexpired','remaining 3588 seconds',
      'Recovery reservations 0','cannot confirm host','cloud state',new Date(f.now()-12500).toISOString()])
      assert.ok(text.includes(s))
    const entry=fileURLToPath(new URL('../tools/wake30.mjs',import.meta.url))
    for(const [op,code] of [['status',0],['stop',1]]){
      const result=spawnSync(process.execPath,[entry,op,f.path],{encoding:'utf8'})
      assert.equal(result.status,code)
      const output=text+result.stdout+result.stderr
      for(const sensitive of [f.path,'privatefile',f.ref.run,f.ref.project,'alpha','beta','room','duo'])
        assert.equal(output.includes(sensitive),false)
    }
  })
  assert.deepEqual(readdirSync(f.dir),['privatefile.wake.sqlite'])
})

test('wake30 offline pause and resume preserve pending reservations and require fresh host checks',async t=>{
  const f=local(t)
  const held=await f.db.dispatch(f.ref,{inspect:f.input,sendAsk:async()=>{throw Error('unknown')}})
  assert.equal(held.decision,'UNCERTAIN')
  assert.match(f.cli('status'),/request reserved/)
  const before=f.db.checkpoint(f.ref)
  assert.match(f.cli('pause'),/paused/)
  assert.throws(()=>f.cli('pause'))
  assert.match(f.cli('resume'),/does not start the host or resend pending messages/)
  const after=f.db.checkpoint(f.ref)
  assert.equal(after.stage,'ASK_RESERVED')
  assert.equal(after.revision,before.revision+2)
  assert.equal((await f.db.dispatch(f.ref,{inspect:f.input,sendAsk:f.ports.sendAsk})).decision,'HOLD')
  assert.equal(f.writes.length,0)
  assert.throws(()=>f.cli('resume'))
  for(const bad of [[],['--yes'],['--confirm','dup']])assert.throws(()=>f.cli('stop',...bad),/--confirm/)
  assert.match(f.cli('stop','--confirm'),/stopped/)
  const rev=f.db.ticket(f.ref).revision
  assert.throws(()=>f.cli('resume'))
  assert.throws(()=>f.cli('stop','--confirm'))
  assert.equal(f.db.ticket(f.ref).revision,rev)
})

test('wake30 offline distinguishes 503 and lookup reservations from successful recovery and receipts',async t=>{
  const f=local(t),{db,ref}=f
  let failed
  await db.dispatch(ref,{inspect:f.input,sendAsk:async c=>{failed=c;throw Error('503')}})
  const failure={operation:'send_direct_message',status:503,code:'unlisted_code',
    retryAfterMs:2000,revision:db.ticket(ref).revision,at:f.now(),key:failed.idempotency_key,
    text:failed.text,as:failed.as,to:failed.to}
  f.step(2100)
  const reissue=db.retryAsk(ref,{...f.input(),failure})
  assert.equal(reissue.decision,'REISSUED')
  await f.ports.sendAsk(reissue.command)
  assert.equal(db.verify(ref,f.input()).decision,'ASK_STORED')
  assert.match(f.cli('status'),/waiting to send marker/)
  await db.dispatch(ref,{inspect:f.input,sendMarker:f.ports.sendMarker})
  assert.match(f.cli('status'),/marker reserved/)
  assert.equal(db.verify(ref,f.input()).decision,'MARKER_OBSERVED')
  assert.equal(db.reserveLookup(ref,{ticket:db.ticket(ref)}).decision,'LOOKUP_RESERVED')
  const status=f.cli('status')
  assert.match(status,/waiting for result and acceptance evidence/)
  assert.match(status,/reservations 2, with 503 reissues = 1 and event lookups = 1. Successes and unrecorded retries are unknown/)
  const {event}=f.reply()
  const cloud={turnId:'private-turn',eventId:event.eventId,startedAt:Math.floor(f.now()/1000),completedAt:Math.floor(f.now()/1000)}
  assert.equal(db.event(ref,{...f.input(),event,cloud}).decision,'LOCAL_RECEIPT')
  const accepted=f.cli('status')
  assert.match(accepted,/round 2\/30, accepted 1\/30/)
  assert.doesNotMatch(accepted,/private-turn|evtmsg|alpha|beta/)
})

test('wake30 offline refuses expiration, including expiry between preflight and lock',t=>{
  const f=local(t)
  let calls=0
  unchanged(f.path,()=>{
    assert.throws(()=>wake30(['pause',f.path],()=>{if(++calls===2)f.step(3600000);return f.now()}))
    assert.equal(calls,2)
    assert.match(f.cli('status'),/remaining 0 seconds, expired/)
    assert.throws(()=>f.cli('pause'))
    assert.throws(()=>f.cli('stop','--confirm'))
  })
  assert.equal(f.db.ticket(f.ref).revision,0)
})

test('wake30 offline never creates a missing file or initializes an unrelated database',t=>{
  const {path,dir}=scratch(t)
  for(const op of ['status','pause','resume','stop']){
    assert.throws(()=>wake30([op,path,...(op==='stop'?['--confirm']:[])]))
  }
  assert.deepEqual(readdirSync(dir),[])
  writeFileSync(path,'')
  unchanged(path,()=>assert.throws(()=>wake30(['pause',path])))
  const raw=new DatabaseSync(path)
  try{raw.exec('CREATE TABLE others(id TEXT)')}finally{raw.close()}
  unchanged(path,()=>assert.throws(()=>wake30(['pause',path])))
  assert.deepEqual(readdirSync(dir),['privatefile.wake.sqlite'])
})

test('wake30 offline rejects shared profiles, aliases, extra schema and multiple projects',t=>{
  for(const patch of [{profile:undefined,rounds:10},{route:'other'}]){
    const f=local(t,patch)
    unchanged(f.path,()=>assert.throws(()=>f.cli('pause')))
  }
  const shared=local(t)
  shared.db.start({...shared.settings,project:'other',run:'B'.repeat(20)})
  unchanged(shared.path,()=>{
    assert.throws(()=>shared.cli('status'))
    assert.throws(()=>shared.cli('stop','--confirm'))
  })
  const alias=local(t)
  linkSync(alias.path,join(alias.dir,'alias.wake.sqlite'))
  unchanged(alias.path,()=>assert.throws(()=>alias.cli('pause')))
  const extra=local(t)
  const raw=new DatabaseSync(extra.path)
  try{raw.exec('CREATE TRIGGER unrelated AFTER UPDATE ON runs BEGIN SELECT 1; END')}finally{raw.close()}
  unchanged(extra.path,()=>assert.throws(()=>extra.cli('pause')))
})

test('wake30 offline refuses a stale decision if another writer acts after inspection',t=>{
  for(const change of ['revision','newproject']){
    const f=local(t)
    let first=true
    assert.throws(()=>wake30(['stop',f.path,'--confirm'],()=>{
      if(first){
        first=false
        if(change==='revision')f.db.control(f.ref,'PAUSE')
        else f.db.start({...f.settings,project:'other',run:'B'.repeat(20)})
      }
      return f.now()
    }))
    assert.equal(f.db.status(f.ref).mode,change==='revision'?'PAUSED':'ACTIVE')
  }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'

const entry = fileURLToPath(new URL('../bin/background.mjs',import.meta.url))
for(const provider of ['chatgpt','claude','grok']){
  test(provider+' runs over private pipes, without a window or network',{timeout:10000},async t=>{
    const dir=mkdtempSync(join(tmpdir(),'wake-pipe-'))
    const config=join(dir,'test.json')
    // No answer matches the request. No account or CLI can be invoked.
    writeFileSync(config,JSON.stringify({provider,self:'own',peer:'partner',timeoutMs:200,
      durationMs:3500,path:join(dir,'private.db'),
      client:{provider:'codex',session:randomUUID(),executable:join(dir,'absent.exe')}}))
    const p=spawn(process.execPath,[entry,config],{windowsHide:true,stdio:['pipe','pipe','ignore']})
    const exit=new Promise(resolve=>p.once('close',resolve))
    t.after(async()=>{if(p.exitCode===null)p.kill();await exit;rmSync(dir,{recursive:true,force:true})})
    const send=m=>p.stdin.write(JSON.stringify(m)+'\n')
    const seen=[]
    for await(const line of createInterface({input:p.stdout})) {
      const msg=JSON.parse(line)
      seen.push(msg)
      if(msg.type==='ready'){
        send({type:'event',event:{type:'relay.message',data:{from:'unbound',agent:'own',
          messageId:'never',text:'WAKE-0011223344'}}})
        send({type:'probe'})
      }
      if(msg.type==='request'){
        assert.equal(msg.name,'send_relay_message')
        assert.equal(msg.args.to,'partner')
        assert.match(msg.args.text,/^WAKE-[0-9A-F]{16}$/)
        send({type:'receipt',id:msg.id,receipt:{message_id:'accepted'}})
        send({type:'event',event:{type:'relay.message',data:{from:'partner',agent:'own',
          messageId:'wrong',text:msg.args.text,replyTo:'unrelated'}}})
      }
      if(msg.type==='probe-result'){assert.equal(msg.ok,false);send({type:'stop'})}
    }
    assert.equal(await exit,0)
    assert.equal(seen.filter(e=>e.type==='request').length,1)
    assert.ok(seen.some(e=>e.type==='probe-result'))
    assert.ok(seen.every(e=>e.state!=='remote-replied'))
    assert.equal(seen.at(-1).type,'closed')
  })
}

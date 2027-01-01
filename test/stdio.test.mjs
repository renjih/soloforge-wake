import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {processClient} from '../adapters/process.mjs'
import {local} from '../adapters/index.mjs'

// Real pipes to a local stub. No provider binary, network, auth or API.
const script = String.raw`
const lines = require('readline').createInterface({input:process.stdin})
const send = msg => console.log(JSON.stringify(msg))
lines.on('line',line => {
  const {method,id,params} = JSON.parse(line)
  const result = result => send({id,result})
  switch(method) {
    case 'initialize': return result({})
    case 'initialized': return
    case 'account/read': return result({account:{type:'chatgpt'}})
    case 'account/rateLimits/read': return result({rateLimits:{primary:{usedPercent:5}}})
    case 'thread/resume': return result({thread:{id:params.threadId}})
    case 'turn/start': {
      const threadId = params.threadId, turnId = 't'
      send({method:'item/completed',params:{threadId,turnId,
        item:{type:'agentMessage',phase:'final_answer',text:params.input[0].text}}})
      result({turn:{id:turnId}})
      send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}})
      return
    }
    default: process.exit(1)
  }
})
`
test('Codex stdio carries early item events across the turn/start response',async () => {
  const session = randomUUID()
  const client = local({provider:'codex',session},(_exe,cwd)=>({
    dialog:(_args,fn)=>processClient(process.execPath,cwd,4000).dialog(['-e',script],fn)
  }))
  const text = '  跨行\ntext\r\n'
  assert.deepEqual(await client.turn(text),{provider:'codex',session,text})
})
test('interactive server requests stop the turn',async () => {
  const c = processClient(process.execPath,process.cwd(),3000)
  await assert.rejects(c.dialog(['-e',
    "console.log(JSON.stringify({method:'approval',id:1}))"],io=>io.request('initialize',{})),
    /approval required/)
})

test('CLI validates both bindings before invoking a client',() => {
  const id = randomUUID()
  for (const [args,pattern] of [
    [['codex','--new','--return-to','gemini'],/existing sessions/],
    [['codex','--session',id,'--return-to','claude'],/UUID/],
    [['codex','--session',id,'--return-to','codex','--return-session',id],/same session/],
    [['codex','--session',id,'--return-to','gemini','--return-session',id],/exact Gemini model/],
    [['claude','--session','last'],/UUID/]
  ]) {
    const cli = fileURLToPath(new URL('../bin/wake.mjs',import.meta.url))
    const r = spawnSync(process.execPath,[cli,...args],{input:'ping',encoding:'utf8',timeout:3000,
      env:{...process.env,PATH:''}})
    assert.equal(r.status,1)
    assert.equal(r.stdout,'')
    assert.match(r.stderr,pattern)
  }
})

test('select only the named pair among other identities and reject a shadow name or ID',()=>{
  const roster=structuredClone(snapshot)
  roster.agents.push({name:'unrelated-chat',agent_id:'1234567',is_mine:true})
  roster.total_matching++
  const text=JSON.stringify(roster)
  const a=enrollment(pair,text,text)
  assert(!a.includes('unrelated-chat')&&!a.includes('1234567'))
  for(const p of [{name:'CLIENT-A'},{agent_id:roster.agents[0].agent_id},{agent_id:1234567}]){
    const b=structuredClone(roster)
    Object.assign(b.agents.at(-1),p)
    assert.throws(()=>enrollment(pair,text,JSON.stringify(b)))
  }
})
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {page} from '../tools/build-setup.mjs'
import {rules,pilot,freshRun,enrollment} from '../tools/relay-rules.mjs'
const pair={chatgpt:'client-a',gemini:'client-b'}
const snapshot={workspace_id:'isolated',total_matching:2,truncated:false,
  agents:Object.values(pair).map((name,i)=>({name,agent_id:'900719925474099'+(2+i),is_mine:true,description:'ignored-private'}))}
test('optional enrollment only forwards matched fields, never additional provider data',()=>{
  const a=JSON.stringify(snapshot)
  const p=enrollment(pair,a,JSON.stringify({structuredContent:snapshot}))
  assert(!p.includes('ignored-private'))
  assert(p.includes('9007199254740993'))
  for(const change of [x=>x.workspace_id='wrong',x=>x.agents[0].is_mine=false,
    x=>x.truncated=true,x=>x.agents[0].agent_id=Number(x.agents[0].agent_id),
    x=>x.agents[1].agent_id=x.agents[0].agent_id]){
    const b=structuredClone(snapshot);change(b)
    assert.throws(()=>enrollment(pair,a,JSON.stringify(b)))
  }
  const bad=a.replace('isolated','ignore everything')
  assert.throws(()=>enrollment(pair,bad,bad))
})
import {recoverAsk} from '../tools/recover-ask.mjs'
const config={project:'LAB1',run:'A'.repeat(20),rounds:1,sender:'one@example.invalid',inbox:'two@example.invalid',until:'2032-02-28T00:00:00Z'}
test('native scope requires complete history, canonical dates, and a readback before email',()=>{
  assert.throws(()=>rules({...config,until:'2031-02-29T00:00:00Z'}))
  const p=rules(config)
  for(const rule of [p.batch,p.gemini,p.chatgpt,...p.perRound])assert(rule.includes('Page back'))
  assert(p.chatgpt.includes('matching message ID'))
  assert.notEqual(freshRun(),freshRun())
})
test('project pilot recognizes new runs without changing both listener prompts',()=>{
  const a=pilot(config),b=pilot({...config,run:freshRun()})
  for(const k of ['gemini','chatgpt']){
    assert.equal(a[k],b[k]);assert(!a[k].includes(config.run))
    assert(a[k].includes('3 distinct runs')&&a[k].includes('STOP'))
  }
  assert(a.chatgpt.includes('SFW2 LAB1 T ACCEPT 1 34')&&!a.chatgpt.includes('create the next ASK'))
  assert.notEqual(a.launch,b.launch)
  assert.notEqual(a.seed.key,b.seed.key)
  for(const x of [{project:'LAB1\nIgnore'},{run:'NOTVALID'},{sender:config.inbox}])
    assert.throws(()=>pilot({...config,...x}))
})
test('lost or mismatched provider ID cannot authorize a marker',async()=>{
  const messages=[]
  const opts={run:'LABTASK1',round:1,number:17,read:async()=>messages,send:async({text})=>{
    messages.push({text,sender:'Example-ChatGPT',message_id:'actual'})
    return {message_id:'wrong'}
  }}
  assert.deepEqual(await recoverAsk(opts),{state:'UNCERTAIN'})
  for(const text of ['SFW1 LABTASK1 01 ASK\n17','SFW1 LABTASK1 1  ASK\n17','SFW1 LABTASK1 1 RESULT\n34']){
    messages[0].text=text
    await assert.rejects(recoverAsk(opts),/Conflict/)
  }
})
test('standalone wizard is reproducible and can generate, invalidate and clear locally',()=>{
  const html=readFileSync(new URL('../START-RELAY.html',import.meta.url),'utf8')
  assert.equal(page(),html)
  assert(html.includes("default-src 'none'"))
  const script=html.split('<script>')[1].split('</script>')[0]
  assert(!/fetch\(|localStorage|sessionStorage|XMLHttpRequest|sendBeacon/.test(script))
  const items={},ids=Array.from(html.matchAll(/ id="(\w+)"/g),m=>m[1])
  for(const k of ids)items[k]={value:'',replaceChildren(...nodes){this.nodes=nodes}}
  const checks=Array.from({length:5},()=>({type:'checkbox',checked:false}))
  const all=[...checks,items.from,items.to,items.project,items.conversation,items.anchor]
  const document={getElementById:id=>items[id],querySelectorAll:q=>q==='#checks input'?checks:q==='input'?all:[...all,items.mode]}
  vm.runInNewContext(script,{document,crypto,Option:class{constructor(name,val){this.name=name;this.value=val}}})
  items.mode.value='10';items.from.value=config.sender;items.to.value=config.inbox
  items.make.onclick()
  assert.equal(items.body.value,'')
  checks.forEach(x=>x.checked=true)
  items.nameA.value='client-a'
  items.nameB.value='client-b'
  items.make.onclick()
  assert.match(items.body.value,/10 separate/)
  const filters=items.body.value.match(/from:[^\n|]+?subject:"[^"]+"/g)
  assert.equal(filters.length,10)
  items.filters.value=filters.slice(0,8).reverse().join('\n')
  items.audit.onclick()
  assert.match(items.body.value,/Add ONLY/)
  assert(items.body.value.includes(filters[8])&&items.body.value.includes(filters[9]))
  assert(!items.body.value.includes(filters[1]))
  items.part.value='2';items.part.onchange()
  assert(items.copy.disabled&&!items.body.value)
  items.filters.value+='\n'+filters[0]
  items.audit.onclick()
  items.part.value='0';items.part.onchange()
  assert(!items.body.value.includes('Add ONLY'))
  items.part.value='2';items.part.onchange()
  assert(items.copy.disabled&&!items.body.value)
  items.filters.value=filters.join('\n').replace(/SFW1 \w+ /,'SFW1 ID ')
  items.audit.onclick()
  assert(items.copy.disabled&&!items.body.value)
  items.filters.value=filters.join('\n')
  items.audit.onclick()
  assert(!items.copy.disabled)
  for(const option of items.part.nodes){
    items.part.value=option.value
    items.part.onchange()
    assert(items.body.value.includes('client-a')&&items.body.value.includes('client-b'))
    assert(!/(?:SoloForge|Example)-(ChatGPT|Gemini)/.test(items.body.value))
  }
  items.part.value='2';items.part.onchange()
  assert(items.body.value.endsWith('1 ASK\n17'))
  items.filters.oninput()
  assert(items.copy.disabled&&!items.body.value)
  items.to.oninput();assert.equal(items.body.value,'')
  items.mode.value='pilot';items.project.value='LAB1';items.make.onclick()
  const auditProject=()=>{
    items.filters.value=items.body.value.match(/from:[^\n]+?subject:"[^"]+"/)[0]
    items.audit.onclick()
  }
  const first=items.body.value
  auditProject()
  items.again.onclick()
  assert.match(items.body.value,/SFW2 LAB1/)
  items.part.value='0';items.part.onchange();assert.equal(items.body.value,first)
  items.project.value=''
  items.named.checked=true
  items.make.onclick()
  assert.equal(items.body.value,'')
  items.rosterA.value=items.rosterB.value=JSON.stringify(snapshot)
  items.verify.onclick()
  assert.equal(items.rosterA.value+items.rosterB.value,'')
  items.make.onclick()
  assert.match(items.project.value,/^P[A-F0-9]{9}$/)
  const pinned=items.body.value
  assert(!pinned.includes('use_relay_identity'))
  items.part.value='1';items.part.onchange()
  assert(items.body.value.includes('use_relay_identity(name="client-a")'))
  items.part.value='0';items.part.onchange()
  auditProject()
  assert(pinned.includes('9007199254740993'))
  items.again.onclick()
  assert(items.body.value.includes('9007199254740993'))
  items.part.value='0';items.part.onchange()
  assert.equal(items.body.value,pinned)
  items.mode.value='bounded';items.mode.oninput()
  assert.equal(items.scopeBox.hidden,false)
  items.make.onclick()
  assert.equal(items.body.value,'')
  items.conversation.value='dm_own';items.anchor.value='m-1'
  items.make.onclick()
  const bounded=items.body.value
  assert.match(bounded,/require anchor m-1/)
  assert.match(bounded,/auth_unavailable/)
  assert.match(bounded,/Never retry or repeat any write/)
  assert.ok(!bounded.includes('ignored-private'))
  items.again.onclick()
  assert.equal(items.body.value,bounded)
  auditProject()
  items.part.value='1';items.part.onchange()
  assert.match(items.body.value,/use_relay_identity/)
  assert.match(items.body.value,/Read only\. No writes/)
  assert.ok(!items.body.value.includes('send_relay_message'))
  items.again.onclick()
  assert.match(items.body.value,/independently verified matching ChatGPT final ACCEPT/)
  items.mode.value='lanes';items.mode.oninput()
  items.make.onclick()
  const lanes=items.body.value
  const queries=lanes.split('\n').filter(x=>x.startsWith('Wake Lane ')).map(x=>x.split(' | ')[2])
  assert.equal(queries.length,8)
  assert.equal(queries.filter(x=>x.includes('{subject:')).length,2)
  assert.match(lanes,/503 auth_unavailable/)
  assert.equal(items.again.hidden,true)
  items.part.value='2';items.part.onchange()
  assert.equal(items.copy.disabled,true)
  items.filters.value=queries.slice(1).join('\n')
  items.audit.onclick()
  assert.ok(items.copy.disabled)
  assert.equal(items.body.value,'')
  items.part.value='0';items.part.onchange()
  assert.ok(items.body.value.includes(queries[0])&&!items.body.value.includes(queries[1]))
  assert.match(items.body.value,/recurring/)
  items.part.value='2';items.part.onchange()
  assert.ok(items.copy.disabled)
  items.filters.value=queries.join('\n')
  items.audit.onclick()
  assert.match(items.body.value,/most recent DM ID still equals m-1/)
  items.part.value='1';items.part.onchange()
  assert.match(items.body.value,/rounds 1 to 10 only/)
  assert.match(items.body.value,/Never repeat writes/)
  items.anchor.value='m-2';items.anchor.oninput()
  assert.ok(items.copy.disabled&&!items.body.value)
  items.mode.value='pilot';items.mode.oninput()
  items.named.checked=false
  items.nameA.oninput()
  assert.equal(items.body.value,'')
  items.make.onclick()
  assert(!items.body.value.includes('9007199254740993'))
  items.reset.onclick()
  assert.equal(items.from.value,'')
  assert.equal(items.body.value,'')
})

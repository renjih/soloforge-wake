// Offhand's documented device flow. No API key in the code or public webhook.
// Authorize read-only. Run beginOffhand once, then finishOffhand after Allow.
function offFetch_(path,payload,token) {
  const opt={method:'post',followRedirects:false,muteHttpExceptions:true,payload:payload}
  if (token) {
    opt.headers={Authorization:'Bearer '+token,Accept:'application/json, text/event-stream'}
    opt.contentType='application/json'
    opt.payload=JSON.stringify(payload)
  }
  const r=UrlFetchApp.fetch('https://offhandapp.com/'+path,opt)
  const status=r.getResponseCode(), body=r.getContentText()
  check_(status===200||(!token&&status===400),'SFW_HTTP_'+status)
  if (token && /^(event:|data:|:)/m.test(body)) {
    for (const block of body.split(/\r?\n\r?\n/)) {
      const data=block.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5)).join('\n')
      if(data && data.trim()!=='[DONE]') {
        const result=JSON.parse(data)
        if(result.id===payload.id) return result
      }
    }
    throw new Error('SFW_STREAM')
  }
  return JSON.parse(body)
}
function beginOffhand() {
  return guard_(()=>{
    const grant=offFetch_('oauth/device_authorization',{client_name:'SoloForge Wake'})
    check_(grant.client_id&&grant.device_code&&
      /^https:\/\/offhandapp\.com\//.test(grant.verification_uri_complete),'SFW_DEVICE')
    store_().setProperty('DEVICE',JSON.stringify({id:grant.client_id,code:grant.device_code,
      after:Date.now()+1000*(Number(grant.interval)||5),expires:Date.now()+1000*Number(grant.expires_in)}))
    console.log('Private one-time authorization link. Choose read only. '+grant.verification_uri_complete)
  })
}
function saveGrant_(token,id,refresh) {
  const record={id:id,access:token.access_token,refresh:token.refresh_token||refresh,
    expires:Date.now()+1000*(Number(token.expires_in)||3600)}
  check_(record.access&&record.refresh,'SFW_OAUTH')
  store_().setProperty('OAUTH',JSON.stringify(record))
  return record.access
}
function finishOffhand() {
  return guard_(()=>{
    const p=store_(),d=JSON.parse(p.getProperty('DEVICE')||'null')
    check_(d&&Date.now()>=d.after&&Date.now()<d.expires,'SFW_DEVICE_TIME')
    const token=offFetch_('oauth/token',{grant_type:'urn:ietf:params:oauth:grant-type:device_code',
      client_id:d.id,device_code:d.code})
    if(token.error==='authorization_pending') {
      d.after=Date.now()+5000;p.setProperty('DEVICE',JSON.stringify(d))
      console.log('Pending. Try finishOffhand again after 5 seconds.');return
    }
    p.deleteProperty('DEVICE')
    saveGrant_(token,d.id)
    console.log('Connected. Verify read-only access before startWake.')
  })
}
function forgetOffhand() {
  stopWake()
  return guard_(()=>{store_().deleteProperty('DEVICE');store_().deleteProperty('OAUTH')})
}
function access_() {
  const d=JSON.parse(store_().getProperty('OAUTH')||'null')
  check_(d&&d.access,'SFW_AUTHORIZE')
  if(Date.now()+60000<d.expires) return d.access
  const fresh=offFetch_('oauth/token',{client_id:d.id,grant_type:'refresh_token',refresh_token:d.refresh})
  return saveGrant_(fresh,d.id,d.refresh)
}
function page_(args) {
  const rpc=offFetch_('mcp',{jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'list_todos',arguments:args}},access_())
  check_(rpc.id===1&&!rpc.error&&rpc.result&&!rpc.result.isError,'SFW_RPC')
  const result=rpc.result, first=(result.content||[]).find(t=>t.type==='text')
  const page=result.structuredContent&&Array.isArray(result.structuredContent.tasks)
    ?result.structuredContent:JSON.parse(first?first.text:'null')
  check_(page&&Array.isArray(page.tasks),'SFW_SHAPE')
  return page
}
function pollOffhand_(s) {
  const c=s.config, title=['SFW1',c.run,s.round,'ASK'].join(' ')
  const args=s.uuid?{task:s.uuid}:{status:'all',query:c.run,assignedTo:c.gemini}
  const matched=new Map()
  let offset=0
  for(let i=0;i<5;i++) {
    const page=page_(Object.assign({},args,{offset:offset}))
    for(const task of page.tasks) {
      if(task.title!==title||task.assignedTo!==c.gemini||task.assignedBy!==c.chatgpt) continue
      check_(typeof task.uuid==='string'&&task.uuid.length>0,'SFW_ID')
      if(!s.uuid||s.uuid===task.uuid) matched.set(task.uuid,task)
    }
    if(page.nextOffset==null) break
    check_(i<4&&Number.isInteger(page.nextOffset)&&page.nextOffset>offset,'SFW_OFFSET')
    offset=page.nextOffset
  }
  if(matched.size>1) return mark_(s,'CONFLICT')
  if(!matched.size) return 'WAIT'
  const task=Array.from(matched.values())[0]
  const signal=kind=>accept_(s,{run:c.run,round:s.round,kind:kind})
  if(!s.uuid) {
    if(task.status!=='open') return mark_(s,'PREEXISTING')
    s.uuid=task.uuid
    return signal('ASK')
  }
  if(task.status==='in_progress') return signal('WORKING')
  if(task.status==='blocked') return signal('BLOCKED')
  if(task.status==='done'&&task.isDone===true) {
    const header=['SFW1',c.run,s.round,'RESULT'].join(' ')
    if(String(task.agentNote||'').split(/\r?\n/,1)[0]!==header) return mark_(s,'UNVERIFIED')
    return signal('RESULT')
  }
  return 'WAIT'
}

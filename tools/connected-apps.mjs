// One short-lived Codex app-server connection, without a model turn.
// Use only the account-authorized Workspace tools. Never answer login or consent prompts.
import {spawn} from 'node:child_process'
import {lstatSync,realpathSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {hasExternalBillingEnv,inspectMember} from './membership.mjs'
import {
  CLIENT_DRIFT,
  clientDriftError,
  isAbsoluteExecutablePath,
  isShellScriptPath,
  parseCodexAccount,
  privateEnv,
  samePathSpelling,
  validatePinObject,
  verifyClientFile
} from './client-pin.mjs'
import {requireThat as check} from '../src/research/files.mjs'

const MAX_TOOL_PAGES=20
const RPC_TIMEOUT_MS=60000
const RACY_STAMP_NS=50_000_000n
const BOUNDED_CONNECTOR_ERRORS=new Set([
  'Connector disconnected',
  'Connector timeout',
  'Invalid connector response',
  'Connector requires interactive approval'
])
const allowed=new Set([
  'gmail.get_profile','gmail.search_emails','gmail.read_email','gmail.send_email',
  'google_drive.get_profile','google_drive.search','google_drive.get_file_metadata',
  'google_drive.get_document_text','google_drive.get_document','google_drive.create_file',
  'google_drive.batch_update_document','google_drive.fetch'
])

function normalizeCodexPinSpec(spec) {
  if (!spec || typeof spec!=='object' || Array.isArray(spec)) {
    throw clientDriftError('Connected apps require a verified Codex client pin')
  }
  const normalized=(spec.pin===undefined && spec.executable===undefined &&
      spec.file!==undefined && spec.sha256!==undefined)
    ? {client:spec.client,pin:spec}
    : spec
  if (normalized.client!=='codex' || !normalized.pin || typeof normalized.pin!=='object') {
    throw clientDriftError('Connected apps require a full verified Codex client pin')
  }
  const pin=validatePinObject(normalized.pin,'codex')
  return {
    client:'codex',
    ...(normalized.executable!==undefined && {executable:normalized.executable}),
    ...(normalized.executableSha256!==undefined && {executableSha256:normalized.executableSha256}),
    pin:Object.freeze({...pin,evidence:Object.freeze({...pin.evidence})})
  }
}

function rpc(file, cwd, env, runSpawn) {
  const child=runSpawn(file,['app-server','-c','forced_login_method="chatgpt"'],{
    shell:false,windowsHide:true,env:privateEnv(env),cwd,stdio:['pipe','pipe','ignore']
  })
  const reader=createInterface({input:child.stdout})
  const pending=new Map()
  let closed=false,id=0
  function close(reason='Connector disconnected') {
    if(closed)return
    closed=true
    for(const p of pending.values()){
      clearTimeout(p.timer)
      p.reject(Error(reason))
    }
    pending.clear()
    reader.close()
    try{child.stdin.end()}catch{}
    try{child.kill()}catch{}
  }
  const lost=()=>close()
  child.on('error',lost).on('exit',lost).on('close',lost)
  child.stdin.on('error',lost)
  reader.on('close',lost)
  reader.on('line',line=>{
    let r
    try{r=JSON.parse(line)}catch{return close('Invalid connector response')}
    if(!r || typeof r!=='object' || Array.isArray(r))return close('Invalid connector response')
    if(r.method){
      if(r.id!=null)close('Connector requires interactive approval')
      return
    }
    const p=pending.get(r.id)
    if(!p)return
    pending.delete(r.id)
    clearTimeout(p.timer)
    if(r.error){
      const err=Error('App server rejected '+p.method)
      err.rpcCode=r.error.code
      err.rpcMessage=typeof r.error.message==='string'?r.error.message:''
      p.reject(err)
    }else p.resolve(r.result)
  })
  function request(method,params) {
    if(closed)return Promise.reject(Error('Connector disconnected'))
    const number=++id
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>close('Connector timeout'),RPC_TIMEOUT_MS)
      pending.set(number,{resolve,reject,method,timer})
      child.stdin.write(JSON.stringify({id:number,method,params})+'\n')
    })
  }
  return {request,close,get closed(){return closed},
    ready(){child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n')}}
}

function readFileStamp(target) {
  if(!isAbsoluteExecutablePath(target))return null
  let real
  try{real=realpathSync(target)}catch{return null}
  if(isShellScriptPath(real)||!samePathSpelling(target,real))return null
  let stat
  try{stat=lstatSync(real,{bigint:true})}catch{return null}
  if(!stat.isFile())return null
  const {dev,ino,size,ctimeNs,mtimeNs,birthtimeNs}=stat
  if(typeof dev!=='bigint'||typeof ino!=='bigint'||typeof size!=='bigint'||
    typeof ctimeNs!=='bigint'||typeof mtimeNs!=='bigint'||typeof birthtimeNs!=='bigint'){
    return null
  }
  if(dev<0n||ino<=0n||size<0n||ctimeNs<=0n||mtimeNs<=0n||birthtimeNs<=0n)return null
  return Object.freeze({file:real,dev,ino,size,ctimeNs,mtimeNs,birthtimeNs})
}

function sameFileStamp(a, b) {
  return Boolean(a&&b)&&
    a.file===b.file&&
    samePathSpelling(a.file,b.file)&&
    a.dev===b.dev&&
    a.ino===b.ino&&
    a.size===b.size&&
    a.ctimeNs===b.ctimeNs&&
    a.mtimeNs===b.mtimeNs&&
    a.birthtimeNs===b.birthtimeNs
}

function isStampReliable(stamp) {
  if(!stamp)return false
  const nowNs=BigInt(Date.now())*1_000_000n
  return nowNs-stamp.mtimeNs>=RACY_STAMP_NS&&nowNs-stamp.ctimeNs>=RACY_STAMP_NS
}

async function verifyConnectorAccount(client, expectedAccount) {
  let accountResult
  try {
    accountResult=await client.request('account/read',{refreshToken:false})
  } catch (e) {
    if(e?.rpcCode===-32601){
      throw clientDriftError('Connector does not support account verification')
    }
    if(e?.rpcCode===429||/429|RESOURCE_EXHAUSTED|rate.?limit/i.test(String(e?.rpcMessage??''))){
      throw Error('Connector account verification rate-limited')
    }
    if(e?.rpcCode===401||e?.rpcCode===403||
      /unauth|not logged in|login required/i.test(String(e?.rpcMessage??''))){
      throw Error('ChatGPT login required')
    }
    if(BOUNDED_CONNECTOR_ERRORS.has(e?.message)){
      throw Error(e.message)
    }
    throw Error('Connector account verification temporarily unavailable')
  }
  const parsed=parseCodexAccount(accountResult)
  if(parsed.status==='unauthenticated'){
    throw Error('ChatGPT login required')
  }
  if(parsed.status==='forbidden-auth'){
    throw clientDriftError('Connector authentication is invalid for pinned Codex binding')
  }
  if(parsed.status==='missing'){
    throw clientDriftError('Connector lacks verifiable account evidence')
  }
  if(parsed.digest!==expectedAccount){
    throw clientDriftError('Connector account identity differs from pinned Codex binding')
  }
  return parsed.digest
}

// The tool allowlist belongs to the transport. Neither a prompt nor an incoming
// file selects a server, a tool or a Gmail recipient.
export async function connectedApps(cwd, spec, env=process.env, probes={}){
  check(!hasExternalBillingEnv(env),'Unexpected billing or credentials in environment')
  const codexSpec=normalizeCodexPinSpec(spec)
  const expectedAccount=codexSpec.pin.accountDigest
  const login=await inspectMember(codexSpec,env,probes)
  if(!login.eligible){
    if(login.code===CLIENT_DRIFT)throw clientDriftError(login.reason)
    throw Error(login.reason||'ChatGPT login required')
  }
  // Re-hash and verify canonical path immediately before spawning the app-server process.
  const stampBefore=readFileStamp(codexSpec.pin.file)
  const verified=verifyClientFile(codexSpec.pin.file,codexSpec.pin.sha256)
  const stampAfter=readFileStamp(verified.file)
  if(stampBefore&&(!stampAfter||!sameFileStamp(stampBefore,stampAfter))){
    throw clientDriftError('Pinned client executable changed during verification')
  }
  let activeStamp=stampBefore&&stampAfter?stampAfter:null
  const runSpawn=typeof probes?.spawn==='function'?probes.spawn:spawn
  const client=rpc(verified.file,cwd,env,runSpawn)
  try{
    await client.request('initialize',{clientInfo:{name:'soloforge_wake',version:'1.0.0'},
      capabilities:{experimentalApi:true}})
    client.ready()
    const observedAccount=await verifyConnectorAccount(client,expectedAccount)

    const {thread}=await client.request('thread/start',{cwd,ephemeral:true,sandbox:'read-only'})
    const threadId=thread?.id,server='codex_apps'
    check(typeof threadId==='string'&&threadId,'Missing connector thread')
    let cursor,tools,pages=0
    const seenCursors=new Set()
    do {
      check(++pages<=MAX_TOOL_PAGES,'Connector tool listing exceeded limit')
      const page=await client.request('mcpServerStatus/list',{threadId,cursor,detail:'toolsAndAuthOnly'})
      check(Array.isArray(page?.data),'Invalid connector tool listing')
      tools=page.data.find(x=>x.name===server)?.tools
      cursor=page.nextCursor
      if(cursor){
        check(typeof cursor==='string'&&!seenCursors.has(cursor),'Invalid connector tool cursor')
        seenCursors.add(cursor)
      }
    }while(cursor&&!tools)
    check(tools&&[...allowed].every(name=>Object.hasOwn(tools,name)),'Missing Gmail or Drive connector')
    const pinned=Object.freeze({
      client:'codex',
      file:verified.file,
      sha256:verified.sha256,
      accountDigest:observedAccount
    })
    function verifyPinnedBinary() {
      const current=readFileStamp(pinned.file)
      if(activeStamp&&current&&sameFileStamp(activeStamp,current)&&isStampReliable(current)){
        return
      }
      const before=readFileStamp(pinned.file)
      const rechecked=verifyClientFile(pinned.file,pinned.sha256)
      const after=readFileStamp(rechecked.file)
      if(before&&(!after||!sameFileStamp(before,after))){
        throw clientDriftError('Pinned client executable changed during verification')
      }
      activeStamp=before&&after?after:null
    }
    return {
      close:client.close,
      get closed(){return client.closed},
      pin:pinned,
      async call(tool,args) {
        check(allowed.has(tool),'Unsupported connector method')
        check(!client.closed,'Connector disconnected')
        try {
          verifyPinnedBinary()
          await verifyConnectorAccount(client,expectedAccount)
          verifyPinnedBinary()
        } catch (e) {
          client.close(e?.code===CLIENT_DRIFT?'Connector identity mismatch':'Connector verification failed')
          throw e
        }
        const response=await client.request('mcpServer/tool/call',{threadId,server,tool,arguments:args})
        if(response?.isError||!response?.structuredContent){
          const msg=response?.content?.[0]?.text??''
          const kind=/429|RESOURCE_EXHAUSTED|[Rr]ate limit/.test(msg)?'rate-limited':
            /[Cc]onfirm|[Aa]pproval|[Aa]uthoriz|[Pp]ermission|401|403/.test(msg)?'permission required':'failed'
          throw Error(tool+' '+kind)
        }
        return response.structuredContent
      }
    }
  }catch(e){client.close();throw e}
}

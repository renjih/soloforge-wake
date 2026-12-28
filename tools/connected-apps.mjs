// One short-lived Codex app-server connection, without a model turn.
// Use only the account-authorized Workspace tools. Never answer login or consent prompts.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {privateEnv,inspectMember} from './membership.mjs'
import {requireThat as check} from '../src/research/files.mjs'

const allowed=new Set([
  'gmail.get_profile','gmail.search_emails','gmail.read_email','gmail.send_email',
  'google_drive.get_profile','google_drive.search','google_drive.get_file_metadata',
  'google_drive.get_document_text','google_drive.get_document','google_drive.create_file',
  'google_drive.batch_update_document','google_drive.fetch'
])
const executable=process.platform==='win32'?'codex.exe':'codex'
function rpc(cwd) {
  const child=spawn(executable,['app-server','--stdio','-c','forced_login_method="chatgpt"'],{
    windowsHide:true,env:privateEnv(),cwd,stdio:['pipe','pipe','ignore']
  })
  const reader=createInterface({input:child.stdout})
  const pending=new Map()
  let closed=false,id=0
  function close(reason='Connector disconnected') {
    if(closed)return
    closed=true
    for(const p of pending.values())p.reject(Error(reason))
    pending.clear()
    reader.close()
    child.stdin.end()
    child.kill()
  }
  const lost=()=>close()
  child.on('error',lost).on('exit',lost)
  child.stdin.on('error',lost)
  reader.on('close',lost)
  reader.on('line',line=>{
    let r
    try{r=JSON.parse(line)}catch{return close('Invalid connector response')}
    if(r.method){
      if(r.id!=null)close('Connector requires interactive approval')
      return
    }
    const p=pending.get(r.id)
    if(!p)return
    pending.delete(r.id)
    if(r.error)p.reject(Error('App server rejected '+p.method))
    else p.resolve(r.result)
  })
  function request(method,params) {
    if(closed)throw Error('Connector disconnected')
    const number=++id
    const timer=setTimeout(()=>close('Connector timeout'),60000)
    return new Promise((resolve,reject)=>{
      pending.set(number,{resolve,reject,method})
      child.stdin.write(JSON.stringify({id:number,method,params})+'\n')
    }).finally(()=>clearTimeout(timer))
  }
  return {request,close,get closed(){return closed},
    ready(){child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n')}}
}

// The tool allowlist belongs to the transport. Neither a prompt nor an incoming
// file selects a server, a tool or a Gmail recipient.
export async function connectedApps(cwd){
  check((await inspectMember({client:'codex'})).eligible,'ChatGPT login required')
  const client=rpc(cwd)
  try{
    await client.request('initialize',{clientInfo:{name:'soloforge_wake',version:'1.0.0'},
      capabilities:{experimentalApi:true}})
    client.ready()
    const {thread}=await client.request('thread/start',{cwd,ephemeral:true,sandbox:'read-only'})
    const threadId=thread.id,server='codex_apps'
    let cursor,tools
    do {
      const page=await client.request('mcpServerStatus/list',{threadId,cursor,detail:'toolsAndAuthOnly'})
      tools=page.data.find(x=>x.name===server)?.tools
      cursor=page.nextCursor
    }while(cursor&&!tools)
    check(tools&&[...allowed].every(name=>Object.hasOwn(tools,name)),'Missing Gmail or Drive connector')
    return {close:client.close,get closed(){return client.closed},
      async call(tool,args) {
        check(allowed.has(tool),'Unsupported connector method')
        const response=await client.request('mcpServer/tool/call',{threadId,server,tool,arguments:args})
        if(response?.isError||!response?.structuredContent){
          const msg=response?.content?.[0]?.text??''
          const kind=/429|RESOURCE_EXHAUSTED|[Rr]ate limit/.test(msg)?'rate-limited':
            /[Cc]onfirm|[Aa]pproval|[Aa]uthoriz|[Pp]ermission|401|403/.test(msg)?'permission required':'failed'
          throw Error(tool+' '+kind)
        }
        return response.structuredContent
      }}
  }catch(e){client.close();throw e}
}

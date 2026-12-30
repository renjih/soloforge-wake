import {execFile,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {promisify} from 'node:util'
import {requireThat as check} from '../src/research/files.mjs'

const exec=promisify(execFile)
const flags={windowsHide:true,encoding:'utf8',timeout:20000,maxBuffer:1024*1024}
const externalBilling=/^(?:CODEX_API_KEY|OPENAI_API_KEY|OPENAI_BASE_URL|GOOGLE_API_KEY|GEMINI_API_KEY|GOOGLE_GENAI_USE_VERTEXAI|GOOGLE_CLOUD_PROJECT|GOOGLE_APPLICATION_CREDENTIALS|ANTIGRAVITY_API_KEY|CLOUDSDK_CORE_PROJECT)$/i
export function privateEnv(env=process.env) {
  const allow=/^(?:PATH|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|HOMEDRIVE|HOMEPATH|HOME|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_ALL|XDG_CONFIG_HOME|XDG_RUNTIME_DIR|SHELL|PATHEXT|ComSpec|USERNAME|USER)$/i
  return Object.fromEntries(Object.entries(env).filter(([name])=>allow.test(name)))
}
const executable = name=>name+(process.platform==='win32'?'.exe':'')
export function verifyQuota(value, modelList, model) {
  check(value.status==='SUCCESS' && value.command?.name==='usage', 'Subscription quota unavailable')
  const groups=value.command.data?.groups
  const matches=groups?.filter(g=>/gemini/i.test(g.name))
  // The usage command does not always expose a model-to-bucket mapping.
  check(matches?.length && matches.every(group=>group.buckets?.length && group.buckets.every(b=>
    typeof b.remaining_fraction==='number' && b.remaining_fraction>0 && b.remaining_fraction<=1)),
    'Gemini quota missing or depleted')
  check(/^gemini-[a-z0-9-]+$/.test(model) &&
    modelList.split(/\r?\n/).some(line=>line.split(/\s+/)[0]===model), 'Pinned Gemini model unavailable')
}

export async function inspectMember({client,model}, env=process.env) {
  const variables=Object.keys(env).filter(k=>externalBilling.test(k) && env[k])
  if (variables.length) return {eligible:false,reason:'Unexpected billing or credentials in environment'}
  const options={...flags,env:privateEnv(env)}
  try {
    if (client==='codex') {
      const {stdout,stderr}=await exec(executable('codex'),['login','status'],options)
      check(/^Logged in using ChatGPT\s*$/im.test(stdout+'\n'+stderr) &&
        !/api key|not logged in/i.test(stdout+stderr), 'ChatGPT login not verified')
      return {eligible:true,client,source:'ChatGPT login status',executionVerified:false}
    }
    check(client==='agy','Unsupported client')
    const usage=await exec(executable('agy'),['usage','--json'],options)
    const models=await exec(executable('agy'),['models'],options)
    verifyQuota(JSON.parse(usage.stdout),models.stdout,model)
    return {eligible:true,client,model,source:'Gemini quota group and model listing',executionVerified:false}
  } catch (e) {
    // Child errors can contain account details. Only expose bounded diagnostics.
    return {eligible:false,client,reason:e.code==='ENOENT'?'Executable missing':
      /^(Gemini quota|ChatGPT login|Pinned Gemini|Subscription quota)/.test(e.message) ?
        e.message:'Client status unavailable'}
  }
}

export function checkCodexQuota(result) {
  const quota=result?.rateLimitsByLimitId?.codex??result?.rateLimits
  const plan=quota?.planType
  check(['free','go','plus','pro','prolite','team','business','enterprise','edu'].includes(plan) &&
    (!quota.limitId || quota.limitId==='codex') && quota.primary && !quota.rateLimitReachedType,
    'Included ChatGPT quota unavailable')
  const windows=[quota.primary,quota.secondary].filter(Boolean)
  check(windows.every(w=>Number.isFinite(w.usedPercent) && w.usedPercent>=0 && w.usedPercent<100),
    'ChatGPT quota missing or depleted')
}

// This stdio session issues the documented read request only. No thread,
// turn, credit redemption, authentication change or notification is created.
async function includedUsage(env) {
  const child=spawn(executable('codex'),['app-server','--stdio','-c','forced_login_method="chatgpt"'],
    {windowsHide:true,env:privateEnv(env),stdio:['pipe','pipe','ignore']})
  const timer=setTimeout(()=>child.kill(),flags.timeout)
  const lines=createInterface({input:child.stdout})
  child.on('error',()=>lines.close())
  child.stdin.on('error',()=>lines.close())
  const send=value=>child.stdin.write(JSON.stringify(value)+'\n')
  try {
    send({id:1,method:'initialize',params:{clientInfo:{name:'soloforge_status',version:'1.0.0'}}})
    for await (const line of lines) {
      const r=JSON.parse(line)
      if (!r.id) continue
      check(!r.error,'Quota read unavailable')
      if (r.id===1) {
        send({method:'initialized',params:{}})
        send({id:2,method:'account/rateLimits/read'})
      } else if (r.id===2) return checkCodexQuota(r.result)
    }
    throw Error('Missing quota result')
  } finally {
    clearTimeout(timer)
    lines.close()
    child.stdin.end()
    child.kill()
  }
}

export async function inspectReady(spec,env=process.env) {
  const result=await inspectMember(spec,env)
  if (!result.eligible || spec.client!=='codex') return result
  try {
    await includedUsage(env)
    return {...result,source:'ChatGPT login and available quota window'}
  } catch {
    return {eligible:false,client:spec.client,executionVerified:false,
      reason:'Included ChatGPT quota unavailable or exhausted'}
  }
}

export function commandFor({client,model},schemaFile,requestText) {
  check(!model || /^[a-z0-9.-]+$/.test(model),'Invalid model identifier')
  if (client==='codex') {
    const disabled=['shell_tool','apps','plugins','browser_use','browser_use_external','computer_use',
      'in_app_browser','multi_agent','unified_exec']
    return {file:executable('codex'),args:['exec','--json','--ephemeral','--ignore-user-config',
      '--sandbox','read-only','--skip-git-repo-check','--output-schema',schemaFile,
      '-c','forced_login_method="chatgpt"','-c','web_search="disabled"',
      ...disabled.flatMap(name=>['--disable',name]),
      ...(model ? ['--model',model] : []),'-'],stdin:requestText}
  }
  check(client==='agy' && /^gemini-[a-z0-9-]+$/.test(model),'Select an exact Gemini model')
  const settings={useG1Credits:false,permissions:{deny:[
    'command(*)','read_file(*)','write_file(*)','read_url(*)','mcp(*)']}}
  return {file:executable('agy'),args:['--input-format','stream-json','--output-format','stream-json',
    '--no-server','--disable-slash-commands','--mode','plan','--sandbox','--model',model,
    '--settings',JSON.stringify(settings),'--json-schema',schemaFile],
    stdin:JSON.stringify({event:'user',message:{content:requestText}})+'\n'}
}

// Parse only terminal outputs. Streamed prose, tools and authentication cards do not count.
export function finalEvent(client, text) {
  const lines=text.split(/\r?\n/).filter(x=>x.trim())
  let id, message, finished=false, started=false, final=false, unphased=0
  for (const line of lines) {
    if (finished) return null
    let e
    try {e=JSON.parse(line)} catch {return null}
    if (!e || typeof e!=='object') return null
    if (client==='codex') {
      if (e.type==='thread.started' && (id || started)) return null
      if (e.type==='thread.started') id=e.thread_id
      if (e.type==='turn.started') {
        if (started || message) return null
        started=true
      }
      if (e.type==='item.completed' && e.item?.type==='agent_message') {
        const {phase,text}=e.item
        if (phase && phase!=='final_answer') continue
        if (!started) return null
        // A single legacy message is usable only if no explicit final was emitted.
        if (phase==='final_answer') {
          if (final) return null
          final=true
          message=text
        } else if (!final) {
          unphased++
          message=unphased===1?text:undefined
        }
      }
      if (e.type==='turn.failed') return null
      if (e.type==='turn.completed') finished=true
    } else if ((client==='agy' || client==='agy-web') && e.event==='result') {
      const r=e.result
      if (r?.status!=='SUCCESS') return null
      id=r.conversation_id
      // The display buffer may include multiple drafts. Never splice or extract
      // fragments. The normal envelope parser handles a malformed raw final.
      if (r.structured_output!=null) {
        if (typeof r.structured_output!=='object' || Array.isArray(r.structured_output)) return null
        message=JSON.stringify(r.structured_output)
      } else message=r.response
      finished=true
    }
  }
  return finished && typeof id==='string' && /^[A-Za-z0-9_.-]{1,256}$/.test(id) &&
    typeof message==='string' && message.trim() ? {id,raw:message} : null
}

// Only a closed, exclusively bound client stream can prove a failed turn.
// An empty reply, a timeout or a search miss cannot establish non-execution.
export function terminalFailure(client,text,exit,diagnostic) {
  if (!text.trim()) return exit===2 && /^(?:error: )?(?:unsupported option|unexpected argument|unknown flag)\b/i
    .test(diagnostic.trim()) ? 'not-started':null
  let events
  try {events=text.trim().split(/\r?\n/).map(line=>JSON.parse(line))} catch {return null}
  const last=events.at(-1)
  if (client==='codex' && last?.type==='turn.failed' &&
      !events.some(e=>e?.type==='turn.completed')) {
    if (events.every(e=>['thread.started','error','turn.failed'].includes(e?.type)))
      return 'not-started'
    return 'failed'
  }
  if (client==='agy' && last?.event==='result' && last.result?.status==='ERROR' &&
      events.filter(e=>e?.event==='result').length===1) {
    const r=last.result
    if (r.num_turns===0 && r.usage?.total_tokens===0 && !r.response &&
        events.every(e=>['init','result','error'].includes(e?.event))) return 'not-started'
    return 'failed'
  }
  return null
}

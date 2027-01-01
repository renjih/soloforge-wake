import {isAbsolute,join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,rmdir} from 'node:fs/promises'
import {check,messageText,parse,sameSession,sessionId} from './shared.mjs'
import {processClient} from './process.mjs'
import {codex} from './codex.mjs'

async function gemini({client,session,text,model}) {
  const login = await client.run(['login','--status'])
  check(/Signed in as .* \(Google OAuth\)\./.test(login), 'Existing Google login required')
  const usage = parse(await client.run(['usage','--json']))
  const groups = usage?.command?.data?.groups
  const quotas = Array.isArray(groups) && groups.filter(x => /gemini/i.test(x?.name))
  check(usage.status === 'SUCCESS' && usage.command.name === 'usage' && quotas?.length &&
    quotas.every(q => Array.isArray(q.buckets) && q.buckets.length && q.buckets.every(b =>
      Number.isFinite(b.remaining_fraction) && b.remaining_fraction > 0 && b.remaining_fraction <= 1)),
    'Included Gemini quota unavailable')
  const models = await client.run(['models'])
  check(models.split(/\s+/).includes(model), 'Gemini model unavailable')
  const settings = {useG1Credits:false,permissions:{deny:[
    'command(*)','read_file(*)','write_file(*)','read_url(*)','mcp(*)']}}
  const output = await client.run(['--input-format','stream-json','--output-format','stream-json',
    '--mode','plan','--sandbox','--no-server','--disable-slash-commands','--model',model,
    '--settings',JSON.stringify(settings),...(session ? ['--conversation',session] : [])],
    JSON.stringify({event:'user',message:{content:text}})+'\n')
  const results = output.split(/\r?\n/).filter(Boolean).map(parse).filter(x => x.event === 'result')
  check(results.length === 1 && results[0].result?.status === 'SUCCESS','Missing or failed Gemini result')
  const r = results[0].result
  return {session:r.conversation_id,text:r.response}
}

async function claude({client,session,text,model}) {
  const auth = parse(await client.run(['auth','status','--json']))
  check(auth?.loggedIn === true && auth.authMethod === 'claude.ai' &&
    ['pro','max','team','enterprise'].includes(auth.subscriptionType),'Existing Claude subscription required')
  const output = await client.run(['-p','--output-format','json','--tools','',
    '--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--disable-slash-commands',
    ...(model ? ['--model',model] : []),...(session ? ['--resume',session] : [])],text)
  const r = parse(output)
  check(r?.type === 'result' && r.subtype === 'success' && r.is_error === false,'Claude turn failed')
  return {session:r.session_id,text:r.result}
}

const providers = {codex,gemini,claude}
const billing = /^(?:CODEX_API_KEY|OPENAI_(?:API_KEY|BASE_URL)|GOOGLE_(?:API_KEY|GENAI_USE_VERTEXAI|CLOUD_PROJECT|APPLICATION_CREDENTIALS)|CLOUDSDK_CORE_PROJECT|GEMINI_API_KEY|ANTIGRAVITY_API_KEY|ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_(?:USE_.+|OAUTH_TOKEN))$/i

// Explicitly create one conversation or bind one exact session, never --last.
// A single endpoint accepts one turn at a time and refuses overlapping calls.
export function local({provider,session,create=false,model,executable,timeoutMs=120000},
    makeClient=processClient) {
  check(typeof provider === 'string' && Object.hasOwn(providers,provider),'Unsupported client')
  check(create === true ? session === undefined : create === false && sessionId(session),
    'Choose either create or session')
  check(model === undefined || typeof model === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(model),
    'Invalid model name')
  if (provider === 'gemini') check(/^gemini-[a-z0-9-]+$/.test(model),'Specify an exact Gemini model')
  check(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2147483647,'Invalid timeout')
  check(executable === undefined || isAbsolute(executable),'Specify the absolute client path')
  const name = provider === 'gemini' ? 'agy' : provider
  const exe = executable ?? name + (process.platform === 'win32' ? '.exe' : '')
  let busy = false
  return {
    provider, get session() {return session},
    async turn(text,files) {
      messageText(text,files)
      check(!busy,'Session is busy')
      check(!Object.keys(process.env).some(k => billing.test(k) && process.env[k]),
        'External billing configuration detected')
      busy = true
      let cwd
      try {
        cwd = await mkdtemp(join(tmpdir(),'wake-'))
        const client = makeClient(exe,cwd,timeoutMs)
        const result = await providers[provider]({client,cwd,model,session,text})
        sameSession(result.session,session)
        messageText(result.text)
        session = result.session
        return {provider,session,text:result.text}
      } finally {
        busy = false
        if (cwd) await rmdir(cwd).catch(() => {})
      }
    }
  }
}

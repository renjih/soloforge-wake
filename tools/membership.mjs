import {execFile,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {promisify} from 'node:util'
import {requireThat as check} from '../src/research/files.mjs'
import {
  CLIENT_DRIFT,
  MODEL_UNAVAILABLE,
  assertDispatchPin,
  checkAgyModel,
  checkCodexModel,
  clientDriftError,
  comparePinObservations,
  hasClientPin,
  isSha256,
  modelUnavailableError,
  parseAgyLoginStatus,
  parseCodexAccount,
  parseCodexCatalog,
  parseVersionOutput,
  privateEnv,
  resolveClient,
  validatePinObject,
  verifyClientFile
} from './client-pin.mjs'
import {clientEvidence,finalEvent,hasModelConflict,terminalFailure} from './client-failure.mjs'

export {
  CLIENT_DRIFT,
  MODEL_UNAVAILABLE,
  assertDispatchPin,
  checkCodexModel,
  clientDriftError,
  clientEvidence,
  comparePinObservations,
  finalEvent,
  hasClientPin,
  hasModelConflict,
  modelUnavailableError,
  privateEnv,
  resolveClient,
  terminalFailure,
  validatePinObject
}

const exec=promisify(execFile)
const flags={shell:false,windowsHide:true,encoding:'utf8',timeout:20000,maxBuffer:1024*1024}
const MAX_MODEL_PAGES=20
const MAX_MODELS=5000
const externalBilling=/^(?:CODEX_API_KEY|OPENAI_API_KEY|OPENAI_BASE_URL|GOOGLE_API_KEY|GEMINI_API_KEY|GOOGLE_GENAI_USE_VERTEXAI|GOOGLE_CLOUD_PROJECT|GOOGLE_APPLICATION_CREDENTIALS|ANTIGRAVITY_API_KEY|CLOUDSDK_CORE_PROJECT)$/i

export function hasExternalBillingEnv(env=process.env) {
  return Object.keys(env??{}).some(k=>externalBilling.test(k) && env[k])
}

const executable = name=>name+(process.platform==='win32'?'.exe':'')

function verifyAgyQuota(value) {
  check(Boolean(value) && typeof value==='object' && !Array.isArray(value) &&
    value.status==='SUCCESS' && value.command?.name==='usage', 'Subscription quota unavailable')
  const groups=value.command.data?.groups
  const matches=Array.isArray(groups) ? groups.filter(g=>typeof g?.name==='string' && /gemini/i.test(g.name)) : []
  // The usage command does not always expose a model-to-bucket mapping.
  check(matches.length && matches.every(group=>Array.isArray(group?.buckets) && group.buckets.length &&
    group.buckets.every(b=>typeof b?.remaining_fraction==='number' && Number.isFinite(b.remaining_fraction) &&
      b.remaining_fraction>0 && b.remaining_fraction<=1)),
    'Gemini quota missing or depleted')
}

export function verifyQuota(value, modelList, model) {
  verifyAgyQuota(value)
  checkAgyModel(modelList, model)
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

function safeProbeExec(probes) {
  return typeof probes?.execFile==='function' ? probes.execFile : (file,args,options)=>exec(file,args,options)
}

function safeProbeSpawn(probes) {
  return typeof probes?.spawn==='function' ? probes.spawn : spawn
}

async function runVerifiedExec(resolved, args, options, runExec) {
  verifyClientFile(resolved.file, resolved.sha256)
  return await runExec(resolved.file, args, options)
}

async function queryClientVersion(resolved, options, runExec) {
  verifyClientFile(resolved.file, resolved.sha256)
  try {
    const out=await runExec(resolved.file, ['--version'], options)
    return parseVersionOutput(out?.stdout??'', out?.stderr??'')
  } catch (e) {
    if (e?.code===CLIENT_DRIFT) throw e
    return {version:'unknown',evidence:'unsupported'}
  }
}

function isRpcAuthError(err) {
  return err?.rpcCode===401 || err?.rpcCode===403 ||
    /unauth|not logged in|login required|api.?key/i.test(String(err?.rpcMessage??''))
}

function rpcError(err) {
  const out=new Error('Preflight RPC rejected')
  out.rpcCode=err?.code
  out.rpcMessage=typeof err?.message==='string'?err.message:''
  return out
}

// Serial stdio JSON-RPC session issuing documented read-only requests only.
// Listener is installed before sending initialize to avoid racing fast replies.
async function codexStdioPreflight(resolved, env, runSpawn) {
  verifyClientFile(resolved.file, resolved.sha256)
  const child=runSpawn(resolved.file,['app-server','-c','forced_login_method="chatgpt"'],
    {shell:false,windowsHide:true,env:privateEnv(env),stdio:['pipe','pipe','ignore']})
  const lines=createInterface({input:child.stdout})
  let closed=false, nextId=0, inflight=null

  function fail(message) {
    if (closed) return
    closed=true
    const pending=inflight
    inflight=null
    if (pending) pending.reject(new Error(message))
    lines.close()
    try {child.stdin.end()} catch {}
    try {child.kill()} catch {}
  }

  const timer=setTimeout(()=>fail('Included ChatGPT quota unavailable or exhausted'),flags.timeout)
  child.on('error',()=>fail('Included ChatGPT quota unavailable or exhausted'))
  child.on('exit',()=>fail('Included ChatGPT quota unavailable or exhausted'))
  child.on('close',()=>fail('Included ChatGPT quota unavailable or exhausted'))
  child.stdin.on('error',()=>fail('Included ChatGPT quota unavailable or exhausted'))
  lines.on('close',()=>fail('Included ChatGPT quota unavailable or exhausted'))

  lines.on('line',line=>{
    let r
    try {r=JSON.parse(line)} catch {return fail('Invalid preflight response')}
    if (!r || typeof r!=='object' || Array.isArray(r)) return fail('Invalid preflight response')
    if (r.method && r.id!=null) return fail('Preflight requires interactive approval')
    if (r.id==null) return
    if (!inflight || r.id!==inflight.id) return fail('Invalid preflight response')
    const pending=inflight
    inflight=null
    if (r.error) pending.reject(rpcError(r.error))
    else pending.resolve(r.result)
  })

  function request(method,params) {
    if (closed) return Promise.reject(new Error('Included ChatGPT quota unavailable or exhausted'))
    const id=++nextId
    return new Promise((resolve,reject)=>{
      inflight={id,resolve,reject}
      const payload=params===undefined ? {id,method} : {id,method,params}
      child.stdin.write(JSON.stringify(payload)+'\n')
    })
  }

  try {
    try {
      await request('initialize',{clientInfo:{name:'soloforge_status',version:'1.0.0'}})
    } catch (e) {
      throw new Error(e?.message==='Preflight requires interactive approval'
        ? e.message : 'Included ChatGPT quota unavailable or exhausted')
    }
    child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\n')

    let quotaResult
    try {
      quotaResult=await request('account/rateLimits/read')
      checkCodexQuota(quotaResult)
    } catch {
      throw new Error('Included ChatGPT quota unavailable or exhausted')
    }

    let accountResult
    try {
      accountResult=await request('account/read',{refreshToken:false})
    } catch (e) {
      if (isRpcAuthError(e)) throw new Error('ChatGPT login not verified')
      throw new Error('ChatGPT account status temporarily unavailable')
    }
    const parsedAccount=parseCodexAccount(accountResult)
    if (parsedAccount.status==='unauthenticated' || parsedAccount.status==='forbidden-auth') {
      throw new Error('ChatGPT login not verified')
    }

    const catalogItems=[]
    const seenCursors=new Set()
    let cursor=null, pages=0
    do {
      if (++pages>MAX_MODEL_PAGES) throw new Error('Codex model catalog temporarily unavailable')
      let page
      try {
        page=await request('model/list',cursor ? {cursor} : {})
      } catch {
        throw new Error('Codex model catalog temporarily unavailable')
      }
      if (!page || typeof page!=='object' || !Array.isArray(page.data) ||
          catalogItems.length+page.data.length>MAX_MODELS) {
        throw new Error('Codex model catalog temporarily unavailable')
      }
      catalogItems.push(...page.data)
      const hasCamel=page.nextCursor!==undefined && page.nextCursor!==null
      const hasSnake=page.next_cursor!==undefined && page.next_cursor!==null
      if ((hasCamel && (typeof page.nextCursor!=='string' || !page.nextCursor.trim())) ||
          (hasSnake && (typeof page.next_cursor!=='string' || !page.next_cursor.trim())) ||
          (hasCamel && hasSnake && page.nextCursor!==page.next_cursor)) {
        throw new Error('Codex model catalog temporarily unavailable')
      }
      cursor=hasCamel ? page.nextCursor : (hasSnake ? page.next_cursor : null)
      if (cursor!==null) {
        if (seenCursors.has(cursor)) {
          throw new Error('Codex model catalog temporarily unavailable')
        }
        seenCursors.add(cursor)
      }
    } while (cursor)

    return {
      accountDigest:parsedAccount.digest,
      accountEvidence:parsedAccount.status==='verified'?'account/read':'missing',
      catalog:{data:catalogItems}
    }
  } finally {
    clearTimeout(timer)
    closed=true
    inflight=null
    lines.close()
    try {child.stdin.end()} catch {}
    try {child.kill()} catch {}
  }
}

function failureResult(client, e) {
  if (e?.code===CLIENT_DRIFT) {
    return {eligible:false,client,code:CLIENT_DRIFT,executionVerified:false,reason:e.message}
  }
  if (e?.code===MODEL_UNAVAILABLE) {
    return {eligible:false,client,code:MODEL_UNAVAILABLE,executionVerified:false,reason:e.message}
  }
  if (e?.code==='ENOENT') {
    return {eligible:false,client,executionVerified:false,reason:'Executable missing'}
  }
  const safe=/^(?:AGY account|AGY login|AGY model catalog|Gemini quota|ChatGPT login|ChatGPT account|Pinned Gemini|Subscription quota|Included ChatGPT|Codex model catalog|Preflight requires|Unsupported client)/.test(e?.message??'')
  return {eligible:false,client,executionVerified:false,reason:safe?e.message:'Client status unavailable'}
}

export async function inspectMember(spec, env=process.env, probes={}) {
  const client=spec?.client
  if (hasExternalBillingEnv(env)) {
    return {eligible:false,client,executionVerified:false,reason:'Unexpected billing or credentials in environment'}
  }
  if (client!=='codex' && client!=='agy') {
    return {eligible:false,client,executionVerified:false,reason:'Unsupported client'}
  }
  const options={...flags,env:privateEnv(env)}
  const runExec=safeProbeExec(probes)
  try {
    const resolved=resolveClient(spec,env)
    if (client==='codex') {
      // resolveClient just verified the executable in this same synchronous turn.
      const {stdout,stderr}=await runExec(resolved.file,['login','status'],options)
      check(/^Logged in using ChatGPT\s*$/im.test(stdout+'\n'+stderr) &&
        !/api key|not logged in/i.test(stdout+stderr), 'ChatGPT login not verified')
      return {eligible:true,client,source:'ChatGPT login status',executionVerified:false}
    }
    const prior=spec.pin ? validatePinObject(spec.pin,'agy') : null
    const hasExplicitModel=spec.model!==undefined && spec.model!==null
    const targetModel=hasExplicitModel ? spec.model : prior?.effectiveModel
    if (prior && hasExplicitModel && spec.model!==prior.effectiveModel) {
      throw clientDriftError('Requested model differs from pinned client binding')
    }
    if (typeof targetModel!=='string' || !/^gemini-[a-z0-9-]+$/.test(targetModel)) {
      throw modelUnavailableError('Pinned Gemini model unavailable')
    }

    let loginOut
    try {
      // resolveClient just verified the executable in this same synchronous turn.
      loginOut=await runExec(resolved.file,['login','--status'],options)
    } catch (e) {
      if (e?.code===CLIENT_DRIFT) throw e
      throw new Error('AGY login not verified')
    }
    const parsedLogin=parseAgyLoginStatus(loginOut?.stdout??'',loginOut?.stderr??'')
    if (parsedLogin.status!=='verified' || !isSha256(parsedLogin.digest)) {
      throw new Error('AGY login not verified')
    }

    const versionInfo=await queryClientVersion(resolved,options,runExec)
    const observedPin={
      client:'agy',
      file:resolved.file,
      sha256:resolved.sha256,
      source:resolved.source,
      version:versionInfo.version,
      mode:'explicit',
      requestedModel:targetModel,
      catalogDefault:'unknown',
      effectiveModel:targetModel,
      serviceModel:'unknown',
      accountDigest:parsedLogin.digest,
      evidence:{
        binary:resolved.source,
        version:versionInfo.evidence,
        account:'login-status',
        catalog:'models-list',
        quota:'usage'
      }
    }

    // Check identity/binary/version/model binding before quota and catalog so
    // account or binary drift is never misclassified as model-unavailable.
    if (prior) {
      comparePinObservations(prior,observedPin)
    }

    let usageData
    try {
      const usage=await runVerifiedExec(resolved,['usage','--json'],options,runExec)
      usageData=JSON.parse(usage?.stdout??'')
    } catch (e) {
      if (e?.code===CLIENT_DRIFT) throw e
      throw new Error('Subscription quota unavailable')
    }
    verifyAgyQuota(usageData)

    let modelsOut
    try {
      modelsOut=await runVerifiedExec(resolved,['models'],options,runExec)
    } catch (e) {
      if (e?.code===CLIENT_DRIFT) throw e
      throw new Error('AGY model catalog temporarily unavailable')
    }
    checkAgyModel(modelsOut?.stdout??'',targetModel,modelsOut?.stderr??'')

    const pin=prior ? {...prior,evidence:observedPin.evidence} : observedPin
    return {
      eligible:true,
      client:'agy',
      model:pin.effectiveModel,
      source:'AGY Google OAuth login and available quota',
      executionVerified:false,
      pin
    }
  } catch (e) {
    // Child errors can contain account details. Only expose bounded diagnostics.
    return failureResult(client,e)
  }
}

export async function inspectReady(spec, env=process.env, probes={}) {
  const client=spec?.client
  if (client!=='codex') return inspectMember(spec,env,probes)
  if (hasExternalBillingEnv(env)) {
    return {eligible:false,client,executionVerified:false,reason:'Unexpected billing or credentials in environment'}
  }
  const options={...flags,env:privateEnv(env)}
  const runExec=safeProbeExec(probes)
  const runSpawn=safeProbeSpawn(probes)
  try {
    const resolved=resolveClient(spec,env)
    // resolveClient just verified the executable in this same synchronous turn.
    const {stdout,stderr}=await runExec(resolved.file,['login','status'],options)
    check(/^Logged in using ChatGPT\s*$/im.test(stdout+'\n'+stderr) &&
      !/api key|not logged in/i.test(stdout+stderr), 'ChatGPT login not verified')
    const versionInfo=await queryClientVersion(resolved,options,runExec)
    const preflight=await codexStdioPreflight(resolved,env,runSpawn)
    let parsedCatalog
    try {parsedCatalog=parseCodexCatalog(preflight.catalog)} catch {
      throw new Error('Codex model catalog temporarily unavailable')
    }
    const hasExplicitModel=spec.model!==undefined && spec.model!==null
    const mode=hasExplicitModel?'explicit':'catalog-default'
    const requestedModel=hasExplicitModel?spec.model:'unknown'
    const catalogDefault=parsedCatalog.defaultModel
    const effectiveModel=hasExplicitModel?spec.model:catalogDefault
    const observedPin={
      client:'codex',
      file:resolved.file,
      sha256:resolved.sha256,
      source:resolved.source,
      version:versionInfo.version,
      mode,
      requestedModel,
      catalogDefault,
      effectiveModel,
      serviceModel:'unknown',
      accountDigest:preflight.accountDigest,
      evidence:{
        binary:resolved.source,
        version:versionInfo.evidence,
        account:preflight.accountEvidence,
        catalog:'model/list',
        catalogDefault:parsedCatalog.defaultEvidence,
        quota:'account/rateLimits/read'
      }
    }

    let pin=observedPin
    if (spec.pin) {
      const prior=validatePinObject(spec.pin,'codex')
      const base={client:'codex',file:observedPin.file,sha256:observedPin.sha256,
        version:observedPin.version,mode:observedPin.mode,requestedModel:observedPin.requestedModel}
      // Check binary/version/mode/requestedModel before account/catalog so drift is not masked.
      comparePinObservations(prior,base)
      // Unknown account evidence during a transient probe must never fabricate
      // permanent client-drift or replace the prior positive identity.
      if (!isSha256(preflight.accountDigest)) {
        throw new Error('ChatGPT account identity unavailable')
      }
      comparePinObservations(prior,{...base,accountDigest:observedPin.accountDigest})
      checkCodexModel(preflight.catalog,prior.effectiveModel)
      if (prior.mode==='catalog-default' && parsedCatalog.defaultEvidence!=='unique-default') {
        throw new Error('Codex model catalog temporarily unavailable')
      }
      comparePinObservations(prior,observedPin)
      pin={...prior,evidence:observedPin.evidence}
    } else {
      if (!isSha256(preflight.accountDigest)) {
        throw new Error('ChatGPT account identity unavailable')
      }
      if (hasExplicitModel) {
        checkCodexModel(preflight.catalog,spec.model)
      } else if (parsedCatalog.defaultEvidence!=='unique-default') {
        throw new Error('Codex model catalog temporarily unavailable')
      }
    }

    return {
      eligible:true,
      client:'codex',
      model:pin.effectiveModel,
      source:'ChatGPT login and available quota window',
      executionVerified:false,
      pin
    }
  } catch (e) {
    return failureResult(client,e)
  }
}

export function commandFor(spec, schemaFile, requestText, options={}) {
  const {client,model}=spec
  const env=options?.env??process.env
  const requirePin=options?.requirePin===true
  let file
  let effectiveModel=model??null

  if (requirePin) {
    const verified=assertDispatchPin(spec,env)
    file=verified.file
    effectiveModel=verified.effectiveModel
  } else if (hasClientPin(spec)) {
    const resolved=resolveClient(spec,env)
    file=resolved.file
    if (spec.pin) {
      const pin=validatePinObject(spec.pin,client)
      if (model!==undefined && model!==null) {
        if (pin.effectiveModel!==model || pin.requestedModel!==model) {
          throw clientDriftError('Requested model differs from pinned client binding')
        }
        effectiveModel=model
      } else {
        effectiveModel=pin.effectiveModel
      }
    }
  } else {
    file=executable(client)
  }

  check(!effectiveModel || /^[a-zA-Z0-9._-]+$/.test(effectiveModel),'Invalid model identifier')
  if (client==='codex') {
    const disabled=['shell_tool','apps','plugins','browser_use','browser_use_external','computer_use',
      'in_app_browser','multi_agent','unified_exec']
    return {file,args:['exec','--json','--ephemeral','--ignore-user-config',
      '--sandbox','read-only','--skip-git-repo-check','--output-schema',schemaFile,
      '-c','forced_login_method="chatgpt"','-c','web_search="disabled"',
      ...disabled.flatMap(name=>['--disable',name]),
      ...(effectiveModel ? ['--model',effectiveModel] : []),'-'],stdin:requestText}
  }
  check(client==='agy' && /^gemini-[a-z0-9-]+$/.test(effectiveModel),'Select an exact Gemini model')
  const settings={useG1Credits:false,permissions:{deny:[
    'command(*)','read_file(*)','write_file(*)','read_url(*)','mcp(*)']}}
  return {file,args:['--input-format','stream-json','--output-format','stream-json',
    '--no-server','--disable-slash-commands','--mode','plan','--sandbox','--model',effectiveModel,
    '--settings',JSON.stringify(settings),'--json-schema',schemaFile],
    stdin:JSON.stringify({event:'user',message:{content:requestText}})+'\n'}
}

// Read-only diagnosis from two scoped MCP status snapshots and a task snapshot.
// Never invoke an agent or use a subscription watermark as an acknowledgement.
import {millis} from '../shared/time.mjs'
import {agentNames} from '../identity/pair.mjs'

// The task listing exposes instructions but no per-job subscription mapping.
// A candidate overlap must stop dispatch, even when the connector shows one filter.
export function checkBinding({agents,baseline,current,jobBefore,jobs,complete,verifiedOwners=[]}){
  const pair=agentNames(agents)
  if(complete!==true||!Array.isArray(jobs)||!jobBefore?.thread_id||!jobBefore?.id||
     !jobBefore.prompt||jobBefore.is_enabled!==true||jobBefore.timing_mode!=='condition_watch')
    throw Error('Incomplete inventory')
  const prior=activeRoute(baseline,pair),next=activeRoute(current,pair)
  const hits=jobs.filter(x=>x?.id===jobBefore.id)
  const job=hits[0]
  const taskMatched=hits.length===1&&job.thread_id===jobBefore.thread_id&&job.prompt===jobBefore.prompt&&
    job.timing_mode==='condition_watch'&&job.is_enabled===true&&job.schedule===jobBefore.schedule
  const relayTask=j=>typeof j?.prompt==='string'&&j.prompt.includes('relay.message')
  const candidate=j=>relayTask(j)&&j.prompt.includes(pair.gemini)
  // Independent per-thread ownership evidence, never extracted from prompts.
  if(!Array.isArray(verifiedOwners)||!verifiedOwners.every(v=>v?.authenticated===true&&
    typeof v.task==='string'&&v.task&&typeof v.thread==='string'&&v.thread&&
    typeof v.agent==='string'&&v.agent.trim()===v.agent&&v.agent&&
    jobs.filter(j=>j.id===v.task&&j.thread_id===v.thread).length===1&&
    verifiedOwners.filter(w=>w.task===v.task||w.thread===v.thread).length===1))
    throw Error('Ambiguous ownership evidence')
  const owner=j=>verifiedOwners.find(v=>v.task===j.id&&v.thread===j.thread_id)?.agent
  const other=jobs.filter(x=>x?.id!==jobBefore.id&&x?.is_enabled===true&&
    x.timing_mode==='condition_watch'&&(owner(x)?
      owner(x).toLowerCase()===pair.chatgpt.toLowerCase():relayTask(x)))
  const changed=prior.id!==next.id
  const flags=[]
  if(!taskMatched||!candidate(job)||(owner(job)&&owner(job)!==pair.chatgpt))flags.push('TASK_MISMATCH')
  if(changed)flags.push('SUBSCRIPTION_CHANGED')
  if(other.length)flags.push('POSSIBLE_SHARED_PEER')
  if(next.last_error||next.pending_deliveries)flags.push('DELIVERY_UNRESOLVED')
  return {decision:flags.length?'HOLD':'VERIFY_BINDING',flags,otherCandidates:other.length,
    taskMatched,providerBindingVerified:false,automaticRetry:false}
}
export function activeRoute(s,agents){
  const pair=agentNames(agents)
  const a=s?.subscriptions
  if(!Array.isArray(a)||!a.length||s.connector?.filtered_subscriptions!==1||
    s.connector?.active_subscriptions!==0||s.settings?.delivery_paused!==false||
    s.settings?.allowed_senders?.length!==1||s.settings.allowed_senders[0]!==pair.gemini)
    throw Error('Ambiguous route')
  let active
  const ids=new Set()
  for(const x of a){
    if(typeof x?.id!=='string'||!x.id.trim()||ids.has(x.id)||x.event!=='relay.message'||x.agent!==pair.chatgpt||
      x.arguments?.from!==pair.gemini||Object.keys(x.arguments).length!==1||
      !Number.isSafeInteger(x.pending_deliveries)||x.pending_deliveries<0)
      throw Error('Invalid subscription')
    ids.add(x.id)
    if(x.active===false&&x.status==='superseded'&&x.pending_deliveries===0)continue
    if(active||x.active!==true||(x.status!==undefined&&x.status!=='active'))throw Error('Ambiguous route')
    active=x
  }
  if(!active)throw Error('No active route')
  return active
}
export function diagnose({agents,baseline,current,jobBefore,jobAfter,resultAt}){
  const a=activeRoute(baseline,agents),b=activeRoute(current,agents)
  if(a.id!==b.id||!jobBefore?.id||jobBefore.id!==jobAfter?.id||
    !jobBefore.thread_id||jobBefore.thread_id!==jobAfter.thread_id||
    jobAfter.is_enabled!==true||jobAfter.timing_mode!=='condition_watch')
    throw Error('Route changed')
  const t=millis(resultAt)
  function advancement(prior,latest){
    if(latest==null)return null
    const end=millis(latest)
    if(end<t||(prior!=null&&end<=millis(prior)))return null
    return (end-t)/1000
  }
  const delivery=advancement(a.last_delivery_at,b.last_delivery_at)
  const run=advancement(jobBefore.last_run_time,jobAfter.last_run_time)
  return {pending:b.pending_deliveries,reportedError:b.last_error!=null,
    resultToSubscriptionUpdateSeconds:delivery,resultToTaskRunSeconds:run,
    subscriptionToTaskSeconds:delivery!==null&&run!==null&&run>=delivery?
      Number((run-delivery).toFixed(3)):null,
    eventAttribution:null,acceptedAt:null,unattended:null}
}

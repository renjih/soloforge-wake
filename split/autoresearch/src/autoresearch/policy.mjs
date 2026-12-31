// AutoResearch owns the contents of each turn and the decision to advance.
// Wake handles exclusive delivery, identity, storage and time. No project-specific prompts.
import {requireEvidence as requireThat, jsonHash} from '../../../wake/files.mjs'

export const programReply='The cited implementation needs a response. Correct source/main.js or, if the code is justified, include a separate new rebuttal.md beside report.md with a checkable defense. A report edit alone does not address this objection.'
const actors = {plan: 'host', answer: 'peer', review: 'host', reverse: 'peer', decide: 'host'}
const roles={hostCheck:'host',peerCheck:'peer',...actors}
const startsWork=stage=>['hostCheck','peerCheck','plan','answer'].includes(stage)
const independent = ['method', 'conclusion', 'limitations']
const review = ['comparison', 'counterexample', 'reproduction', 'verdict']
const required = {
  plan: ['question', 'hypothesis', 'baseline', 'prediction', 'control', 'boundary', ...independent],
  answer: independent, review, reverse: review, decide: ['verdict', 'reason', 'nextDirection']
}
// Reuse the stage schema when a reviewer names a disputed submission field.
export const submissionFields = stage => [...required[stage]]
const directions = {
  plan: 'Design a new discriminating experiment. Supply the complete blind question, public controls and inputs. Independently solve it before sharing. Keep all conclusions, output data and working files outside question/.',
  answer: 'Solve the full blind task independently. Include derivation, controls, counterexamples, executable source and the complete input and output data for reproduction. Identify limits. No length limit.',
  review: 'Reproduce the peer findings independently. Compare against the sealed host solution. Check counterexamples and the first divergent result. Document the complete comparison and evidence.',
  reverse: 'Independently check the host solution and forward review against your original work. Verify all files, reproduce the checks and report unresolved differences.',
  decide: 'Evaluate both reviews and both independent results. Resolve evidence conflicts. Reject unsupported claims and shortcuts. Choose the next substantive direction only after acceptance.'
}
const solution = ['solution/report', 'solution/source/', 'solution/data/', 'solution/log/']
const checks = ['review/report', 'review/source/', 'review/log/']
const packages = {
  plan: ['question/task', ...solution], answer: solution, review: checks, reverse: checks,
  decide: ['decision/report']
}
const routeFields = ['goals', 'evidence', 'counterexamples', 'retain', 'discard', 'nextExperiment']
const routeDue = (stage, n) => n % 5 === 0 && ['reverse','decide'].includes(stage)
const offset=state=>state.history?.accepted.length??0
const projectRows=state=>state.history?[...state.history.accepted,
  ...state.accepted.map(r=>({...r,n:r.n+offset(state)}))]:state.accepted

// Carry forward only accepted research and route decisions. A new grant
// never inherits an offer, an open job, private cases or delivery authority.
export function projectHistory(s){
  const w=s.work
  return {project:s.project,run:s.run,accepted:projectRows(w),
    routes:[...(w.history?.routes??[]),...w.routes.map(r=>({...r,n:r.n+offset(w)}))]}
}
const hasText = x => typeof x === 'string' && !!x.trim()
const normalized=x=>x.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ')
// Replacing decimal literals detects a reissued template with a changed
// number. Scientific novelty still requires independent judgment.
export const questionPattern=x=>jsonHash(normalized(x).replace(/\p{Nd}+(?:[.,]\p{Nd}+)?(?:e[+-]?\p{Nd}+)?/gu,'#'))
const experimentPattern=data=>data.verification?.taskPattern &&
  jsonHash([data.verification.taskPattern,...['hypothesis','control','method'].map(k=>questionPattern(data[k]))])
export const onHold=data=>hasText(data?.hold)
const subset = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj[k]]))
const prefix = (label, files) => files.map(f => ({...f, name: label + '/' + f.name}))
const design=record=>({
  publicFields:subset(record.data,required.plan.filter(k=>!independent.includes(k))),
  files:record.files.filter(f=>f.name.startsWith('question/')||f.name==='solution/data/holdout.json')
})

// A new delivery ID, file ordering or rerun log cannot resolve a referral.
// Keep only fingerprints, including across an intervening package repair.
function revisionKey(stage,{data,files}){
  const root=stage==='answer'||stage==='plan'?'solution/':'review/'
  const fields=[...required[stage].map(k=>data[k].trim()),
    ...routeFields.map(k=>hasText(data.route?.[k])?data.route[k].trim():null)]
  const material=files.filter(f=>!f.name.includes('/log/')).map(f=>[f.name,
    (f.name===root+'report.md'&&data.verification?.report)||
    (f.name===root+'data/expected.json'&&data.verification?.output)||f.sha256])
  return jsonHash([fields,material.sort(([a],[b])=>a<b?-1:a>b?1:0)])
}

function repeatsRevision(state,stage,record){
  const seen=state?.revisions?.[stage]
  return Boolean(seen?.length && required[stage]?.every(k=>hasText(record?.data?.[k])) &&
    Array.isArray(record?.files) && seen.includes(revisionKey(stage,record)))
}

function dataFor(state, stage, n, cap, brief, inputs) {
  const row = state.active
  const sequence=n+offset(state)
  const sources = {plan: [], answer: [], review: ['plan','answer'],
    reverse: ['plan','answer','review'], decide: ['plan','answer','review','reverse']}[stage]
  const files = prefix('inputs', inputs)
  const details = {round: n, cap, brief: subset(brief,['objective','baseline','acceptance']), instructions: directions[stage],
    requiredFields: required[stage], requiredFilePrefixes: packages[stage],
    format: 'Use separate nonempty files for every prefix. Include actual source, data and run logs. Never invent an execution. Report a hold if evidence is unavailable.'}
  if(state.history)details.projectRound=sequence
  if (stage === 'plan') {
    details.history = projectRows(state).slice(-5)
    details.route = state.routes.at(-1)??state.history?.routes.at(-1)
    details.constraints = 'Do not shorten the question or fragment a parameter sweep into rounds. A change of numbers is not a new research question. Give separate evidence for methods and conclusions. Files under question/ and only the question field will be disclosed for blind solving.'
  } else if (stage === 'answer') {
    details.question = row.plan.data.question
    files.push(...prefix('plan', row.plan.files.filter(f => f.name.startsWith('question/'))))
  }
  for (const source of sources) {
    details[source] = row[source].data
    files.push(...prefix(source, row[source].files))
  }
  if (stage === 'review' || stage === 'reverse') details.verdicts = ['pass', 'dispute']
  if (stage === 'decide') details.verdicts = ['accept','dispute']
  if (routeDue(stage, sequence)) {
    details.group = projectRows(state).slice(-4)
    details.route = {required: routeFields, instruction: 'Review this group of five rounds including the current one. Add a route object to data.'}
    if (stage === 'decide') details.route.instruction += ' Address the peer route explicitly in route.response.'
  }
  return {actor: actors[stage], details, files, newWork: startsWork(stage)}
}

function validate(text, fields) {
  requireThat(fields.every(key => hasText(text?.[key])), 'Missing research evidence')
}

function consume(state, stage, n, cap, record) {
  const {data, files} = record
  const sequence=n+offset(state)
  const active = state.active
  if (onHold(data)) return {hold: data.hold}
  validate(data, required[stage])
  for (const p of packages[stage]) {
    requireThat(files.some(f => f.name.startsWith(p) && f.size > 0), 'Missing research file ' + p)
  }
  if (stage==='plan' || stage==='answer')
    requireThat(normalized(data.method)!==normalized(data.conclusion),'Method duplicates conclusion')
  if (stage === 'plan') {
    requireThat(data.conclusion.trim() !== data.question.trim(), 'Blind question contains the solution')
    const hash = jsonHash(data.question.trim())
    const prior=projectRows(state)
    requireThat(!prior.some(item => item.questionHash === hash), 'Repeated question')
    const pattern=questionPattern(data.question)
    const experiment=experimentPattern(data)
    requireThat(!prior.some(item=>item.questionPattern===pattern ||
      (experiment && item.experimentPattern===experiment)),
      'Repeated question template. Consolidate parameter changes and test a new hypothesis')
    const blind = files.filter(f => f.name.startsWith('question/'))
    requireThat(!files.some(f => !f.name.startsWith('question/') && blind.some(b => b.sha256 === f.sha256)),
      'Blind input duplicates a private file')
    if (state.design) {
      requireThat(jsonHash(design(record))===jsonHash(state.design),
        'Restore the original locked question and experimental design without changing them')
      delete state.design
    }
  }
  if (stage === 'answer') {
    const original = active.plan.files.filter(f => f.name.startsWith('solution/report'))
    requireThat(!files.some(f => original.some(r=>f.sha256===r.sha256)), 'Duplicated independent report')
  }
  if (stage === 'review' || stage === 'reverse') {
    requireThat(['pass','dispute'].includes(data.verdict), 'Missing review disposition')
    requireThat(normalized(data.comparison) !== normalized(data.reproduction), 'No independent check')
    if (stage==='reverse') {
      const prior=active.review.files.filter(f=>f.name.startsWith('review/report'))
      requireThat(!files.some(f=>f.name.startsWith('review/report') &&
        prior.some(r=>f.sha256===r.sha256)),'Duplicated review report')
    }
  }
  if (stage === 'decide') requireThat(['accept','dispute'].includes(data.verdict), 'Invalid decision')
  if (routeDue(stage, sequence) && data.verdict !== 'dispute') {
    validate(data.route, routeFields)
    if (stage === 'decide') {
      validate(data.route, ['response'])
      requireThat(active.reverse.data.route && data.route.response.trim() !== active.reverse.data.route.nextExperiment.trim(),
        'Missing response to the peer route')
    }
  }
  if(repeatsRevision(state,stage,record))
    return {hold:'This revision repeats an earlier submission. The objection remains unresolved.'}
  const issue=state.contested
  if(issue?.stage===stage&&data.verdict!=='dispute'){
    const original=files.some(f=>f.name===issue.name&&f.sha256===issue.sha256)
    const defense=files.find(f=>f.name===issue.reply)
    requireThat(!original||defense?.size>0&&defense.sha256!==issue.before,programReply)
    delete state.contested
  }
  active[stage] = record
  if (stage==='plan' && active.answer) return {next:'review'}
  if (data.verdict === 'dispute' && ['review','reverse','decide'].includes(stage))
    return {hold: 'Unresolved research disagreement'}
  if (stage !== 'decide') return {next: {plan:'answer', answer:'review', review:'reverse', reverse:'decide'}[stage]}
  requireThat(active.review.data.verdict === 'pass' && active.reverse.data.verdict === 'pass',
    'Both reviews must pass')
  if (sequence % 5 === 0) state.routes.push({n,...(state.history&&{projectRound:sequence}),
    peer: active.reverse.data.route, host: data.route})
  const experiment=experimentPattern(active.plan.data)
  state.accepted.push({n,...(state.history&&{projectRound:sequence}),questionHash: jsonHash(active.plan.data.question.trim()),
    questionPattern:questionPattern(active.plan.data.question),
    ...(experiment && {experimentPattern:experiment}),
    ...subset(active.plan.data, ['hypothesis','baseline','prediction']), ...subset(data, ['reason','nextDirection']),
    records: Object.fromEntries(Object.keys(actors).map(k=>[k,active[k].id]))})
  state.active = {}
  delete state.revisions
  return {advance: true, next: n === cap ? null : 'plan'}
}

export const autoResearch = Object.freeze({
  id: 'autoresearch/1', first: 'plan',
  repeatsRevision,
  projectRound(state,n){return state.history?offset(state)+n:undefined},
  init(brief,{history,project,run}={}) {
    validate(brief, ['objective','baseline','acceptance'])
    if(history)requireThat(history.run!==run&&history.project===project&&history.accepted.length>0&&
      history.accepted.every((r,i)=>r.n===i+1&&r.questionHash)&&
      history.routes.length===Math.floor(history.accepted.length/5)&&
      history.routes.every((r,i)=>r.n===5*(i+1)&&r.peer&&r.host),'Invalid project history')
    return {active: {}, accepted: [], routes: [],...(history&&{history})}
  },
  prepare: dataFor,
  consume,
  audit(s,jobs,read) {
    const {active,accepted}=s.work
    if(read)for(const event of s.log){
      if(event.event!=='AUTO_RECHECK'||(!event.location&&s.protocol!==2))continue
      const source=jobs.get(event.job),target=jobs.get(event.target)
      const data=JSON.parse(read(source.result.dataSha))
      const point=event.location
      if(data.recheck){
        requireThat(data.recheck===target.stage&&data.focus===event.focus&&
          (point?data.location?.line===point.line&&point.name.endsWith('/'+data.location.name):!data.location),
          'Revision differs from the actual review')
      }else requireThat(source.stage==='decide'&&data.verdict==='accept'&&!point&&
        event.focus===(s.autoRepair?'implementation':undefined),'Missing outlier decision')
    }
    let plan
    for (const j of jobs.values()) {
      requireThat(j.newWork===startsWork(j.stage) && j.actor===roles[j.stage],'Invalid study phase or worker')
      if (j.stage==='plan' && j.finished!==undefined) plan=j
      if (j.stage==='answer') {
        requireThat(plan?.round===j.round && !j.header.amendment?.locked,'Wrong blind assignment')
        const blind=[...prefix('inputs',s.inputs),...prefix('plan',plan.result.files.filter(f=>f.name.startsWith('question/')))]
        requireThat(jsonHash(j.files.filter(f=>!f.name.startsWith('amendment/')))===jsonHash(blind),
          'Wrong research dependencies')
      }
    }
    requireThat(s.mode==='COMPLETE' ? accepted.length===s.cap && !Object.keys(active).length :
      s.round===accepted.length+1 && accepted.length<s.cap,'Research count does not match the run')
    for (const [stage,record] of Object.entries(active)) {
      const j=jobs.get(record.id)
      requireThat(j?.stage===stage && j.round===s.round && j.actor===actors[stage] &&
        !j.superseded && j.result?.digest===record.digest && jsonHash(record.data)===j.result.dataSha &&
        jsonHash(record.files)===jsonHash(j.result.files),'Unbound active research')
    }
    const stages=Object.keys(actors),index=stages.indexOf(s.current?.stage)
    if (index>0) requireThat(stages.slice(0,index).every(stage=>active[stage]),'Missing prior evidence')
  },
  amendable(state) { return Object.values(state.active).map(r=>r.id) },
  locked(state,stage) {return stage==='plan' ? state.design:undefined},
  reopen(state, stage, job, kind, referral) {
    // Invalidate only downstream decisions of the current experiment.
    // An accepted round is immutable.
    const order=Object.keys(actors)
    const index=order.indexOf(stage)
    requireThat(index>=0 && (!state.active[stage] || state.active[stage].id===job),
      'Stale revision target')
    const invalidated=[]
    delete state.contested
    if(state.withheld&&kind==='revision'&&state.active[stage]){
      state.revisions??={}
      ;(state.revisions[stage]??=[]).push(revisionKey(stage,state.active[stage]))
      const point=referral?.location
      if(referral?.job===job&&referral.focus==='implementation'&&point?.name.endsWith('/source/main.js')){
        const reply=point.name.replace('source/main.js','rebuttal.md')
        const before=state.active[stage].files.find(f=>f.name===reply)?.sha256
        state.contested={stage,name:point.name,sha256:point.sha256,reply,before}
      }
    }
    const keepAnswer=stage==='plan' && kind==='revision' && !!state.active.answer
    if (keepAnswer && state.active.plan) state.design=design(state.active.plan)
    if (stage==='plan' && !keepAnswer) delete state.design
    for (const name of order.slice(index)) {
      if (name==='answer' && keepAnswer) continue
      if (state.active[name]) invalidated.push(state.active[name].id)
      delete state.active[name]
    }
    return invalidated
  },
  counts(state,jobs=[]) {
    const n = state.accepted.length
    const {plan, answer, review, reverse} = state.active
    return {
      rawAnswerSubmissions: jobs.filter(j=>j.stage==='answer' && j.result).length,
      originalAnswers: n + Number(!!answer),
      independent: n + Number(!!plan),
      crossReviews: n + Number(!!review && !!reverse),
      accepted: n, routeChecks: state.routes.length,...(state.history&&{
        projectAccepted:n+offset(state),projectRouteChecks:state.history.routes.length+state.routes.length})
    }
  }
})

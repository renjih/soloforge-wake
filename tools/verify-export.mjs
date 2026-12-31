// Offline verification never invokes a provider. A consistent archive does not
// authenticate the exporter, identify an author, or prove a scientific claim.
import {readFileSync,lstatSync} from 'node:fs'
import {unpack} from './study-zip.mjs'
import {fileHistory} from './file-history.mjs'
import {join,resolve} from 'node:path'
import {isDeepStrictEqual as equal} from 'node:util'
import {applyCorrection,describe,jsonHash,packet,sha256,requireThat as check} from '../src/research/files.mjs'
import {autoResearch,projectHistory} from '../src/autoresearch/policy.mjs'
import {summarize} from '../src/research/metrics.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {inputManifest} from '../src/research/flow.mjs'
import {reproducible,reproduce} from './reproduction.mjs'
import {recordedTurn} from './turn-protocol.mjs'
import {isMarkedReferral} from './repair-guidance.mjs'
import {assertPublicReview} from './public-claims.mjs'

export function verifyExport(folder,{continuation}={}) {
  const root=resolve(folder)
  const index=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'))
  check(Array.isArray(index) && lstatSync(join(root,'objects')).isDirectory(),'Invalid evidence directory')
  const files=new Set()
  for (const f of index) {
    check(/^(?:evidence\.json|summary\.json|objects\/[a-f0-9]{64})$/.test(f.name) &&
      !files.has(f.name),'Unexpected or duplicate export file')
    const path=join(root,f.name)
    check(lstatSync(path).isFile() && sha256(readFileSync(path))===f.sha256,'Export file changed')
    files.add(f.name)
  }
  const get=name=>{
    check(files.has(name),'Unlisted evidence')
    return readFileSync(join(root,name))
  }
  const bytes=sha=>{
    check(typeof sha==='string' && /^[a-f0-9]{64}$/.test(sha),'Invalid object reference')
    const b=get('objects/'+sha)
    check(sha256(b)===sha,'Wrong object bytes')
    return b
  }
  const materialize=manifest=>manifest.map(f=>{
    const b=bytes(f.sha256)
    check(b.length===f.size,'Wrong object size')
    const text=b.toString('utf8')
    return {name:f.name,...(Buffer.from(text).equals(b)?{text}:{base64:b.toString('base64')})}
  })
  const s=JSON.parse(get('evidence.json')),summary=JSON.parse(get('summary.json'))
  const policy=[reproducible,autoResearch].find(p=>p.id===s.policy)
  const {observedAt,...reported}=summary
  check(policy && Number.isSafeInteger(observedAt) && equal(summarize(s,policy,observedAt),reported),
    'Inconsistent study summary')
  materialize(s.inputs)
  for(const archive of s.inputArchives??[]){
    const raw=bytes(archive.sha256)
    check(raw.length===archive.size&&/\.zip$/i.test(archive.name),'Wrong archive input')
    const prefix=archive.name.slice(0,-4)+'/'
    const extracted=describe(unpack(raw).map(f=>({...f,name:prefix+f.name})))
    check(extracted.every(f=>s.inputs.some(x=>equal(x,f))),'Study ZIP inputs changed')
  }
  const jobs=validateLedger(s,policy,bytes)
  for(const e of s.log)if(e.event==='FILE_OBSERVED')
    check(bytes(e.sha256).length===e.size,'Wrong provisional source')
  fileHistory(s)
  let originals=0
  function compareOriginal(j,request,r=j.result) {
    check(s.environment!=='member' || r.original,'Missing member original')
    if (!r.original) return
    const submitted=recordedTurn(request,r,j.claim.offer,bytes(r.original.sha256))
    const {verification,...data}=JSON.parse(bytes(r.dataSha))
    if (r.repair) {
      if(s.protocol===2)check(r.reusable===(submitted.repair?submitted.reusable:true),'Invalid reuse declaration')
      const text=submitted.repair?submitted.files[0].text:JSON.stringify({data:submitted.data,files:submitted.files})
      check(equal(data,{}) && equal(r.files,describe([{name:'unmodified.json',text}])),
        'Unmatched amendment source')
      if(j.header.autoRepair){
        // Do not replay arbitrary failures such as timeouts. A deterministic
        // parse error, syntax location or differing prediction is testable.
        if(submitted.repair)check(submitted.repair===r.repair,'Changed envelope diagnosis')
        else if(/^Program failed .*Check syntax|^Reproduction disagrees|^Invalid public (?:review claim|findings)$/.test(r.repair))
          check(policy.certify(request,submitted).repair===r.repair,'Unreproducible rejection')
      }
    } else {
      const files=verification ? r.files.slice(0,-1):r.files
      if(j.header.autoRepair&&submitted.data.recheck&&policy.certify)
        check(!policy.certify(request,submitted).repair,'Unverified review measurement')
      if(policy===reproducible&&j.stage==='review'&&isMarkedReferral(j.header)&&
        (r===j.result||verification)&&!submitted.data.hold&&submitted.data.verdict==='pass')
        assertPublicReview(submitted.files)
      check(!submitted.repair && equal(data,submitted.data) && equal(files,describe(submitted.files)) &&
        (!verification || verification.log===r.files.at(-1)?.sha256),'Original does not match stored evidence')
    }
    originals++
  }
  function inspect(r) {
    const {dataSha,files:manifest}=r
    materialize(manifest)
    JSON.parse(bytes(dataSha))
    if (r.original) check(bytes(r.original.sha256).length===r.original.size,'Invalid original size')
  }
  for (const j of jobs.values()) {
    const request=packet(j.header,materialize(j.files))
    const capture=j.offers.at(-1)?.staged?.capture
    if(capture)check(bytes(capture.sha256).length===capture.size,'Invalid frozen provider file')
    check(!j.claim?.token && request.digest===j.digest,'Invalid request')
    if (j.result) {
      inspect(j.result)
      compareOriginal(j,request)
      if (policy===reproducible && j.stage==='review' && isMarkedReferral(j.header)) {
        if (!j.result.repair) {
          const data=JSON.parse(bytes(j.result.dataSha))
          if (!data.hold && data.verdict==='pass') {
            const files=materialize(j.result.files).filter(f=>!f.name.endsWith('/log/wake-verification.json'))
            assertPublicReview(files)
          }
        } else if (!j.result.original && j.result.repair==='Invalid public review claim') {
          const saved=JSON.parse(bytes(j.result.files[0].sha256))
          check(policy.certify(request,saved).repair===j.result.repair,'Unreproducible rejection')
        }
      }
    }
    if (j.failure) check(bytes(j.failure.sha256).length===j.failure.size,'Missing failed stream')
  }
  for (const r of s.archive) {
    inspect(r)
    const j=jobs.get(r.job)
    if (r.reason==='ORIGINAL_MISMATCH') {
      check(r.original && s.log.some(e=>e.event==='ORIGINAL_MISMATCH' &&
        e.original===j.id && e.digest===r.digest),'Missing quarantine record')
    } else compareOriginal(j,packet(j.header,materialize(j.files)),r)
  }
  for (const r of s.corrections) {
    const j=jobs.get(r.job)
    check(j?.offers.some(o=>o.id===j.claim?.offer && o.delivery===r.message),'Unbound correction')
    applyCorrection({header:j.header,files:materialize(j.files),manifest:r.declared},r.message,r)
  }
  const work=policy.init(s.brief,{protocol:s.protocol,validation:s.work.validation,history:s.work.history,
    project:s.project,run:s.run,cap:s.cap})
  let programs=0
  for (const row of s.work.accepted) {
    const n=work.accepted.length+1
    check(row.n===n,'Discontinuous research history')
    for (const stage of ['plan','answer','review','reverse','decide']) {
      const j=jobs.get(row.records[stage])
      check(j?.result && j.round===n && j.stage===stage && !j.superseded && j.finished<=s.deadline,
        'Unfinished or obsolete evidence')
      const expected=policy.prepare(work,stage,n,s.cap,s.brief,s.inputs,
        {autoRepair:j.header.autoRepair,replayDetails:j.header.details})
      check(j.actor===expected.actor && jsonHash(j.header.details)===jsonHash(expected.details) &&
        equal(j.files,inputManifest(expected.files,j.header.amendment)),'Wrong research dependencies')
      const r=j.result,data=JSON.parse(bytes(r.dataSha))
      if (policy.certify && stage!=='decide') {
        const {verification,...submitted}=data
        const files=materialize(r.files).filter(f=>!f.name.endsWith('/log/wake-verification.json'))
        const fresh=reproduce(packet(j.header,materialize(j.files)),{data:submitted,files},
          policy.reference?.(work,n,{get:materialize}))
        check(equal(fresh.data.verification,verification),'Verification cannot be reproduced')
        programs++
      }
      const step=policy.consume(work,stage,n,s.cap,{id:j.id,data,files:r.files,digest:r.digest},j.header)
      check(!step.hold && !!step.advance===(stage==='decide'),'Acceptance cannot be reproduced')
    }
  }
  check(equal(s.work.accepted,work.accepted) && equal(s.work.routes,work.routes),'History or route checks changed')
  if(continuation){
    check(continuation.project===s.project&&continuation.run!==s.run&&s.environment===continuation.environment&&
      policy===reproducible&&['COMPLETE','WRAPPED','EXPIRED','STOPPED'].includes(s.mode)&&work.accepted.length,
      'Use a closed, verified export of this project under a different grant')
    return projectHistory(s)
  }
  return {mode:s.mode,environment:s.environment,jobs:jobs.size,objects:index.length-2,
    replayedAcceptances:work.accepted.length,routeRounds:work.routes.map(r=>r.projectRound??r.n),reproducedPrograms:programs,
    matchedOriginals:originals,providerAuthenticityVerified:false}
}

if (import.meta.main)
  console.log(JSON.stringify(verifyExport(process.argv[2]),null,2))

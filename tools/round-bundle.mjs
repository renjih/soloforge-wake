// Portable review pack built from the original bytes, never from a model's
// transcription. Generate locally. Do not publish these private artifacts.
import {readFileSync,writeFileSync} from 'node:fs'
import {zipSync,unzipSync} from 'fflate'
import {requireThat as check,sha256} from '../src/research/files.mjs'

export function roundBundle(db,round,path,verifyOnly=false) {
  const s=db.audit()
  const accepted=s.work.accepted.find(r=>r.n===round)
  check(accepted && typeof path==='string' && path.endsWith('.zip'),'Use an accepted round and a .zip path')
  const contents={}
  const json=(name,value)=>{contents[name]=Buffer.from(JSON.stringify(value,null,2)+'\n')}
  json('round.json',{project:s.project,run:s.run,environment:s.environment,policy:s.policy,
    brief:s.brief,accepted,route:s.work.routes.find(r=>r.n===round)})
  for (const f of s.inputs) contents['inputs/'+f.name]=db.bytes(f.sha256)
  for (const f of s.inputArchives??[]) contents['source-archives/'+f.name]=db.bytes(f.sha256)
  const jobs=s.jobs.filter(j=>j.round===round && !j.stage.endsWith('Check'))
  for (const j of jobs) {
    const current=accepted.records[j.stage]===j.id
    const base=current?j.stage+'/':'superseded/'+j.stage+'-'+j.header.attempt+'-'+j.header.revision+'/'
    const r=j.result
    json(base+'handoff.json',{header:j.header,manifest:j.files,digest:j.digest,
      result:r,failure:j.failure,corrections:s.corrections.filter(c=>c.job===j.id)})
    if (j.failure) contents[base+'interrupted.ndjson']=db.bytes(j.failure.sha256)
    if (!r) continue
    contents[base+'fields.json']=db.bytes(r.dataSha)
    if (r.original) contents[base+'original.bin']=db.bytes(r.original.sha256)
    for (const f of r.files) contents[base+'files/'+f.name]=db.bytes(f.sha256)
  }
  for (const stage of ['plan','answer','review','reverse','decide'])
    check(contents[stage+'/fields.json'],'Missing required result in round')
  const manifest=Object.entries(contents).map(([name,b])=>({name,size:b.length,sha256:sha256(b)}))
  json('manifest.json',manifest)
  const zip=zipSync(contents,{level:6,mtime:new Date(2000,0,1)})
  if (!verifyOnly) writeFileSync(path,zip,{flag:'wx',mode:0o600})
  const copy=readFileSync(path)
  // Check the whole archive against our local reconstruction before expanding
  // it. Never extract unverified filenames or run code on the host.
  check(copy.equals(zip),'ZIP differs from the local verified round')
  const recovered=unzipSync(copy)
  check(Object.keys(recovered).length===Object.keys(contents).length &&
    Object.entries(contents).every(([name,b])=>b.equals(recovered[name])),'ZIP readback mismatch')
  return {round,files:manifest.length,sha256:sha256(copy),bytes:copy.length,verified:true}
}

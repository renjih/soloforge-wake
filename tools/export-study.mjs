import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {sha256,requireThat as check} from '../src/research/files.mjs'

// Private evidence export. Never overwrite an older export or include a live claim token.
export function exportStudy(db, target) {
  const {evidence:s,summary}=db.audit({withSummary:true})
  const output=resolve(target)
  mkdirSync(output,{mode:0o700})
  const index=[]
  function file(name,bytes) {
    const path=join(output,name)
    writeFileSync(path,bytes,{flag:'wx',mode:0o600})
    const digest=sha256(bytes)
    check(sha256(readFileSync(path))===digest,'Failed export readback')
    index.push({name,sha256:digest})
  }
  const write=(name,data)=>file(name,Buffer.from(JSON.stringify(data,null,2)+'\n'))
  const objects=new Set(s.inputs.map(f=>f.sha256))
  for(const e of s.log)if(e.event==='FILE_OBSERVED')objects.add(e.sha256)
  for(const f of s.inputArchives??[])objects.add(f.sha256)
  function include(result) {
    for (const f of result.files) objects.add(f.sha256)
    objects.add(result.dataSha)
    if (result.original) objects.add(result.original.sha256)
  }
  for (const j of [...s.jobs,s.current].filter(Boolean)) {
    if (j.claim) delete j.claim.token
    const capture=j.offers.at(-1)?.staged?.capture
    if(capture)objects.add(capture.sha256)
    if (j.failure) objects.add(j.failure.sha256)
    for (const f of j.files) objects.add(f.sha256)
    if (j.result) include(j.result)
  }
  for (const a of s.archive) include(a)
  mkdirSync(join(output,'objects'),{mode:0o700})
  for (const sha of objects) file('objects/'+sha,db.bytes(sha))
  write('evidence.json',s)
  write('summary.json',summary)
  write('manifest.json',index)
  return {files:index.length,objects:objects.size}
}

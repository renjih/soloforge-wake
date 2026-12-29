// Local projection of an accepted round. No mail, model or synchronization calls.
// Only a fully verified directory is published, by a single directory rename.
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {requireThat as check,sha256} from '../src/research/files.mjs'
import {roundBundle} from './round-bundle.mjs'

const layouts=[
  ['Question','plan','question/task.md'],
  ['ChatGPT','plan','solution/report.md'],
  ['Gemini','answer','solution/report.md'],
  ['CrossReview','review','review/report.md'],
  ['Review-Gemini','reverse','review/report.md'],
  ['Closure','decide','decision/report']
]

export function roundFiles(db,root,n){
  const s=db.audit(),record=s.work.accepted.find(x=>x.n===n)
  check(record&&Number.isInteger(n)&&n>0,'Collect only an accepted round')
  const name='R'+String(n).padStart(2,'0'),prefix=s.project+'-R'+String(record.projectRound??n).padStart(2,'0')+'-'
  const path=join(root,'rounds'),dest=join(path,name)
  if(!existsSync(path))mkdirSync(path,{mode:0o700})
  check(lstatSync(path).isDirectory(),'Expected a private rounds directory')
  const exists=existsSync(dest)
  if(exists)check(lstatSync(dest).isDirectory(),'Invalid round directory')
  const folder=exists?dest:mkdtempSync(join(path,'.pending-'))
  const files=[]
  function emit(file,bytes){
    const output=join(folder,file)
    if(!exists)writeFileSync(output,bytes,{flag:'wx',mode:0o600})
    check(lstatSync(output).isFile()&&readFileSync(output).equals(bytes),'Changed round output '+file)
    files.push({file,bytes:bytes.length,sha256:sha256(bytes)})
  }
  try{
    for(const [role,stage,relative] of layouts){
      const j=s.jobs.find(x=>x.id===record.records[stage])
      const ref=j?.result?.files.find(x=>stage==='decide'?x.name.startsWith(relative):x.name===relative)
      check(ref&&j.finished&&!j.superseded,'Missing accepted stage report')
      emit(prefix+role+'-v'+String(j.header.revision).padStart(2,'0')+'.md',db.bytes(ref.sha256))
    }
    const archive=prefix+'Evidence-v01.zip'
    if(exists)check(lstatSync(join(folder,archive)).isFile(),'Unexpected archive path')
    const zip=roundBundle({audit:()=>s,bytes:db.bytes},n,join(folder,archive),exists)
    files.push({file:archive,bytes:zip.bytes,sha256:zip.sha256})
    const data={project:s.project,run:s.run,round:n,records:record.records,
      nextDirection:record.nextDirection,route:s.work.routes.find(x=>x.n===n),files}
    emit('manifest.json',Buffer.from(JSON.stringify(data,null,2)+'\n'))
    if(!exists)renameSync(folder,dest)
    return {round:n,files:files.length,manifest:files.at(-1).sha256,verified:true}
  }finally{
    if(!exists&&existsSync(folder))rmSync(folder,{recursive:true,force:true})
  }
}

export function collectRounds(db,root,from=0){
  const count=db.status().counts.accepted
  const records=[]
  if(count<=from)return records
  const snapshot=db.audit()
  const source={audit:()=>snapshot,bytes:db.bytes}
  for(let i=from+1;i<=count;i++)records.push(roundFiles(source,root,i))
  return records
}

// A terminal commit can survive a crash just before the worker writes the
// local pack. Its supervisor can reconstruct that pack without a member turn.
export function finishCollections(config,db){
  const s=db.status()
  if(!s.counts.accepted||s.mode==='ACTIVE'||s.protocol!==2&&!config.clients.some(c=>c.handoff==='research-files'))return s
  try{
    return {...s,roundFiles:collectRounds(db,config.root)}
  }catch{
    return {...s,collectionPending:true}
  }
}

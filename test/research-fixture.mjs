// Simulated actors for orchestration tests only. No model inference or real research.
import {openResearch} from '../src/wake.mjs'
import {autoResearch} from '../src/autoresearch/policy.mjs'
import {verifyPacket} from '../src/research/files.mjs'
import {researchDriver} from '../src/research/driver.mjs'
import {key} from '../src/runs/state.mjs'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {control} from './control-workloads.mjs'

export function example(header) {
  const {stage, round, details, challenge, id} = header
  if (stage.endsWith('Check')) return {data:{challenge},files:[]}
  const data = Object.fromEntries(details.requiredFields.map(name =>
    [name,'Offline specimen ' + name + ' for ' + id]))
  if (stage==='plan') data.question=control(round,stage).question
  if (details.verdicts) data.verdict = details.verdicts[0]
  if (details.route?.required) data.route = Object.fromEntries([...details.route.required,'response'].map(k =>
    [k,'Fixture ' + stage + ' group ' + round + ' ' + k]))
  const files = details.requiredFilePrefixes.map(p => ({
    name:p + (p.endsWith('/') ? 'example.txt':'.md'),
    text:'Simulated actor output only\n' + p + '\n' + id
  }))
  return {data,files}
}

export function receipt({request}, execution=key(), source='direct') {
  verifyPacket(request)
  const {header} = request
  return {id:key(),execution,source,job:header.id,challenge:header.challenge,
    input:request.digest,final:true,...example(header)}
}

export function open(path,ref,now) {
  return openResearch(path,ref,{policy:autoResearch,now})
}

export function settings(at, patch={}) {
  return {brief:{objective:'Exercise host recovery',baseline:'Two simulated actors',
    acceptance:'Require both evidence packages and both reviews'},
    routes:{host:['localA'],peer:['primary','backup']}, deadline:at+28800000,cap:2,
    files:[{name:'input.csv',text:'group,value\r\nalpha,9\r\n'}],...patch}
}

export function fixture(t,patch={}) {
  const folder=mkdtempSync(join(tmpdir(),'wake test '))
  const path=join(folder,'case.wake.sqlite')
  let at=Date.now()
  const ref={project:'Offline',run:key()}, now=()=>at, time=n=>{at+=n}
  const db=open(path,ref,now)
  db.start(settings(at,patch))
  t.after(()=>{db.close();rmSync(folder,{recursive:true,force:true})})
  return {path,ref,now,time,db,folder}
}

export function execute(db,ticket,{now=Date.now,advance=()=>{},delay=2,source,observe=true,
  edit=()=>{},afterTake=()=>{}}={}) {
  db.signal(ticket,{type:'delivered',id:key(),triggerAt:now()})
  advance(delay)
  const claim=db.take(ticket,key())
  if (!claim) return null
  afterTake(claim)
  const execution=key()
  if (observe) db.running(claim.ticket,{id:execution,startedAt:now()})
  advance(5)
  const response=receipt(claim,execution,source)
  edit(response,claim.request)
  db.receive(claim.ticket,response)
  return {claim,response}
}

export function simulated(f, overrides={}, observe=()=>{}) {
  const {db,time,now} = f
  const port = {
    notify(ticket) {
      observe(ticket)
      execute(db,ticket,{now,advance:time})
    },
    read() {return null}
  }
  return researchDriver(db,{localA:port,primary:port,backup:port,...overrides},{now,
    onError:e=>{ throw e }})
}

export function step(f,opts={}) {
  const {db,now,time}=f, ticket=db.offer()
  if (!ticket) throw Error('Expected a pending action')
  const completed=execute(db,ticket,{now,advance:time,...opts})
  db.process()
  return completed
}

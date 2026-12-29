// Offline reliability exercise with real SQLite, the production parser,
// the QuickJS verifier and a virtual provider clock. No membership calls.
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {simulated} from './repair-fixture.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {key} from '../src/runs/state.mjs'
import {control} from './control-workloads.mjs'

export async function exercise(cap=30){
  assert(cap>0&&cap<=30&&cap%5===0)
  const cleanup=[],changed=new Set(),groups=cap/5
  const file=(a,s)=>a.files.find(f=>f.name.endsWith(s))
  try{
    const f=simulated({after:fn=>cleanup.push(fn)},{protocol:2,cap,cutoff:10800000,
      edit(a,{header:h}){
        if(h.stage!=='answer')return
        const type=h.round%5
        if(h.revision===1){
          if(type===1)delete a.data.limitations
          if(type===2)file(a,'main.js').text='xs=>xs.map(x=>2h)'
          if(type===3){
            const {rows,expected}=control(h.round,h.stage)
            const table=Object.fromEntries(rows.map((row,i)=>[JSON.stringify(row),expected[i]]))
            file(a,'main.js').text='xs=>xs.map(x=>('+JSON.stringify(table)+')[JSON.stringify(x)])'
          }
          return
        }
        if(type===1&&h.revision===2)file(a,'main.js').text='xs=>xs.map(x=>2h)'
        if(type===4)file(a,'report.md').text+='\nChecked the reported count independently.'
        if(type===4||type===3){
          file(a,'expected.json').keep=true
          file(a,type===4?'main.js':'report.md').keep=true
        }
      },
      alterHost(a,{header:h}){
        if(h.stage==='review'&&h.round%5===4&&h.revision===1){
          a.hold='Check the published input size\uFF0Ccount=4\u3002'
          Object.assign(a.data,{verdict:'revise-answer',focus:'measurement',anchor:'A passage to review.'})
          a.files.push({name:'witness/claim.json',text:'{"index":0,"value":4}'},
            {name:'witness/measure.js',text:'xs=>xs.map(x=>x.length)'})
        }
      },
      beforeRelease({header:h},docs){
        const prior=[...docs.values()].at(-1)
        const type=h.stage==='answer'&&h.revision===2&&h.round%5===2?'repair':h.stage==='decide'?'decision':null
        if(!type||changed.has(prior.id))return
        changed.add(prior.id)
        prior.bytes=Buffer.from(prior.correct.toString()
          .replace('xs=>xs.map(x=>2h)',control(h.round??1,'answer').source.replaceAll('*','@STAR@'))
          .replace('A passage to review.','An updated report received before '+type+'.'))
        prior.version=key()
      }
    })
    const end=await f.finish()
    const s=f.db.audit()
    assert.equal(end.mode,'COMPLETE')
    assert.equal(end.counts.accepted,cap)
    assert.equal(end.counts.routeChecks,groups)
    assert.equal(end.recovery.formatRepairs,groups)
    assert.equal(end.recovery.verificationRepairs,2*groups)
    assert.equal(end.recovery.targetedRevisions,groups)
    assert.equal(end.recovery.operatorRevisions,0)
    assert.equal(end.recovery.withdrawnActions,groups+cap)
    assert.equal(new Set(f.sends).size,f.sends.length)
    assert.equal(f.sends.length,1+2*cap+4*groups)
    for(const [i,e] of s.log.entries())if(e.event==='ACCEPTED'&&e.job.split(':')[1]!==String(cap)){
      assert.equal(s.log[i+1].event,'PENDING')
      assert.equal(s.log[i+1].at,e.at)
    }
    const path=join(f.folder,'evidence')
    exportStudy(f.db,path)
    const replay=verifyExport(path)
    assert.equal(replay.replayedAcceptances,cap)
    assert.equal(replay.reproducedPrograms,4*cap)
    return {environment:'offline',clock:'virtual',accepted:cap,continuations:cap-1,peerDispatches:f.sends.length,
      duplicateDispatches:0,privatePrograms:4*cap,memberExecutions:end.memberEvidence.executions,
      recovery:end.recovery,replay}
  }finally{
    for(const close of cleanup.reverse())close()
  }
}
if(import.meta.main)console.log(JSON.stringify(await exercise(),null,2))

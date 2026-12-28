// Compressed regression using local doubles only. Every round has multiple
// rejected versions. No service, browser, scheduler or real member is invoked.
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {simulated} from './repair-fixture.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'
import {fileHistory} from '../tools/file-history.mjs'
const source=a=>a.files.find(x=>x.name.endsWith('main.js'))
function referral(a,slot){
  a.hold='An identified defect in the offline rehearsal.'
  Object.assign(a.data,{verdict:'revise-'+slot,focus:'accounting',anchor:'A passage to review.'})
}

export async function rehearsal(cap=30){
  assert(Number.isInteger(cap)&&cap>=5&&cap<=30&&cap%5===0)
  const cleanup=[]
  try{
    const f=simulated({after:fn=>cleanup.push(fn)},{cap,
      alterHost(a,{header:h}){
        if(h.round%5===2&&h.stage==='review'&&h.revision<=2)referral(a,'answer')
        if(h.round%5===3&&h.revision===1){
          if(h.stage==='plan')source(a).text='rows=>rows.map(x=>5x)'
          if(h.stage==='review')referral(a,'plan')
        }
        if(h.round%5===4&&h.stage==='decide'&&h.revision===1)
          referral(a,h.round%10===4?'reverse':'review')
      },
      edit(a,{header:h}){
        if(h.round%5===1&&h.stage==='answer'&&h.revision===2)source(a).text='rows=>rows.map(x=>5x)'
        if(h.round%5===4&&h.stage==='reverse'&&h.revision===1)source(a).text='rows=>rows.map(()=>null)'
        if(h.round%5===0&&h.stage==='reverse'&&h.revision<=2)source(a).text='rows=>rows.map(x=>7x)'
      },
      change(bytes,{header:h}){
        if(h.round%5!==1||h.stage!=='answer'||h.revision!==1)return bytes
        return Buffer.from(bytes.toString().replace('"method":"answer method"','"method":"invalid "quote""'))
      }})
    const s=await f.finish(),a=f.db.audit()
    const groups=cap/5
    assert.equal(s.mode,'COMPLETE')
    assert.equal(s.counts.accepted,cap)
    assert.equal(s.counts.routeChecks,groups)
    assert.equal(s.recovery.packageRepairs,groups*6)
    assert.equal(s.recovery.targetedRevisions,groups*4)
    assert.equal(s.recovery.operatorRevisions,0)
    assert.equal(s.memberEvidence.executions,0)
    assert.equal(new Set(f.sends).size,f.sends.length)
    const handoffs=fileHistory(a)
    assert.equal(handoffs.rows.filter(row=>row.defect).length,groups*5)
    const folder=join(f.folder,'sealed')
    exportStudy(f.db,folder)
    const replay=verifyExport(folder)
    assert.equal(replay.replayedAcceptances,cap)
    assert.equal(replay.reproducedPrograms,4*cap)
    const accepted=a.log.map((x,i)=>x.event==='ACCEPTED'?i:null).filter(i=>i!==null)
    for(const i of accepted.slice(0,-1)){
      assert.equal(a.log[i+1].event,'PENDING')
      assert.equal(a.log[i+1].at,a.log[i].at)
    }
    return {mode:'offline scripted participants and clock',memberExecutions:0,accepted:cap,
      continuations:accepted.length-1,duplicateDispatches:0,routeChecks:s.counts.routeChecks,
      recovery:s.recovery,replay}
  }finally{
    for(const close of cleanup.reverse())close()
  }
}
if(import.meta.main)console.log(JSON.stringify(await rehearsal(),null,2))

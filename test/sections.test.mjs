import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {key} from '../src/runs/state.mjs'
import {packet,sha256} from '../src/research/files.mjs'
import {validateLedger} from '../src/research/integrity.mjs'
import {reproducible} from '../tools/reproduction.mjs'
import {privateResponse} from '../tools/private-response.mjs'
import {parseOriginal} from '../tools/turn-protocol.mjs'
import {sectionPrompt,sectionResponse,documentJSON} from '../tools/sections.mjs'
import {inputText,mailBody} from '../tools/gemini-email.mjs'
import {simulated,sections} from './repair-fixture.mjs'
import {exportStudy} from '../tools/export-study.mjs'
import {verifyExport} from '../tools/verify-export.mjs'

const find=(a,s)=>a.files.find(f=>f.name.endsWith(s))
const checkExport=f=>{
  const dir=join(f.folder,'export')
  exportStudy(f.db,dir)
  assert.equal(verifyExport(dir).reproducedPrograms,4)
  return f.db.audit()
}
test('an implementation referral needs changed source or a separate rebuttal before either reviewer runs again',async t=>{
  for(const action of ['correct','defend','repeat','broken']){
    const f=simulated(t,{protocol:2,alterHost(a,{header:h}){
      if(h.stage==='review'&&h.revision===1){
        a.hold='Private evidence is not an instruction for the other author.'
        Object.assign(a.data,{verdict:'revise-answer',focus:'implementation',anchor:'Array.from(a,f)'})
      }
    },edit(a,{header:h}){
      if(h.stage!=='answer'||h.revision===1)return
      find(a,'report.md').text+=' New report version '+h.revision
      if(action==='broken'&&h.revision===2)delete a.data.method
      if(action==='correct'&&h.revision===3){
        const file=find(a,'main.js')
        file.text=file.text.replace('Array.from(a,f)','Array.from(a).map(f)')
      }
      if(action==='defend')a.files.push({name:'solution/rebuttal.md',
        text:'The mapping reads only the current public row. No external input is read.'})
    }})
    await f.until(s=>s.stage==='answer'&&s.counts.rawAnswerSubmissions===1)
    f.reopen()
    const result=await f.finish()
    const complete=['correct','defend'].includes(action)
    assert.equal(result.mode,complete?'COMPLETE':'HOLD')
    const s=complete?checkExport(f):f.db.audit()
    const asks=s.jobs.filter(j=>j.stage==='answer')
    assert.doesNotMatch(asks[1].header.amendment.reason,/Private evidence/)
    assert.equal([...s.jobs,s.current].filter(j=>j?.stage==='review').length,complete?2:1)
    assert.equal(result.recovery.targetedRevisions,1)
    assert.equal(result.recovery.packageRepairs,action==='defend'?0:action==='broken'?2:1)
    if(action==='correct'){
      assert.equal(asks.length,3)
      assert.match(asks[2].header.amendment.reason,/rebuttal.md/)
      assert.equal(s.work.accepted[0].records.answer,asks[2].id)
    }
  }
})
const header={id:'fixture:1:answer:1:1',actor:'peer',stage:'answer',protocol:2,
  autoRepair:true,challenge:key(),details:{requiredFields:['method','conclusion','limitations']}}
const ticket={protocol:2,job:header.id,run:'fixture',project:'Specimen',offer:key(),until:20000000}
const req=packet(header,[{name:'question/task',text:'quotes " \uec02\uec03\u2028\n *'}])
const code='xs=>{\n  "use strict";\n  if (!xs) throw new RangeError("Invalid input: ");\n  return xs.map(x=>2*x**2);\n}'
const report='A preserved report with "quotes".\nwake-verification.json logs remain data.'
const answer={challenge:header.challenge,hold:'',data:{method:'Independent enumeration',
  conclusion:'Matches controls',limitations:'Finite domain'},files:[
    {name:'solution/report.md',text:report},{name:'solution/source/main.js',text:code},
    {name:'solution/data/expected.json',text:'[2,8]'}]}
const wire=sections(ticket,answer)
const read=text=>sectionResponse(text,ticket.offer,req)

test('only a declared JS block pair has layout semantics and literal source always round-trips',()=>{
  function decode(text,kind='JS',edition=2){
    const raw=wire.replace(/WAKE-JS solution\/source\/main.js[\s\S]*?(?=WAKE-FILE solution\/data)/,
      ()=>'WAKE-'+kind+' solution/source/main.js\n'+text+'\n')
    const item=sectionResponse(raw,ticket.offer,{...req,header:{...header,edition}})
    return find(JSON.parse(item.raw),'main.js').text
  }
  const pair='\uec03const q = 2;\n\uec02'
  const program='rows=>{\n'+pair+'\nreturn rows.map(x=>x+q)\n}'
  assert.equal(decode(program),program.replace('\uec03',' ').replace('\uec02',' '))
  assert.equal(decode(program,'FILE'),program)
  assert.equal(decode(program,'JS',1),program)
  const tokens='a=>a.map(x=>(x @BAR@ 1) @BAR@@BAR@ x@STAR@2)'
  assert.equal(decode(tokens),'a=>a.map(x=>(x | 1) || x*2)')
  assert.equal(decode(tokens,'JS',1),tokens.replace('@STAR@','*'))
  assert.equal(decode(tokens,'FILE'),tokens)
  const damaged='a=>a.map(x=>x |\n\t\n\tx === 2 x)'
  assert.equal(decode(damaged),damaged)
  for(const boundary of ['}', '  })', '])', ');']){
    const block=pair+boundary
    assert.equal(decode(block),' const q = 2;\n '+boundary)
    assert.equal(decode(block,'FILE'),block)
    assert.equal(decode(block,'JS',1),block)
  }
  for(const text of [pair.slice(1),pair.slice(0,-1),'  '+pair,pair+'!',pair+'\n\uec03oops',
    pair+'return x',pair+'\uec02}',pair+'\n\uec03a\n\uec02!',pair.replace('q = 2','\uec03q = 2')+'}',
    'const s="\uec03abc\uec02";','const t=\x60\n'+pair+'\n\x60;', '/*\n'+pair+'\n*/',
    'const x="\\\n'+pair+'";'])assert.equal(decode(text),text)
})

test('the peer never writes a nested JSON wrapper and the host preserves source and private characters',()=>{
  for(const newline of ['\n','\r\n','\u000b']){
    assert.deepEqual(JSON.parse(read('\uFEFF'+wire.replaceAll('\n',newline)+'\n').raw),answer)
  }
  assert.match(wire,/2@STAR@x@STAR@@STAR@2/)
  assert.equal(JSON.parse(read(wire.replace('A preserved','WAKE-LITERAL WAKE-END data\nA preserved')).raw)
    .files[0].text,'WAKE-END data\n'+report)
  const text=inputText(ticket,req,'research-files')
  assert(!/[\ue000-\uf8ff\u2028\u2029]/.test(text))
  assert.deepEqual(JSON.parse(documentJSON(req)),req)
  assert.match(text,/WAKE-JS solution\/source\/main.js/)
  assert(!text.includes('"final":true'))
  assert(!mailBody(ticket,'source','answer','research-files').includes(header.challenge))
})

test('foreign keys, ambiguous footers, unknown fields, unbound reuse and conflicting files cannot pass',()=>{
  assert.equal(read(wire.slice(0,-30)),null)
  assert.throws(()=>read(wire.replace(ticket.offer,key())),/Unbound/)
  assert.throws(()=>read(wire.replace(header.challenge,key())),/Unbound/)
  assert.throws(()=>read(wire.replace('A preserved','WAKE-END '+header.challenge+'\nA preserved')),/Ambiguous/)
  assert.throws(()=>read(wire.replace('WAKE-FIELD method','WAKE-HOLD')),/Ambiguous/)
  for(const marker of ['WAKE-FIELD __proto__','WAKE-FIELD verdict','WAKE-FIELD conclusion',
    'WAKE-KEEP solution/source/main.js','WAKE-FILE ../outside','WAKE-FILE solution/report.md',
    'WAKE-FILE solution/log/wake-verification.json']){
    assert.match(read(wire.replace('WAKE-FIELD method',marker)).damage,/Invalid submission/)
  }
  const hold=sections(ticket,{...answer,hold:'Needs permission'})
  assert.equal(JSON.parse(read(hold).raw).hold,'Needs permission')
})

test('a public lookup table cannot pass withheld execution or relax the schema',()=>{
  const h={...header,details:{...header.details,requiredFilePrefixes:['solution/']}}
  const request=packet(h,[{name:'plan/question/cases.json',text:'[1,2]'}])
  const raw=wire.replace(wire.slice(wire.indexOf('xs=>'),wire.indexOf('WAKE-FILE solution/data')),
    'xs=>xs.map(x=>[0,2,8][x])\n')
  const parsed=parseOriginal(request,{...privateResponse(Buffer.from(raw),ticket.offer,h,true,request),
    source:'private-file',id:key(),execution:key()})
  const reference={cases:[3,4],expected:[18,32]}
  assert.match(reproducible.certify(request,parsed,reference).repair,/withheld/)
  assert.match(reproducible.certify(request,parsed,{cases:[1,4],expected:[2,32]}).repair,/separate/)
  assert(reproducible.certify(request,parsed).repair)
  const fixed={...parsed,files:answer.files}
  assert.equal(reproducible.certify(request,fixed,reference).data.verification.withheld.count,2)
})

test('correct only the faulty program, keep the exact prior report and predictions and rerun all checks',async t=>{
  const f=simulated(t,{protocol:2,edit(a,{header:h}){
    if(h.stage!=='answer')return
    if(h.revision===1)find(a,'main.js').text='xs=>xs.map(x=>2h)'
    else for(const x of a.files)if(!x.name.endsWith('.js'))x.keep=true
  }})
  const s=await f.finish()
  assert.equal(s.mode,'COMPLETE')
  assert.equal(s.recovery.verificationRepairs,1)
  const a=checkExport(f)
  const [bad,good]=a.jobs.filter(j=>j.stage==='answer')
  const rejected=JSON.parse(f.db.bytes(bad.result.files[0].sha256))
  assert.equal(good.header.amendment.reusable,true)
  for(const suffix of ['report.md','expected.json'])
    assert.equal(sha256(find(rejected,suffix).text),find(good.result,suffix).sha256)
  const prompt=sectionPrompt({offer:key()},f.requests.get(good.offers[0].id),'private.md')
  assert(!prompt.includes('unmodified.json'))
  assert(!prompt.includes(bad.header.challenge))
  assert.equal(prompt.split('2h').length,2)
})

test('an unpaired marker is returned intact and a matching inline KEEP can restore only an eligible file',async t=>{
  let original,retained
  const f=simulated(t,{protocol:2,edit(a,{header:h}){
    if(h.stage!=='answer')return
    if(h.revision===1){
      original=find(a,'main.js').text
      find(a,'main.js').text='\uec03'+original
      retained=find(a,'report.md').text
    }else{
      assert.equal(h.revision,2)
      assert.match(h.amendment.reason,/invisible formatting/)
      for(const file of a.files)if(!file.name.endsWith('.js'))file.keep=true
    }
  },change(bytes,request,ticket){
    const h=request.header
    if(h.stage!=='answer'||h.revision===1)return bytes
    const wrapped=bytes.toString().replace(/^WAKE-KEEP (.+)$/gm,'WAKE-FILE $1\nWAKE-KEEP $1')
    const label='WAKE-KEEP solution/report.md'
    const check=text=>sectionResponse(text,ticket.offer,request)
    assert.equal(JSON.parse(check(wrapped).raw).files.find(f=>f.name.endsWith('report.md')).text,retained)
    for(const text of [
      wrapped.replace(label,'competing text\n'+label),
      wrapped.replace(label,label+'\n'+label),
      wrapped.replace(label,'WAKE-KEEP solution/data/expected.json'),
      wrapped.replace(label,label+'\nextra content'),
      wrapped.replaceAll('solution/report.md','review/report.md')
    ])assert(check(text).damage)
    const historical={...request,header:{...h,edition:undefined}}
    assert(sectionResponse(wrapped,ticket.offer,historical).damage)
    return Buffer.from(wrapped)
  }})
  const result=await f.finish()
  assert.equal(result.mode,'COMPLETE')
  assert.equal(result.recovery.verificationRepairs,1)
  assert.equal(result.recovery.formatRepairs,0)
  const [bad,good]=checkExport(f).jobs.filter(j=>j.stage==='answer')
  assert(f.db.bytes(bad.result.original.sha256).toString().includes('\uec03'))
  assert.equal(find(good.result,'main.js').sha256,sha256(original))
  assert.equal(find(good.result,'report.md').sha256,sha256(retained))
})

test('a repeating syntax failure is identified by source, even as the report and ticket change',async t=>{
  const f=simulated(t,{protocol:2,edit(a,{header:h}){
    if(h.stage!=='answer')return
    find(a,'main.js').text='xs=>xs.map(x=>2h)'
    find(a,'report.md').text+=' revision '+h.revision
  }})
  const s=await f.finish()
  assert.equal(s.mode,'HOLD')
  assert.equal(s.recovery.verificationRepairs,1)
  assert.equal(s.counts.accepted,0)
  assert.equal(f.sends.length,3)
  assert.equal(f.db.audit().log.filter(e=>e.event==='REPAIR_DUE').length,1)
})

for(const broken of [false,true])test('an unchanged referral stops before a second review'+
    (broken?' even after an intervening repair':''),async t=>{
  const f=simulated(t,{protocol:2,alterHost(a,{header:h}){
    if(h.stage==='review'&&h.revision===1){
      a.hold='Justify the endpoint of the proof.'
      Object.assign(a.data,{verdict:'revise-answer',focus:'proof',anchor:'A passage to review.'})
    }
  },edit(a,{header:h}){
    if(h.stage!=='answer'||h.revision===1)return
    if(broken&&h.revision===2)delete a.data.limitations
    // Neither file order nor regenerated evidence constitutes a correction.
    a.files.reverse()
    for(const x of a.files)x.keep=true
  }})
  const s=await f.finish()
  assert.equal(s.mode,'HOLD')
  assert.match(s.hold,/repeats/)
  assert.equal(s.counts.accepted,0)
  assert.equal(s.recovery.targetedRevisions,1)
  assert.equal(s.recovery.packageRepairs,Number(broken))
  assert.equal(f.db.audit().jobs.filter(j=>j.stage==='review').length,1)
  assert.equal(f.sends.length,3+Number(broken))
  const path=join(f.folder,'history')
  exportStudy(f.db,path)
  assert.equal(verifyExport(path).replayedAcceptances,0)
})

test('a report-only amendment reuses the program and predictions but never the verifier log',async t=>{
  const f=simulated(t,{protocol:2,alterHost(a,{header:h}){
    if(h.stage==='review'&&h.revision===1){
      a.hold='Confidential calculation.'
      Object.assign(a.data,{verdict:'revise-answer',focus:'measurement',anchor:'A passage to review.'})
      a.files.push({name:'witness/claim.json',text:'{"index":0,"value":4}'},
        {name:'witness/measure.js',text:'xs=>xs.map(x=>x.length)'})
    }
  },edit(a,{header:h}){
    if(h.stage==='answer'&&h.revision>1){
      find(a,'report.md').text+=' A new derivation.'
      find(a,'main.js').keep=find(a,'expected.json').keep=true
    }
  }})
  const s=await f.finish()
  assert.equal(s.recovery.targetedRevisions,1)
  assert.equal(s.recovery.packageRepairs,0)
  const a=checkExport(f)
  const [before,after]=a.jobs.filter(j=>j.stage==='answer')
  assert.equal(find(before.result,'main.js').sha256,find(after.result,'main.js').sha256)
  assert.notEqual(find(before.result,'verification.json').sha256,find(after.result,'verification.json').sha256)
  const prompt=sectionPrompt({offer:key()},f.requests.get(after.offers[0].id),'result.md')
  assert(!prompt.includes('Confidential calculation')&&!prompt.includes('witness/')&&!prompt.includes('wake-verification.json'))
  a.log.find(e=>e.event==='AUTO_RECHECK').focus='domain'
  assert.throws(()=>validateLedger(a,reproducible,f.db.bytes),/actual review/)
})

test('private controls are never forwarded to a peer or reviewer and all four programs certify them',async t=>{
  for(const provided of [false,true]){
    const row=[8675309,9,-3,2]
    const validation=provided?[{cases:[row,[9,-111]],expected:[8675317,-102]}]:undefined
    const f=simulated(t,{protocol:2,validation})
    await f.finish()
    const a=checkExport(f)
    const proofs=[]
    for(const j of a.jobs){
      const request=f.requests.get(j.offers[0].id)
      assert(!request.files.some(x=>x.name.endsWith('holdout.json')))
      assert(!JSON.stringify(request).includes(provided?'8675309,9,-3,2':'42,-39,6,-2,0'))
      const data=JSON.parse(f.db.bytes(j.result.dataSha))
      if(data.verification)proofs.push(data.verification)
    }
    assert.equal(proofs.length,4)
    for(const req of f.requests.values())for(const proof of proofs){
      assert(!JSON.stringify(req).includes(proof.withheld.commitment))
      assert(!JSON.stringify(req).includes(proof.withheld.output))
    }
    assert.equal(new Set(proofs.map(x=>x.withheld.commitment)).size,1)
    assert.equal(new Set(proofs.map(x=>x.program)).size,4)
  }
})

test('a missing field can reuse intact decoded files without recovering data from malformed text',async t=>{
  const f=simulated(t,{protocol:2,edit(a,{header:h}){
    if(h.stage!=='answer')return
    if(h.revision===1)delete a.data.method
    else a.files.forEach(f=>{f.keep=true})
  }})
  const s=await f.finish()
  assert.equal(s.recovery.formatRepairs,1)
  const state=checkExport(f)
  const [bad,repaired]=state.jobs.filter(j=>j.stage==='answer')
  assert.equal(bad.result.reusable,'partial')
  assert.equal(repaired.header.amendment.job,bad.id)
  const actual=f.db.bytes(repaired.result.original.sha256).toString()
  assert.equal(actual.split('WAKE-KEEP').length-1,3)
  assert(!actual.includes('WAKE-JS'))
})

test('a manual revision cannot project a quarantined envelope as a reusable author file',()=>{
  const h={...header,amendment:{kind:'revision',original:{},files:[{name:'unmodified.json'}]}}
  const request=packet(h,[{name:'amendment/original.json',text:'{}'},
    {name:'amendment/files/unmodified.json',text:'DO-NOT-RELAY'}])
  const body=sectionPrompt(ticket,request,'private.md')
  assert(!body.includes('DO-NOT-RELAY')&&!body.includes('unmodified.json'))
})

test('further referrals require distinct, located issues and stop at the round limit',async t=>{
  for(const [limit,focus] of [[0,['none']],[2,['proof','accounting','proof']],
    [4,['accounting','accounting','measurement','complexity']],
    [6,['proof','domain','ties','accounting','implementation','evidence','complexity']]]){
    const f=simulated(t,{protocol:2,edit(a,{header:h}){
      if(h.stage==='answer')find(a,'report.md').text+='\nIndependent derivation '+h.revision
    },alterHost(a,{header:h}){
      if(h.stage!=='review'||h.revision>focus.length)return
      const kind=focus[h.revision-1]
      a.hold='A specific review finding.'
      Object.assign(a.data,{verdict:'revise-answer',focus:kind,anchor:'Independent derivation '+h.revision})
      if(kind==='measurement')a.files.push({name:'witness/claim.json',text:'{"index":0,"value":4}'},
        {name:'witness/measure.js',text:'xs=>xs.map(x=>x.length)'})
    }})
    const s=await f.finish()
    const completed=limit===focus.length
    assert.equal(s.recovery.targetedRevisions,limit)
    assert.equal(s.recovery.operatorRevisions,0)
    assert.equal(s.counts.accepted,Number(completed))
    assert.equal(s.mode,completed?'COMPLETE':'HOLD')
    if(completed)checkExport(f)
    else assert.equal(f.db.audit().jobs.filter(j=>j.stage==='answer').length,limit+1)
  }
})

test('reordering the same incorrect witness never consumes a second referee repair',async t=>{
  const f=simulated(t,{protocol:2,alterHost(a,{header:h}){
    if(h.stage!=='review')return
    a.hold='Observed a count discrepancy'
    Object.assign(a.data,{verdict:'revise-answer',focus:'measurement',anchor:'A passage to review.'})
    const pair=[{name:'witness/claim.json',text:'{"index":0,"value":2}'},
      {name:'witness/measure.js',text:'a=>a.map(()=>1)'}]
    a.files.push(...(h.revision===1?pair:pair.reverse()))
  }})
  const s=await f.finish()
  assert.equal(s.mode,'HOLD')
  assert.equal(s.counts.accepted,0)
  assert.equal(s.recovery.verificationRepairs,1)
  assert.equal(s.recovery.targetedRevisions,0)
  assert.equal([...f.requests.values()].filter(x=>x.header.stage==='review').length,2)
  assert.equal(f.db.audit().jobs.filter(j=>j.stage==='answer').length,1)
})

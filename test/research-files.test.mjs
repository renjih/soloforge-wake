import assert from 'node:assert/strict'
import test from 'node:test'
import {zipSync} from 'fflate'
import {fileSubmission,researchNames} from '../tools/research-files.mjs'
import {workspaceMail,emailPort,mailBody,inputText} from '../tools/gemini-email.mjs'
import {key} from '../src/runs/state.mjs'
import {fixture,step} from './research-fixture.mjs'
import {unpack} from '../tools/study-zip.mjs'
import {sha256} from '../src/research/files.mjs'
import {fileHistory} from '../tools/file-history.mjs'

const spec={client:'gemini-email',account:'a@example.invalid',mailLink:'link_fixture',handoff:'research-files'}
const docType='application/vnd.google-apps.document'
const archive=entries=>Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([k,v])=>[k,Buffer.from(v)]))))
const text=(body,data)=>Buffer.from('\uFEFF'+body+'\r\nWAKE-BEGIN\r\n'+JSON.stringify(data)+'\r\nWAKE-END\r\n')
const meta=(t,req,data={},files=[])=>({final:true,offer:t.offer,answer:{challenge:req.header.challenge,hold:'',data,files}})
function fake(t,fixtureFiles){
  const ids=fixtureFiles.map(()=>key())
  const names=fixtureFiles.map(x=>x.name)
  return {fixture:true,async call(tool,args){
    switch(tool){
      case 'google_drive.search':
        assert(names.every(n=>args.special_filter_query_str.includes("name = '"+n+"'")))
        return {results:fixtureFiles.map((f,i)=>({title:f.name,id:ids[i]}))}
      case 'google_drive.get_file_metadata':{
        const idx=ids.indexOf(args.fileId),f=fixtureFiles[idx]
        return {id:ids[idx],title:f.name,created_time:new Date(t.now()).toISOString(),
          modified_time:new Date(t.now()).toISOString(),shared:!!f.shared,mime_type:f.format,
          size:f.bytes.length,sha256_checksum:f.format===docType?undefined:f.digest??sha256(f.bytes),
          permissions:[{role:'owner',type:'user',emailAddress:spec.account}]}
      }
      case 'google_drive.get_document':return {documentId:args.document_id,
        revisionId:sha256(fixtureFiles[ids.indexOf(args.document_id)].bytes)}
      case 'google_drive.fetch':{
        const idx=ids.findIndex(id=>args.url.includes('/'+id+'/'))
        return {b64_string:fixtureFiles[idx].bytes.toString('base64')}
      }
      case 'google_drive.get_profile':case 'gmail.get_profile':return {email:spec.account}
      default:throw Error('Unexpected call '+tool)
    }
  }}
}
test('real port format waits on empty and unsigned Markdown and admits a single bound original',async t=>{
  const f=fixture(t,{cap:1,routes:{host:['localA'],peer:['gemini-email']}})
  step(f)
  const ticket=f.db.offer(),request=f.db.stage(ticket),name=researchNames(ticket)[0]
  const file={name,format:docType,bytes:Buffer.from('\uFEFF')}
  const apps=fake(f,[file]),calls=[]
  const g=workspaceMail(spec,{call(name,args){calls.push(name);return apps.call(name,args)}})
  const port=emailPort({db:f.db,spec,now:f.now},{...g,fixture:true})
  for(const signal of [{type:'prepared',id:key()},{type:'marker-dispatch',id:ticket.offer},{type:'sent',id:key()}])
    assert(f.db.signal(ticket,signal))
  assert(inputText(ticket,request,spec.handoff).includes(name))
  const body=mailBody(ticket,key(),'peerCheck',spec.handoff)
  assert(body.includes(name)&&!body.includes(request.header.challenge))
  assert.equal(await port.read(f.db.pending()),null)
  assert(f.db.pending().staged.writingAt)
  calls.length=0
  for(let i=0;i<3;i++)assert.equal(await port.read(f.db.pending()),null)
  assert.deepEqual(calls,Array(3).fill('google_drive.get_document'))
  assert.equal(await port.read(f.db.pending()),null)
  assert(calls.includes('google_drive.fetch'))
  assert.equal(await port.read(f.db.pending()),null)
  file.bytes=Buffer.from('A report in preparation')
  assert.equal(await port.read(f.db.pending()),null)
  assert.equal(f.db.pending().claimed,false)
  file.bytes=text('# Ready',meta({...ticket,offer:key()},request))
  await assert.rejects(port.read(f.db.pending()),/Unbound/)
  file.bytes=text('# Ready',meta(ticket,request))
  const result=await port.read(f.db.pending())
  const claim=f.db.take(ticket,result.provenWorker)
  assert.equal(f.db.receive(claim.ticket,result.receipt),'RECEIVED')
  assert.equal(f.db.receive(claim.ticket,result.receipt),'DUPLICATE')
  f.db.process()
  assert.equal(f.db.status().stage,'plan')
  const log=f.db.audit().log
  for(const name of ['artifact','verified-file','delivered'])
    assert.equal(log.filter(e=>e.type===name&&e.offer===ticket.offer).length,1)
  const state=f.db.audit(),row=fileHistory(state).rows[0]
  assert.equal(row.name,name)
  assert.equal(row.providerModelStart,null)
  state.log.find(e=>e.type==='verified-file').evidence.sha256=sha256('different bytes')
  assert.throws(()=>fileHistory(state),/Mismatched|differs/)
})

test('soft line breaks preserve a complete body and a foreign challenge never authorizes a receipt',()=>{
  const offer=key(),challenge=key()
  const header={final:true,offer,answer:{challenge,hold:'',data:{},files:[]}}
  const b=Buffer.from(['# A','B','WAKE-BEGIN',JSON.stringify(header),'WAKE-END'].join('\u000b'))
  assert.equal(JSON.parse(fileSubmission(b,'reverse',offer,challenge)).files[0].text,'# A\nB')
  assert.throws(()=>fileSubmission(b,'reverse',offer,key()),/Unbound/)
  delete header.answer.challenge
  assert.throws(()=>fileSubmission(text('A',header),'reverse',offer,undefined),/Unbound/)
})

test('an external report and a ZIP must agree, and wrong data, digest or permissions cannot advance',async t=>{
  const f=fixture(t,{routes:{host:['localA'],peer:['gemini-email']}})
  step(f);step(f);step(f)
  const ticket=f.db.offer(),request=f.db.stage(ticket)
  const [md,zip]=researchNames(ticket)
  assert.match(md,/-R01-Gemini-v01\.md$/)
  const control=meta(ticket,request)
  const report='Markdown report\n'
  const entry={name:md,format:'text/markdown',bytes:Buffer.from(report)}
  const zipFile={name:zip,format:'application/zip',bytes:archive({
    'wake.json':JSON.stringify(control),'solution/report.md':report,
    'solution/source/main.js':'a=>a','solution/data/expected.json':'[1,2]','solution/data/bytes.bin':[0,255]})}
  const read=()=>workspaceMail(spec,fake(f,[entry,zipFile])).original(ticket,0,request)
  const final=await read()
  assert.equal(JSON.parse(final.raw).files.length,4)
  assert.equal(JSON.parse(final.raw).files.at(-1).base64,'AP8=')
  entry.bytes=Buffer.from('wrong file')
  await assert.rejects(read(),/differs/)
  entry.bytes=Buffer.from(report)
  zipFile.shared=true
  await assert.rejects(read(),/Unverified/)
  zipFile.shared=false
  zipFile.digest=sha256('other')
  await assert.rejects(read(),/mismatch/)
  assert.equal(f.db.status().stage,'answer')
  assert.equal(fileSubmission(text('Document',control),'answer',ticket.offer,request.header.challenge),
    JSON.stringify({...control.answer,files:[{name:'solution/report.md',text:'Document'}]}))
})

test('ZIP checks reject traversal, overlapping case, shortened files, bad CRC and expansion past the cap',()=>{
  const good=archive({'table/a.csv':'id,score\n1,2','note.md':'OK'})
  assert.equal(unpack(good)[0].text,'id,score\n1,2')
  assert.throws(()=>unpack(good,{limit:6}),/limit/)
  assert.throws(()=>unpack(good.subarray(0,-8)))
  assert.throws(()=>unpack(archive({'../x':'file'})))
  assert.throws(()=>unpack(archive({'Name.md':'one','name.md':'two'})))
  good[30+'table/a.csv'.length]^=7
  assert.throws(()=>unpack(good))
})

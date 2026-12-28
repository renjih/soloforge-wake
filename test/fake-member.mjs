// Executable test double. Emits provider-shaped terminal events to real OS pipes.
// It has no network calls or account access. Never count it as live model work.
import {createHash} from 'node:crypto'
import {appendFileSync, readFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {control} from './control-workloads.mjs'

const enteredAt=Date.now()
const [client, ledger, fault='',delay='0'] = process.argv.slice(2)
const body=readFileSync(0,'utf8')
const text=client==='codex'?body:JSON.parse(body).message.content
const {header,files:input}=JSON.parse(text.split('\nRequest ').at(-1))
const {stage,details,challenge,id,round}=header
const execution=createHash('sha256').update(challenge).digest('hex')
appendFileSync(ledger,JSON.stringify({id,client,execution,enteredAt})+'\n')
const emit=x=>process.stdout.write(JSON.stringify(x)+'\n')
if (client==='codex') {
  emit({type:'thread.started',thread_id:execution})
  emit({type:'turn.started'})
} else emit({event:'init',session_id:execution})
await wait(Number(delay))
const data={}
const testCase=control(round,stage)
const files=[]
for (const label of details.requiredFields??[]) data[label]='Offline fixture '+id+' '+label
if (stage==='plan') data.question=testCase.question
if (stage==='plan' && !header.amendment) {
  if (fault==='alias') data.method=data.conclusion=data.hypothesis
  if (fault==='parameters') data.question='Test the same setting at level '+round+'.'
}
if (stage==='plan' && fault==='parameters' && round===1)
  data.question='Test the same setting at level 1.'
if (details.verdicts) data.verdict=details.verdicts[0]
if (details.route?.required) for (const name of [...details.route.required,'response'])
  (data.route??={})[name]=id+' test '+name
for (const name of details.requiredFilePrefixes??[]) {
  const path=name.endsWith('report') ? name+'.md':name
  let content='Test fixture, no model. '+id+' '+path
  if (path.endsWith('task.md')) content=data.question
  if (path.endsWith('cases.json')) content=JSON.stringify(testCase.rows)
  if (path.endsWith('main.js')) content=testCase.source
  if (path.endsWith('expected.json')) content=JSON.stringify(testCase.expected)
  if (fault==='missing-file' && stage==='answer' && !header.amendment && path.endsWith('main.js')) continue
  files.push({name:path,text:content})
}
if (fault==='report-prefix' && stage==='plan' && !header.amendment)
  files.find(f=>f.name.endsWith('/report.md')).name+='-missing'
if (fault==='copied-review' && stage==='reverse' && !header.amendment)
  files.find(f=>f.name.endsWith('/report.md')).text=input.find(f=>f.name==='review/review/report.md').text
if (fault==='binary' && stage==='answer') {
  const bytes=Buffer.alloc(1048576)
  for (let i=0;i<bytes.length;i++) bytes[i]=(i*31+round)%256
  files.push({name:'solution/data/full-sample.bin',base64:bytes.toString('base64')})
  files.push({name:'solution/notes.md',text:'Complete report attachment.\r\n'.repeat(12000)})
}
// Deliberately wrong but internally reproducible. An isolated disagreement
// may be investigated once. The protocol cannot select a scientific verdict.
if (round===1 && (fault==='persistent' && stage==='answer' ||
    fault==='split' && ['answer','review'].includes(stage) ||
    fault==='outlier-'+stage && header.revision===1)) {
  files.find(f=>f.name.endsWith('main.js')).text='xs=>xs.map(a=>a.reduce((s,x)=>s+x,1))'
  files.find(f=>f.name.endsWith('expected.json')).text=JSON.stringify(testCase.expected.map(x=>x+1))
}
if (['outlier-plan','refer','repeat-referral','two-referrals'].includes(fault) && stage==='plan' && header.amendment?.kind==='revision') {
  const original=JSON.parse(input.find(f=>f.name==='amendment/original.json').text)
  for(const name of ['question','hypothesis','baseline','prediction','control','boundary']) data[name]=original[name]
  for(const f of files.filter(f=>f.name.startsWith('question/')))
    f.text=input.find(o=>o.name==='amendment/files/'+f.name).text
}
let hold=''
if(round===1&&stage==='review'&&fault==='two-referrals'&&header.revision<=2){
  hold='Private reviewer notes for the ledger.'
  data.verdict=header.revision===1?'revise-plan':'revise-answer'
}
if(round===1&&stage==='review'&&(fault==='repeat-referral'||
    header.revision===1&&['refer','ordinary-hold'].includes(fault))){
  hold='The sealed summary has an incorrect count.'
  data.verdict=fault==='ordinary-hold'?'dispute':'revise-plan'
}
const raw=JSON.stringify({challenge,hold,data,files})
if (client==='codex') {
  emit({type:'item.completed',item:{type:'agent_message',text:raw}})
  emit({type:'turn.completed'})
} else {
  emit({event:'result',result:{conversation_id:execution,status:'SUCCESS',response:raw}})
}

// Local diagnostics and controls. Never contact a provider, start a host,
// display IDs or derive a dispatch operation from an unresolved reservation.
import {DatabaseSync} from 'node:sqlite'
import {openSync,readSync,closeSync,fstatSync,lstatSync,existsSync,realpathSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {openHandoff} from '../src/wake.mjs'
import {owner} from '../src/handoff.mjs'
import {summary} from '../src/runs/state.mjs'
import {millis} from '../src/shared/time.mjs'
import {agentNames} from '../src/identity/pair.mjs'

const usage='Usage: node tools/wake30.mjs status|pause|resume file.wake.sqlite or stop file.wake.sqlite --confirm.'
const modes={ACTIVE:'active',PAUSED:'paused',STOPPED:'stopped',COMPLETE:'complete',EXPIRED:'expired'}
const stages={
  ASK_READY:['WAIT_SEND','waiting to dispatch'],
  ASK_RESERVED:['WAIT_SEND','request reserved, check delivery before any resend'],
  MARKER_READY:['WAIT_WAKE','request stored, waiting to send marker'],
  MARKER_RESERVED:['WAIT_WAKE','marker reserved, verify delivery and do not resend'],
  WAIT_RESULT:['WAIT_RESULT','waiting for result and acceptance evidence']




}
const allowed={pause:['ACTIVE'],resume:['PAUSED'],stop:['ACTIVE','PAUSED']}
const need=ok=>{if(!ok)throw Error('Cannot verify a unique Wake30 task.')}
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,90}$/.test(x)
const integer=Number.isSafeInteger

function validate(id,s){
  need(s?.owner===owner&&s.profile==='continuous'&&s.rounds===30&&s.route==='dedicated'&&
    typeof id==='string'&&/^[A-F0-9]{20}$/.test(id)&&id===s.run&&
    [s.project,s.workspace,s.conversationId,s.anchor].every(validId)&&s.project.length<=80&&s.workspace.length<=80&&
    [s.a,s.b].every(x=>typeof x==='string'&&/^[1-9]\d{0,31}$/.test(x))&&s.a!==s.b&&s.agents)
  agentNames(s.agents)
  const deadline=millis(s.until),done=s.mode==='COMPLETE'
  need(Object.hasOwn(modes,s.mode)&&integer(s.round)&&s.round>=1&&s.round<=30&&
    integer(s.revision)&&s.revision>=0&&integer(s.created)&&integer(s.changed)&&
    s.created<=s.changed&&s.changed<deadline&&deadline-s.created<=86400000)
  if(done)need(s.round===30&&s.outbox===null&&s.phase==='ACCEPTED')
  else need(s.outbox?.round===s.round&&Object.hasOwn(stages,s.outbox.stage)&&stages[s.outbox.stage][0]===s.phase)
  const count=done?30:s.round-1
  const receipts=s.receipts??[]
  need(Array.isArray(s.ids)&&s.ids.length===2*count+Number(['WAIT_WAKE','WAIT_RESULT'].includes(s.phase))&&
    new Set(s.ids).size===s.ids.length&&Array.isArray(receipts)&&receipts.length===count&&
    receipts.every((r,i)=>r.round===i+1&&r.source==='EVENT'&&r.cloud?.turnId&&r.cloud.eventId&&
      s.claims?.[(i+1)+'-ACCEPT']==='LOCAL'))
  for(const rows of [s.lookups??[],s.reissues??[]]){
    need(Array.isArray(rows)&&rows.length<=s.round&&new Set(rows.map(x=>x.round)).size===rows.length&&
      rows.every(x=>integer(x.round)&&x.round>=1&&x.round<=s.round&&integer(x.at)&&x.at>=s.created&&x.at<=s.changed))
  }
}

// Read-only first, including for writes. Refuse empty files, aliases, WAL
// databases and foreign schemas (including triggers) before opening RunStore.
function inspect(path){
  need(path.endsWith('.wake.sqlite')&&realpathSync(path)===path&&
    !['-wal','-shm','-journal'].some(suffix=>existsSync(path+suffix)))
  const file=lstatSync(path,{bigint:true})
  need(file.isFile()&&file.nlink===1n&&!file.isSymbolicLink())
  const fd=openSync(path,'r'),header=Buffer.alloc(20)
  try{
    const st=fstatSync(fd,{bigint:true})
    need(file.ino===st.ino&&file.dev===st.dev&&readSync(fd,header)===20&&
      header.toString('ascii',0,16)==='SQLite format 3\0'&&header[18]===1&&header[19]===1)
  }finally{closeSync(fd)}
  const db=new DatabaseSync(path,{readOnly:true})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    const schema=db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type LIMIT 3').all()
    need(schema.length===2&&schema[0].type==='index'&&schema[0].name==='sqlite_autoindex_runs_1'&&
      schema[1].type==='table'&&schema[1].name==='runs'&&
      schema[1].sql==='CREATE TABLE runs(id TEXT PRIMARY KEY, entry TEXT NOT NULL)')
    const rows=db.prepare('SELECT id,entry FROM runs LIMIT 2').all()
    need(rows.length===1)
    const {id,entry}=rows[0],state=JSON.parse(entry)
    validate(id,state)
    return {file,entry,state}
  }finally{db.close()}
}

function describe(s,time,op){
  const {mode}=summary(s,time)
  const deadline=millis(s.until),left=Math.max(0,Math.ceil((deadline-time)/1000))
  const lookups=s.lookups?.length??0,reissues=s.reissues?.length??0
  return [
    'Local task '+modes[mode]+', round '+s.round+'/30, accepted '+(s.receipts?.length??0)+'/30.',
    'Current stage is '+(s.outbox?stages[s.outbox.stage][1]:'all results accepted')+'.',
    'Last change at '+new Date(s.changed).toISOString()+', remaining '+left+' seconds, '+(time>=deadline?'expired':'unexpired')+'.',
    'Recovery reservations '+(lookups+reissues)+', with 503 reissues = '+reissues+' and event lookups = '+lookups+'. Successes and unrecorded retries are unknown.',
    'Local records cannot confirm host connectivity, cloud state or listener activity.',
    ...(op==='resume'?['Local permission restored. Verify the checkpoint on the original host. This does not start the host or resend pending messages.']:[]),
    ...(['pause','stop'].includes(op)?['Only future local actions are restricted. Pending requests may complete. Cloud listeners are unchanged.']:[])






  ].join('\n')
}

export function wake30(args,now=Date.now){
  const [op,name,flag]=args
  if(!(op==='status'||Object.hasOwn(allowed,op))||!name||
     (op==='stop'?args.length!==3||flag!=='--confirm':args.length!==2))throw Error(usage)
  try{
    const path=resolve(name),before=inspect(path),s=before.state,time=now()
    if(op==='status')return describe(s,time,op)
    need(allowed[op].includes(summary(s,time).mode))
    // RunStore.update acquires BEGIN IMMEDIATE before asking for the time.
    // Recheck identity, schema, cardinality, revision and expiry under that lock.
    let checkedAt
    const api=openHandoff(path,{now:()=>{
      const current=inspect(path)
      checkedAt=now()
      need(current.file.ino===before.file.ino&&current.file.dev===before.file.dev&&
        current.entry===before.entry&&allowed[op].includes(summary(s,checkedAt).mode))
      return checkedAt
    }})
    try{
      const {mode,changed}=api.control({project:s.project,run:s.run},op.toUpperCase())
      return describe({...s,mode,changed},checkedAt,op)
    }finally{api.close()}
  }catch{
    throw Error('Operation unconfirmed. Use status to verify the dedicated Wake30 file, task state and expiry. If the file is busy or changed, check again later.')
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(wake30(process.argv.slice(2)))}
  catch(e){console.error(e.message);process.exitCode=1}
}

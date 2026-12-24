import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

// Input is the complete, run-scoped list from all pages, in any order.
// Task state does not establish whether the clients operated unattended.
export function checkOffhand(tasks, {run,rounds=10,initial=17,peer='google'}={}) {
  if(typeof run!=='string'||!/^[A-Z0-9]{8,24}$/.test(run)||!Array.isArray(tasks)||
    !Number.isInteger(rounds)||rounds<1||rounds>10||!Number.isSafeInteger(initial)||
    initial<1||(initial+1)*2**(rounds-1)>10000||!['google','gemini'].includes(peer))
    throw Error('invalid input')
  const ids=new Set(), byTitle=new Map(), rows=[]
  for(const t of tasks) {
    if(typeof t?.uuid!=='string'||!t.uuid.trim()||t.uuid.trim()!==t.uuid||ids.has(t.uuid.toLowerCase())||
      typeof t.title!=='string'||byTitle.has(t.title))throw Error('missing or duplicate identity')
    ids.add(t.uuid.toLowerCase())
    byTitle.set(t.title,t)
  }
  let value=initial,waiting=null
  outer:for(let n=1;n<=rounds;n++){
    for(const kind of ['ASK','RESULT']){
      const ask=kind==='ASK', title=['SFW1',run,n,kind].join(' ')
      const t=byTitle.get(title)
      if(!t){waiting={round:n,kind,status:'missing'};break outer}
      byTitle.delete(title)
      // Live list_todos returns assignedBy as { agent, at }. Retain support
      // for the earlier normalized string representation used in exports.
      const from=typeof t.assignedBy==='string'?t.assignedBy:t.assignedBy?.agent
      if(from!==(ask?'chatgpt':peer)||t.assignedTo!==(ask?peer:'chatgpt')||
         t.details!==String(ask?value:value*2))throw Error('wrong handoff at round '+n)
      if(t.status!=='done'){
        if(t.isDone!==false||!['open','in_progress'].includes(t.status))throw Error('invalid status')
        waiting={round:n,kind,status:t.status}
        break outer
      }
      if(t.isDone!==true||t.agentNote!==(ask?'':'ACCEPT ')+String(value*2))
        throw Error('bad completion at round '+n)
    }
    rows.push({round:n,ask:value,result:value*2})
    value=value*2+1
  }
  if(byTitle.size)throw Error('unexpected task or non-contiguous run')
  return {rows,waiting,tasksComplete:rows.length===rounds}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const {RUN,ROUNDS,INITIAL,PEER}=process.env
    const out=checkOffhand(JSON.parse(readFileSync(0,'utf8')),{
      run:RUN,rounds:Number(ROUNDS||10),initial:Number(INITIAL||17),peer:PEER||'google'})
    console.log(JSON.stringify(out))
    if(!out.tasksComplete)process.exitCode=2
  } catch {console.error('Invalid task evidence or parameters');process.exitCode=1}
}

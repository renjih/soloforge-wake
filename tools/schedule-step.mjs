// Private local IPC. No credentials or external calls. An issued command is
// reserved, never evidence of delivery. Supply a fresh snapshot to verify it.
import {readFileSync} from 'node:fs'
import {openHandoff} from '../src/wake.mjs'
import {wakePlan} from '../src/scheduler/plan.mjs'
const input=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))
let api
try{
  const {op,path,ref,data,settings}=input
  if(op==='plan'){
    console.log(JSON.stringify(wakePlan(input.pair,input.job,input.mail,input.anchor)))
  }else{
    api=openHandoff(path)
    let result,command
    if(op==='start')result=api.start(settings)
    else if(op==='reserve'){
      const handoff=c=>{command=c}
      result=await api.dispatch(ref,{inspect:()=>data,sendAsk:handoff,sendMarker:handoff})
      if(command)result={...result,decision:'RESERVED',attempted:false}
    }else if(op==='verify')result=api.verify(ref,data)
    else if(op==='event')result=api.event(ref,data)
    else if(op==='state')result=api.status(ref)
    else if(op==='stop')result=api.control(ref,'STOP')
    else throw Error('Unknown operation')
    console.log(JSON.stringify({result,command,ticket:api.ticket(ref)}))
  }
}catch(e){console.error(e.message);process.exitCode=1}
finally{api?.close()}

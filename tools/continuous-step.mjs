// Meant for private, authenticated local transport only. Input is never a message.
import {openHandoff} from '../src/wake.mjs'
import {sqliteStep} from './fast-connect.mjs'
import {continuousPlan} from './continuous-plan.mjs'
import {readFileSync} from 'node:fs'
const x=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))
let api
try{
  if(x.op==='plan')console.log(JSON.stringify(continuousPlan(x.cfg)))
  else {
    api=openHandoff(x.path)
    const ref=x.op==='start'?x.settings:x.ref
    let reply
    if(x.op==='checkpoint'||x.op==='state'){
      const result=x.op==='checkpoint'?api.checkpoint(ref):api.status(ref)
      const {project,run,round,revision}=result
      reply={result,ticket:{project,run,round,revision}}
    }
    else if(['PAUSE','RESUME','STOP'].includes(x.op))reply={result:api.control(ref,x.op),ticket:api.ticket(ref)}
    else {
      reply=await sqliteStep(api)({...x,ref})
      if(reply.result.revision!==reply.ticket.revision||reply.result.round!==reply.ticket.round)
        throw Error('Stale transaction')
    }
    console.log(JSON.stringify(reply))
  }
}catch(e){console.error(e.message);process.exitCode=1}
finally{api?.close()}

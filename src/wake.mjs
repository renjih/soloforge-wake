import {handoff,owner} from './handoff.mjs'
import {RunStore} from './storage/run-store.mjs'
export {openResearch} from './research/controller.mjs'

// Explicit opt-in. No timer, network, credentials or implicit cloud binding.
export function openHandoff(path,{now=Date.now}={}){
  if(typeof path!=='string'||(path!==':memory:'&&!path.endsWith('.wake.sqlite'))||
    typeof now!=='function')throw Error('Use a private .wake.sqlite database')
  return handoff({store:new RunStore(path,owner),now})
}

import {handoff,owner} from './handoff.mjs'
import {RunStore} from '../wake/storage/run-store.mjs'

// Explicit opt-in. No timer, network, credentials or implicit cloud binding.
export function openHandoff(path,{now=Date.now}={}){
  if(typeof path!=='string'||(path!==':memory:'&&!path.endsWith('.wake.sqlite'))||
    typeof now!=='function')throw Error('Use a private .wake.sqlite database')
  return handoff({store:new RunStore(path,owner),now})
}

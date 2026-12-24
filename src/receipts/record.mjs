import {verifyPair} from '../identity/pair.mjs'
import {millis} from '../shared/time.mjs'

export function recordResult(data,db,now=new Date().toISOString()){
  const {provider,event,pair,rosters,registry,source}=data
  const at=millis(now)
  verifyPair(pair,rosters)
  if(!pair.agents||pair.workspace!==provider.workspace||pair.ids.chatgpt!==provider.receiverId||
    !registry.every(x=>x.workspace===pair.workspace&&x.a===pair.ids.chatgpt&&x.b===pair.ids.gemini&&
      x.agents.chatgpt===pair.agents.chatgpt&&x.agents.gemini===pair.agents.gemini)||
    provider.paused!==false||provider.observedAt===undefined||millis(provider.observedAt)>at||
    at-millis(provider.observedAt)>60000)throw Error('Stale or unverified snapshot')
  return db.receive({registry,provider,event,source,now})
}

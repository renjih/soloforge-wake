import {requestFor} from '../protocol/ask.mjs'
import {validateSnapshot,markerCount} from '../relay/snapshot.mjs'

// Only the first reservation's trusted MCP failure is admissible. Regenerate
// the command from local state. Neither mail nor DM supplies arguments.
export function reissueAsk(s,t,input){
  const f=input.failure,box=s.outbox
  if(s.profile!=='continuous'||box?.stage!=='ASK_RESERVED'||box.round!==s.round||
    box.reissued||f?.operation!=='send_direct_message'||f.status!==503||
    f.code!=='unlisted_code'||f.retryAfterMs!==2000||f.revision!==s.revision||
    !Number.isSafeInteger(f.at)||f.at<box.since||f.at+2000>t||t-box.since>900000||
    Date.parse(input.observedAt)<f.at+2000)return {decision:'HOLD'}
  const rows=validateSnapshot(s,input,t)
  const {key,marker,text}=requestFor(s)
  if(rows.length!==s.round*2-2||markerCount(s,input,marker)!==0||
    f.key!==key||f.text!==text||f.as!==s.agents.chatgpt||f.to!==s.agents.gemini)
    return {decision:'CONFLICT'}
  box.reissued=true
  ;(s.reissues??=[]).push({round:s.round,failed:f.at,at:t})
  s.changed=t
  return {decision:'REISSUED',command:{kind:'ASK',as:f.as,to:f.to,text,idempotency_key:key,
    conversationId:s.conversationId,workspace:s.workspace}}
}

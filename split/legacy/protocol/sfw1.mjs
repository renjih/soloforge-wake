import {agentNames} from '../identity/pair.mjs'
import {millis} from '../shared/time.mjs'

// A provider page still has its own 30-message cap. The continuous profile
// accepts an authenticated, assembled transcript including the anchor.
const legacy=Object.freeze({rounds:10,history:30})
const continuous=Object.freeze({rounds:30,history:61})
export function limits(profile){
  if(profile===undefined)return legacy
  if(profile==='continuous')return continuous
  throw Error('Unknown SFW1 profile')
}

// Verify an already scoped transcript, never infer a model run from delivery.
export function check(messages,run,rounds=10,agents,profile){
  const names=agentNames(agents)
  if(!Array.isArray(messages)||typeof run!=='string'||!/^[A-Z0-9]{8,24}$/.test(run)||!Number.isInteger(rounds)||rounds<1||rounds>limits(profile).rounds)
    throw Error('invalid input')
  const seen=new Set(), rows=[]
  let prev=-Infinity,value=17
  for(const m of messages){
    if(typeof m?.text!=='string')throw Error('invalid message')
    if(m.text.trim().split(/\s+/,2).join(' ')!=='SFW1 '+run)continue
    const pos=rows.length, n=1+Math.floor(pos/2), ask=pos%2===0
    const kind=ask?'ASK':'RESULT', expected=ask?value:value*2
    const when=millis(m.created_at)
    if(n>rounds||typeof m.message_id!=='string'||!m.message_id.trim()||m.message_id.trim()!==m.message_id||seen.has(m.message_id)||when<prev||
       m.sender!==(ask?names.chatgpt:names.gemini)||
       m.text!==['SFW1',run,n,kind].join(' ')+'\n'+expected)
      throw Error('invalid, extra or repeated message at position '+(pos+1))
    seen.add(m.message_id)
    rows.push({round:n,kind,value:expected,elapsedSeconds:pos?(when-prev)/1000:0})
    prev=when
    if(!ask)value=expected+1
  }
  return {rows,pairs:Math.floor(rows.length/2),transcriptComplete:rows.length===rounds*2}
}

import {agentNames} from '../identity/pair.mjs'
import {check} from '../protocol/sfw1.mjs'
export async function recoverAsk({run,round,number,send,read,agents}){
  const names=agentNames(agents)
  if(typeof run!=='string'||!/^[A-Z0-9]{8,24}$/.test(run)||!Number.isInteger(round)||round<1||round>10||
    !Number.isInteger(number)||number<1||number>=10000)throw Error('Invalid request')
  const marker='SFW1 '+run+' '+round+' ASK'
  const body=marker+'\n'+number
  const key='sfw-'+run+'-ask-'+round
  const inspect=async()=>{
    // The adapter must supply a complete run-scoped two-party history.
    const messages=await read()
    if(!Array.isArray(messages))throw Error('History unavailable')
    if(messages.some(m=>typeof m?.text!=='string'))throw Error('Invalid history')
    const scope=messages.filter(m=>m.text.trim().split(/\s+/,2).join(' ')==='SFW1 '+run)
    if(round>1){
      // Never synthesize a later round from an empty page or a wrong predecessor.
      let chain
      try {chain=check(scope,run,round,names)}catch{throw Error('Conflict')}
      if(chain.pairs<round-1||chain.rows[2*round-3].value+1!==number)throw Error('Conflict')
    }
    const matches=scope.filter(m=>{
      const [version,id,n,kind]=m.text.trim().split(/\s+/,4)
      if(version!=='SFW1'||id!==run)return false
      if(!/^(?:[1-9]|10)$/.test(n)||!['ASK','RESULT'].includes(kind))throw Error('Conflict')
      if(Number(n)>round||(Number(n)===round&&kind==='RESULT'&&
        !messages.some(x=>x.text===body&&x.sender===names.chatgpt)))throw Error('Conflict')
      return Number(n)===round&&kind==='ASK'
    })
    if(matches.length===0)return false
    if(matches.length!==1||matches[0].sender!==names.chatgpt||
      matches[0].text!==body||typeof matches[0].message_id!=='string'||!matches[0].message_id.trim())throw Error('Conflict')
    const id=matches[0].message_id
    if(id.trim()!==id||scope[2*round-2]!==matches[0]||scope.length>2*round)throw Error('Conflict')
    const result=scope[2*round-1]
    if(result&&(result.sender!==names.gemini||result.text!==marker.slice(0,-3)+'RESULT\n'+(number*2)||
      typeof result.message_id!=='string'||!result.message_id.trim()||result.message_id===id))throw Error('Conflict')
    return {id,done:!!result}
  }
  if(await inspect())return {state:'PREEXISTING'}
  let receipt
  try{const response=await send({text:body,idempotency_key:key})
    receipt=response?.message_id
  }catch{/* read back the exact request before considering any new action */}
  const actual=await inspect()
  if(!actual||(receipt!=null&&actual.id!==receipt))return {state:'UNCERTAIN'}
  if(actual.done)return {state:'ALREADY_RETURNED'}
  return {state:receipt?'OBSERVED':'RECOVERED',marker}
}

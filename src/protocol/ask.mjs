import {limits} from './sfw1.mjs'

// SFW1 demonstration protocol. Only the pinned arithmetic chain generates text.
export function requestFor({run,round,receipts,profile}){
  const previous=receipts?.at(-1)
  if(!/^[A-F0-9]{20}$/.test(run)||!Number.isInteger(round)||round<1||round>limits(profile).rounds||
     (round>1&&(!previous||previous.round!==round-1||!Number.isSafeInteger(previous.value))))
    throw Error('Missing previous result')
  const marker='SFW1 '+run+' '+round+' ASK'
  return {marker,text:marker+'\n'+(round===1?17:previous.value+1),key:'sfw-'+run+'-ask-'+round}
}

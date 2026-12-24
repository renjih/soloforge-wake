// A measured spacing is a planning input, not a platform guarantee.
// Never split into more signals or send a second marker to accelerate a run.
export function scheduleSlots({rounds,available,reuseAfterMs=null,minRoundMs=null}){
  if(!Number.isInteger(rounds)||rounds<1||rounds>10||!Number.isInteger(available)||available<0)
    throw Error('Invalid capacity')
  const dedicated=available>=rounds
  if(!dedicated&&(![reuseAfterMs,minRoundMs].every(x=>Number.isSafeInteger(x)&&x>0)||
     available*minRoundMs<reuseAfterMs))return {ready:false,reason:'INSUFFICIENT_SLOTS',slots:[]}
  const capacity=Math.min(available,rounds)
  return {ready:true,slots:Array.from({length:rounds},(_,i)=>({round:i+1,slot:1+i%capacity,
    previous:i<capacity?null:1+i-capacity})),dedicated}
}

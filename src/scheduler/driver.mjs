// The scheduler reacts only to a completed event turn. A clock never grants
// permission to advance. The injected host owns authentication and the stop gate.
export async function runSchedule(host,{rounds=10}={}){
  if(!Number.isInteger(rounds)||rounds<1||rounds>10)throw Error('Invalid schedule')
  let last=0
  for(let n=1;n<=rounds;n++){
    await host.check(n)
    await host.dispatch(n,'ASK')
    await host.check(n)
    await host.dispatch(n,'MARKER')
    const receipt=await host.awaitFinal(n)
    if(!receipt||receipt.round!==n||!Number.isSafeInteger(receipt.completedAt)||
      receipt.completedAt<=last)throw Error('No new receipt')
    await host.check(n)
    const saved=await host.record(n,receipt)
    if(saved?.decision!=='LOCAL_RECEIPT'||saved.acceptedRound!==n||
      saved.value!==receipt.value||saved.cloudAck!==false||
      (n===rounds?saved.mode!=='COMPLETE'||saved.stage!==null:saved.stage!=='ASK_READY'||saved.round!==n+1))
      throw Error('Unconfirmed handoff')
    last=receipt.completedAt
    await host.progress(n)
  }
  return {accepted:rounds,last}
}

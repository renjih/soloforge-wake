// No call to this observer can start an agent. Inspect only the dedicated
// worker's completed event turns. Deadline or missing event means stop.
export async function awaitReceipt({readTurns,scope,verify,check,now=Date.now,sleep,
  firstMs=65000,intervalMs=12000,budgetMs=420000}){
  if(![firstMs,intervalMs,budgetMs].every(v=>Number.isSafeInteger(v)&&v>0)||
    firstMs>=budgetMs||intervalMs<5000||budgetMs>900000)throw Error('Invalid observation window')
  const start=now()
  let delay=firstMs,reads=0
  while(now()-start+delay<budgetMs){
    await sleep(delay)
    await check()
    if(now()-start>=budgetMs)break
    const {thread,turns}=await readTurns()
    reads++
    if(thread!==scope.thread||!Array.isArray(turns))throw Error('Unexpected event thread')
    const candidates=turns.filter(t=>t.items?.[0]?.content?.[0]?.text?.includes(scope.run))
    const fresh=candidates.filter(t=>!scope.seen.has(t.id))
    if(fresh.length>1)throw Error('Overlapping turns')
    const t=fresh[0]
    if(t&&t.status!=='inProgress'){
      const receipt=verify(t,{...scope,actualThread:thread})
      if(now()-start>=budgetMs||scope.seenEvents.has(receipt.eventId))throw Error('Duplicate or late receipt')
      scope.seen.add(t.id);scope.seenEvents.add(receipt.eventId)
      return {...receipt,observedAt:now(),reads}
    }
    delay=intervalMs
  }
  throw Error('No final event receipt within budget')
}

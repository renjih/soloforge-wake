// No message or send port here. A thread notification is only a hint.
// Always verify the final turn, even after resuming or a missed hint.
export async function receiveTurn({scope,thread,check,verify,proofForRetry,now,sleep,
  readySignal,notice,started,timeoutMs=420000,resume=false}){
  const deadline=Math.min(scope.expires,started+timeoutMs)
  const polls=[]
  let delay=resume?0:65000,reported=false
  if(readySignal){
    // A host can supply a bounded, authenticated notification source.
    // A timeout or a miss only permits reading the existing thread.
    const hint=await readySignal({thread:scope.thread,job:scope.job,round:scope.round,
      until:Math.min(deadline,now()+90000)})
    if(hint&&(hint.thread!==scope.thread||hint.job!==scope.job||hint.round!==scope.round))
      throw Error('Wrong signal scope')
    delay=0
  }
  while(polls.length<30&&now()+delay<deadline){
    if(delay)await sleep(delay)
    await check()
    if(now()>=deadline)break
    polls.push(now())
    const v=await thread()
    if(v.thread!==scope.thread||!Array.isArray(v.turns))throw Error('Wrong thread')
    const candidates=v.turns.filter(t=>t.items?.[0]?.content?.[0]?.text?.includes(scope.run)&&!scope.seen.has(t.id))
    if(candidates.length>1)throw Error('Overlapping events')
    const t=candidates[0]
    if(t&&t.status!=='inProgress'){
      const calls=t.items.filter(i=>i.type==='mcpToolCall')
      const retryEvidence=calls.length===5&&proofForRetry?await proofForRetry(t.id,scope.round):null
      const proof=verify(t,{...scope,actualThread:v.thread,retryEvidence})
      if(scope.events.has(proof.eventId)||now()>=deadline)throw Error('Duplicate or late event')
      return {...proof,turnId:t.id,observed:now(),polls,compactions:t.items.filter(i=>i.type==='contextCompaction').length}
    }
    if(!reported&&now()-started>=120000){
      reported=true
      await notice?.({round:scope.round,state:'DELAYED',pending:t?'FINAL':'TRIGGER'})
    }
    delay=reported?20000:12000
  }
  throw Error('No verifiable final. Keep checkpoint')
}

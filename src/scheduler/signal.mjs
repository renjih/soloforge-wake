import {awaitReceipt} from './observe.mjs'

// A host completion signal only permits an authenticated read. It cannot
// approve a handoff. Install the wait before the first send or use a durable
// source that also covers already completed turns. No subscription is created.
export function onCompletion(waitForFinal){
  if(typeof waitForFinal!=='function')throw Error('Missing signal source')
  return async args=>{
    const {check,scope,now=Date.now}=args
    const budgetMs=args.budgetMs??420000
    if(!Number.isSafeInteger(budgetMs)||budgetMs<1000||budgetMs>900000)throw Error('Invalid time budget')
    const deadline=now()+budgetMs
    const ctrl=new AbortController()
    let timer
    await check()
    try{
      const timeout=new Promise((_,reject)=>{
        timer=setTimeout(()=>{ctrl.abort();reject(Error('No completion signal'))},Math.max(0,deadline-now()))
      })
      const result=await Promise.race([timeout,waitForFinal({
        thread:scope.thread,job:scope.job,round:scope.round,signal:ctrl.signal
      })])
      if(result?.thread!==scope.thread||result?.job!==scope.job||result?.round!==scope.round||
        !result?.turnId||result.status!=='completed'||now()>=deadline)throw Error('Ineligible completion')
      let attempted=false
      const proof=await awaitReceipt({...args,firstMs:1,budgetMs:deadline-now(),
        sleep:async()=>{
          if(attempted)throw Error('No matching final')
          attempted=true
        },
        verify:(turn,ctx)=>{
          if(turn.id!==result.turnId||now()>=deadline)throw Error('Missing final turn')
          return args.verify(turn,ctx)
        }})
      return {...proof,source:'COMPLETION_SIGNAL'}
    }finally{
      ctrl.abort()
      clearTimeout(timer)
    }
  }
}

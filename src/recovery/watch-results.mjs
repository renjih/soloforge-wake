// Optional adapter scheduler. Supply an authenticated full history reader.
// There is no provider credential or implicit polling service in this module.
export function watchResults({ledger,ref,read,notify,graceMs=120000,workMs=1800000,
  readTimeoutMs=30000,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}){
  if(typeof read!=='function'||typeof notify!=='function'||
    !Number.isSafeInteger(readTimeoutMs)||readTimeoutMs<1000||readTimeoutMs>300000||
    ![graceMs,workMs].every(n=>Number.isSafeInteger(n)&&n>=1000&&n<=86400000))
    throw Error('Invalid watch')
  let timer,closed=false,epoch=0,active,lastNotice=null
  async function report(value){
    const marker={value,delivered:false}
    lastNotice=marker
    try{await notify(value);marker.delivered=true}catch{ /* Retain locally. Never repeat a committed effect. */ }
  }
  const cancel=()=>{
    epoch++
    if(timer!==undefined)clearTimer(timer)
    timer=undefined
    active?.abort(Error('cancelled'))
    active=undefined
  }
  async function boundedRead(query,token){
    const controller=new AbortController()
    active=controller
    const {signal}=controller
    const timeout=setTimer(()=>controller.abort(new DOMException('Read expired','TimeoutError')),readTimeoutMs)
    const aborted=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
    try{
      const value=await Promise.race([aborted,read({...query,signal})])
      if(closed||token!==epoch||signal.aborted)throw Error('cancelled')
      return value
    }finally{
      clearTimer(timeout)
      if(active===controller)active=undefined
    }
  }
  function arm(){
    cancel()
    if(closed)return
    const t=ledger.nextCheck(ref,{graceMs,workMs})
    if(t===null)return
    const token=epoch
    timer=setTimer(async()=>{
      if(closed||token!==epoch)return
      timer=undefined
      try{
        const result=await ledger.recoverResult(ref,q=>boundedRead(q,token),{graceMs,workMs})
        if(closed||token!==epoch)return
        if(['CONFLICT','GAP','ALREADY_RESERVED'].includes(result.decision)){
          cancel()
          await report({...result,reviewRequired:true,send:false,cloudAck:false})
          return
        }
        arm()
        await report(result)
      }catch{
        if(!closed&&token===epoch){cancel();await report({decision:'VERIFY_MANUALLY',send:false,cloudAck:false})}
      }
    },Math.max(0,t-now()))
  }
  arm()
  return {
    event(input){
      if(closed)throw Error('Watch closed')
      const result=ledger.recordVerified(ref,input)
      if(result.decision==='LOCAL_RECEIPT')arm()
      return result
    },
    control(action){
      if(closed)throw Error('Watch closed')
      const result=ledger.control(ref,action)
      arm()
      return result
    },
    lastNotice:()=>lastNotice&&structuredClone(lastNotice),
    refresh:arm,
    close(){closed=true;cancel()}
  }
}

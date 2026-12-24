// Local storage benchmark. Inputs are sanitized examples with a virtual clock.
// The performance timer includes ledger reconciliation and commit but no remote latency.
import {RelayLedger} from './relay-ledger.mjs'
import {stats,millis} from './trace.mjs'
import {verifyIsolated} from './isolated.mjs'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
export async function receiptBench(){
  const d=JSON.parse(readFileSync(new URL('../evidence/relay-isolated.json',import.meta.url),'utf8'))
  const proof=verifyIsolated(d),samples=[],recovery=[],rejected=[]
  const dir=mkdtempSync(join(tmpdir(),'wake-local-bench-'))
  const db=join(dir,'trial.sqlite')
  let ledger,clock
  try{
    for(let j=0;j<6;j++){
      const run='OFFLINE'+String(j),project='LOCAL'+String(j)
      const start=millis(proof.timeline[0].ask)
      clock=start
      ledger=new RelayLedger(db,()=>clock)
      const scope=ledger.begin({project,run,workspace:'isolation',agents:d.agents,
        a:d.receiverId,b:d.peerId,rounds:10,until:new Date(start+3600000).toISOString()})
      for(let i=0;i<10;i++){
        clock=millis(proof.timeline[i].result)+2000
        const messages=d.history.messages.slice(0,(i+1)*2).map((m,k)=>({...m,
          message_id:project+'-'+m.message_id,text:m.text.replace(d.run,run),
          fromId:k%2?d.peerId:d.receiverId,toId:k%2?d.receiverId:d.peerId}))
        const evidence={trusted:true,complete:true,actorId:d.receiverId,workspace:'isolation',
          eventMessageId:messages.at(-1).message_id,messages,source:'EVENT'}
        const t=performance.now()
        const verdict=j%2?await ledger.recoverResult(scope,async()=>evidence,{graceMs:1000}):
          ledger.recordVerified(scope,evidence)
        const duration=performance.now()-t
        assert.equal(verdict.decision,'LOCAL_RECEIPT')
        assert.equal(verdict.value,proof.timeline[i].value)
        assert.equal(verdict.send,false)
        assert.equal(verdict.cloudAck,false)
        ;(j%2?recovery:samples).push(duration)
        const t2=performance.now()
        const duplicate=ledger.recordVerified(scope,evidence)
        rejected.push(performance.now()-t2)
        assert.equal(duplicate.decision,i===9?'HOLD':'NO_RESULT')
        assert.equal(ledger.receipts(scope).length,i+1)
      }
      ledger.close()
      ledger=new RelayLedger(db,()=>clock)
      assert.equal(ledger.receipts(scope).length,10)
      assert.equal(ledger.list(project)[0].mode,'COMPLETE')
      ledger.close()
      ledger=null
    }
    return {mode:'OFFLINE_SYNTHETIC_HISTORY_REPLAY',node:process.version,os:process.platform,
      unit:'ms',localReceipt:stats(samples),localRecovery:stats(recovery),redelivery:stats(rejected),
      accepted:60,rejectedDuplicates:60,reopened:6,cloudAck:false,liveRunVerified:false}
  }finally{ledger?.close();rmSync(dir,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await receiptBench(),null,2))

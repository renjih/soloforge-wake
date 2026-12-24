import test from 'node:test'
import assert from 'node:assert/strict'
import {receiptBench} from '../tools/receipt-bench.mjs'
test('durable local records across six synthetic batches, never credited as cloud calls',async()=>{
  const v=await receiptBench()
  assert.deepEqual([v.localReceipt.n,v.localRecovery.n,v.redelivery.n],[30,30,60])
  assert.deepEqual([v.accepted,v.rejectedDuplicates,v.reopened],[60,60,6])
  assert.equal(v.cloudAck,false)
  assert.equal(v.liveRunVerified,false)
})

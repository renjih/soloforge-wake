// Private adapter entry point. Never create or change a cloud binding.
// Inputs must come from independently authenticated provider reads.
import {readFileSync} from 'node:fs'
import {ResultInbox} from './relay-intake.mjs'
import {pathToFileURL} from 'node:url'
import {recordResult} from '../src/receipts/record.mjs'
export {recordResult}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let db
  try{
    if(process.argv.length!==3||!process.argv[2].endsWith('.wake.sqlite'))
      throw Error('Use a dedicated .wake.sqlite file')
    const raw=readFileSync(0,'utf8')
    if(raw.length>2000000)throw Error('Snapshot too large')
    const data=JSON.parse(raw.replace(/^\uFEFF/,''))
    db=new ResultInbox(process.argv[2])
    const result=recordResult(data,db)
    console.log(JSON.stringify(result))
    if(result.decision==='HOLD')process.exitCode=2
    if(result.decision==='IGNORE')process.exitCode=3
  }catch{console.error('Cannot confirm this receipt. No automatic retry.');process.exitCode=1}
  finally{db?.close()}
}

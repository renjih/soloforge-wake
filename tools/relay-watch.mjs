import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {checkBinding,activeRoute,diagnose} from '../src/diagnostics/route.mjs'
export {checkBinding,activeRoute,diagnose}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const input=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))
    const flag=process.argv[2]
    if(flag&&flag!=='--binding')throw Error('Unknown mode')
    const result=flag?checkBinding(input):diagnose(input)
    console.log(JSON.stringify(result,null,2))
    if(result.decision==='HOLD')process.exitCode=2
  }
  catch{console.error('Missing or ambiguous snapshots. No acceptance inferred.');process.exitCode=1}
}

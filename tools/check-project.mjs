import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {checkProject} from '../src/protocol/sfw2.mjs'
export {checkProject}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(checkProject(JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))),null,2))}
  catch{console.error('Cannot validate project. Hold dispatch and review private evidence.');process.exitCode=1}
}

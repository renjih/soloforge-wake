import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {check} from '../src/protocol/sfw1.mjs'
export {check}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const {RELAY_CHATGPT:chatgpt,RELAY_GEMINI:gemini}=process.env
    const agents=chatgpt===undefined&&gemini===undefined?undefined:{chatgpt,gemini}
    const report=check(JSON.parse(readFileSync(0,'utf8')),process.env.RUN,Number(process.env.ROUNDS||10),agents)
    console.log(JSON.stringify(report))
    if(!report.transcriptComplete)process.exitCode=2
  }catch{console.error('Invalid transcript or parameters');process.exitCode=1}
}

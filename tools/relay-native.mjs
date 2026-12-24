import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'

import {rules} from './relay-rules.mjs'
export {rules} from './relay-rules.mjs'
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {RUN,ROUNDS,SENDER,INBOX,UNTIL,RELAY_CHATGPT:chatgpt,RELAY_GEMINI:gemini}=process.env
  const agents=chatgpt===undefined&&gemini===undefined?undefined:{chatgpt,gemini}
  console.log(JSON.stringify(rules({agents,run:RUN||randomBytes(8).toString('hex').toUpperCase(),rounds:Number(ROUNDS||10),sender:SENDER,inbox:INBOX,until:UNTIL}),null,2))
}

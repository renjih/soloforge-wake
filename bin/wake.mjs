import {local,exchange} from '../adapters/index.mjs'
import {parseArgs} from 'node:util'

try {
  const string = {type:'string'}
  const {values,positionals} = parseArgs({allowPositionals:true,options:{
    new:{type:'boolean'},session:string,model:string,exe:string,
    'return-to':string,'return-session':string,'return-model':string,'return-exe':string
  }})
  if (positionals.length !== 1 || process.stdin.isTTY)
    throw Error('Read text from stdin. Usage: node bin/wake.mjs codex|gemini|claude --session UUID [--model NAME] [--exe PATH] [--return-to CLIENT --return-session UUID]. Use --new only to create a session.')
  const pair = Object.keys(values).some(k => k.startsWith('return-'))
  if (pair && values.new) throw Error('A round trip requires two existing sessions')
  const to = local({provider:positionals[0],session:values.session,create:values.new,
    model:values.model,executable:values.exe})
  const from = pair && local({provider:values['return-to'],session:values['return-session'],
    model:values['return-model'],executable:values['return-exe']})
  const parts = []
  for await (const part of process.stdin) parts.push(part)
  const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(parts))
  const result = pair ? await exchange(from,to,text) : await to.turn(text)
  console.log(JSON.stringify(result))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

// The host owns a private stdin/stdout pair, authentication and subscriptions.
// This process never opens a public port, changes permissions or uses a browser.
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {createInterface} from 'node:readline'
import {background,local} from '../adapters/index.mjs'
import {check,parse,sessionId} from '../adapters/shared.mjs'

function main(config) {
  const {provider,self,peer,client,path,durationMs,maxMessages,timeoutMs} = config
  check(isAbsolute(path),'Supply an absolute path to a private journal')
  sessionId(client?.session)
  check(!client.create,'Requires an existing client session')
  const endpoint=local(client)
  const requests=new Map()
  const input=createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false})
  const write=value=>process.stdout.write(JSON.stringify(value)+'\n')
  let receive
  const route=background({
    provider,self,peer,path,endpoint,durationMs,timeoutMs,maxMessages,
    subscribe(onEvent){receive=onEvent;return ()=>{receive=undefined}},
    onState:event=>write({type:'state',...event}),
    callTool(name,args) {
      check(name === 'send_relay_message','Unexpected request')
      const id=randomUUID(), ticket=Promise.withResolvers()
      requests.set(id,ticket)
      write({type:'request',name,id,args})
      return ticket.promise.finally(()=>requests.delete(id))
    }
  })
  function stop(){void route.close()}
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  process.stdout.once('error',stop)
  input.once('close',stop)
  input.on('line',line=>{
    if (!route.active) return
    try {
      check(line.length<=32768,'Frame too large')
      const msg=parse(line)
      if (msg.type==='stop') return stop()
      if (msg.type==='probe') {
        void route.probe().then(ok=>write({type:'probe-result',ok})).catch(stop)
        return
      }
      if (msg.type==='event') {
        void receive(msg.event).catch(stop)
        return
      }
      if (msg.type==='receipt') {
        const pending=requests.get(msg.id)
        if (pending) pending.resolve(msg.receipt)
        return
      }
      throw Error('Unknown frame')
    } catch { write({type:'rejected'}) }
  })
  write({type:'ready',provider})
  route.finished.then(()=>{
    input.close()
    process.stdin.destroy()
    for (const ticket of requests.values()) ticket.reject(Error('Shutdown'))
    write({type:'closed'})
  })
}
try {
  check(!process.stdin.isTTY && process.argv.length===3,'Host authentication required')
  main(parse(readFileSync(process.argv[2],'utf8')))
} catch {
  console.error('Cannot start Wake. Check the private client configuration and host pipes.')
  process.exitCode=1
  process.stdin.destroy()
}

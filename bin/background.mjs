// The host owns a private stdin/stdout pair, authentication and subscriptions.
// This process never opens a public port, changes permissions or uses a browser.
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {createInterface} from 'node:readline'
import {background,local,duplexTransport} from '../adapters/index.mjs'
import {check,parse,sessionId} from '../adapters/shared.mjs'

function main(config) {
  const {self,peer,client,path,durationMs,maxMessages,timeoutMs,transport='relay'} = config
  check(transport === 'relay' || transport === 'stdio','Unknown transport')
  const native = transport === 'stdio'
  const provider = config.provider ?? (native ? 'direct' : undefined)
  check(isAbsolute(path),'Supply an absolute path to a private journal')
  sessionId(client?.session)
  check(!client.create,'Requires an existing client session')
  const endpoint=local(client)
  const requests=new Map()
  const probes=new Set()
  const input=createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false})
  const write=value=>process.stdout.write(JSON.stringify(value)+'\n')
  let receive
  function subscribe(onEvent){receive=onEvent;return ()=>{receive=undefined}}
  const binding=native ? {
    transport:duplexTransport({subscribe,post:message=>write({type:'message',message})})
  } : {
    subscribe,
    callTool(name,args) {
      check(name === 'send_relay_message','Unexpected request')
      const id=randomUUID(), ticket=Promise.withResolvers()
      requests.set(id,ticket)
      write({type:'request',name,id,args})
      return ticket.promise.finally(()=>requests.delete(id))
    }
  }
  const route=background({
    provider,self,peer,path,endpoint,durationMs,timeoutMs,maxMessages,...binding,
    onState:event=>write({type:'state',...event})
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
        const probe=route.probe().then(ok=>write({type:'probe-result',ok})).catch(stop)
        probes.add(probe)
        void probe.then(()=>probes.delete(probe))
        return
      }
      if (native && msg.type==='message') {
        void receive(msg.message).catch(stop)
        return
      }
      if (!native && msg.type==='event') {
        void receive(msg.event).catch(stop)
        return
      }
      if (!native && msg.type==='receipt') {
        const pending=requests.get(msg.id)
        if (pending) pending.resolve(msg.receipt)
        return
      }
      throw Error('Unknown frame')
    } catch { write({type:'rejected'}) }
  })
  write({type:'ready',provider})
  route.finished.then(async()=>{
    input.close()
    process.stdin.destroy()
    for (const ticket of requests.values()) ticket.reject(Error('Shutdown'))
    await Promise.all(probes)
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

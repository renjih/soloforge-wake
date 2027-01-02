import {createHash,randomBytes} from 'node:crypto'
import {direct} from './direct.mjs'
import {relayTransport} from './relay.mjs'
import {check,sessionId} from './shared.mjs'

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const isCode = text => typeof text === 'string' && /^WAKE-[A-F0-9]{10,32}$/.test(text)

// The caller supplies a trusted event source, never an HTTP endpoint.
// Retain only hashed route/message identifiers and state, not text or credentials.
function journal(path,self,peer) {
  const {DatabaseSync} = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; '+
      'CREATE TABLE IF NOT EXISTS probes (key TEXT PRIMARY KEY, code TEXT UNIQUE, state TEXT NOT NULL)')
    const reserve = db.prepare("INSERT OR IGNORE INTO probes VALUES(?,?,'reserved')")
    const mark = db.prepare('UPDATE probes SET state=? WHERE key=?')
    return {
      begin(id,text) {
        const key = hash(self,peer,id)
        return reserve.run(key,hash(self,peer,text)).changes === 1 ? key : null
      },
      mark(key,state) { mark.run(state,key) },
      close() { db.close() }
    }
  } catch (error) { db.close(); throw error }
}

// Run a bounded, bidirectional wake test on one explicitly bound route.
// Only random wake codes may cross the boundary. Replies are terminal.
export function background({provider,self,peer,endpoint,path,transport,callTool,subscribe,
  durationMs=300000,timeoutMs=60000,maxMessages=4,onState=()=>{}}) {
  if (transport === undefined) {
    check(['chatgpt','claude','grok'].includes(provider),'Unknown background provider')
    check(typeof subscribe === 'function','Bind an event source')
    transport = relayTransport({self,peer,callTool,subscribe})
  } else {
    check(callTool === undefined && subscribe === undefined,'Choose one transport')
    if (provider === undefined) provider = 'direct'
  }
  check(typeof path === 'string' && path && path !== ':memory:','Private journal path required')
  check(typeof transport?.subscribe === 'function' && typeof transport.send === 'function','Bind a transport')
  check(Number.isInteger(maxMessages) && maxMessages > 0 && maxMessages <= 100,'Invalid message limit')
  check(Number.isInteger(durationMs) && durationMs > 0 && durationMs <= 3600000,'Invalid duration')
  check(typeof endpoint?.turn === 'function' && ['codex','gemini','claude'].includes(endpoint.provider),
    'Bind an existing local client')
  const client = endpoint.provider
  const session = sessionId(endpoint.session)
  const deadline = performance.now()+durationMs
  const finished = Promise.withResolvers()
  const stopping = Promise.withResolvers()
  let stopSource,timer,closed=false,active=0,used=0
  // Waiting for the remote reply must not block an incoming request.
  const queues = {in:Promise.resolve(),out:Promise.resolve()}
  let localTurns = Promise.resolve()
  function note(state,direction) {
    try { onState({provider,state,direction}) } catch {}
  }
  function live() { return !closed && performance.now() < deadline }
  function drain() {
    if (closed && !active) {
      db.close()
      finished.resolve()
    }
  }
  function close() {
    if (!closed) {
      closed = true
      clearTimeout(timer)
      stopping.resolve()
      link.close()
      try {stopSource?.()} catch {note('unsubscribe-failed')}
      note('stopped')
      drain()
    }
    return finished.promise
  }
  function execute(direction,id,code,fn) {
    if (!live() || used >= maxMessages || !isCode(code)) return Promise.resolve(false)
    const key = db.begin(id,code)
    if (!key) return Promise.resolve(false)
    used++
    active++
    const run = queues[direction].then(async()=>{
      try {
        if (!live()) {db.mark(key,'expired');return false}
        note('started',direction)
        await Promise.race([fn(),stopping.promise])
        check(live(),'Expired')
        const state = direction === 'in' ? 'reply-submitted' : 'roundtrip-confirmed'
        db.mark(key,state)
        note(state,direction)
        return true
      } catch {
        db.mark(key,'unconfirmed')
        note('unconfirmed',direction)
        return false
      } finally {
        active--
        if (!closed && used >= maxMessages && !active) void close()
        else drain()
      }
    })
    queues[direction] = run.catch(()=>{})
    return run
  }
  function deliver(code) {
    const turn = localTurns.then(()=>echo(code))
    localTurns = turn.catch(()=>{})
    return turn
  }
  async function echo(code) {
    check(live() && endpoint.provider === client && endpoint.session === session,'Session unavailable')
    const result = await endpoint.turn(code)
    check(live() && endpoint.session === session && result.session === session &&
      result.provider === client && endpoint.provider === client && result.text === code &&
      (result.files === undefined || (Array.isArray(result.files) && !result.files.length)),
      'Unconfirmed local echo')
    return result.text
  }
  const link = direct({self,peer,provider,timeoutMs,send:packet=>transport.send(packet),
    onMessage:(m,reply)=>execute('in',m.id,m.text,async()=>{
      const value = await deliver(m.text)
      check(live(),'Expired')
      await reply(value)
    })
  })
  const db = journal(path,self,peer)
  const receive = async event=>{
    if (!live() || !isCode(event?.text)) return false
    try {return await link.receive(event)}
    catch {note('rejected');return false}
  }
  try {
    stopSource = transport.subscribe(receive,close)
    check(typeof stopSource === 'function','Expected synchronous unsubscribe handle')
    if (closed) stopSource()
    else timer = setTimeout(close,durationMs)
  } catch(error) {void close();throw error}
  function probe() {
    const code = 'WAKE-'+randomBytes(8).toString('hex').toUpperCase()
    return execute('out',code,code,async()=>{
      const reply = await link.turn(code)
      check(live() && reply.text === code,'Unconfirmed remote echo')
      note('remote-replied','out')
      await deliver(reply.text)
    })
  }
  return {probe,close,finished:finished.promise,get active(){return live()}}
}

import {key} from '../shared/key.mjs'
import {requireThat as check} from './files.mjs'

// Each port receives only its own opaque notice. Local clients must win take()
// first. A sole private outbox can stage one input, then prove pickup through
// a matching result. A read can finish preparation but cannot repeat a send.
export function researchDriver(db, ports, {now = Date.now, onError = () => {}} = {}) {
  const portFor = ticket => {
    check(Object.hasOwn(ports,ticket.route), 'Unbound route')
    return ports[ticket.route]
  }
  let active, signalled = false
  async function read(previous,retry=true) {
    const {ticket} = previous
    const port = portFor(ticket)
    let observation
    try {
      observation = await port.read(previous)
    } catch (e) {
      onError(e,ticket)
    }
    if (observation?.receipt) {
      const claim=observation.provenWorker && !previous.claimed ?
        db.take(ticket,observation.provenWorker)?.ticket : ticket
      if (!claim || db.receive(claim,observation.receipt)!=='MISMATCH') return
      // The source changed between reads. Reacquire the same versioned
      // original once, retaining the claim and its normal recovery deadline.
      const current=db.pending()
      if (retry && current?.claimed && current.ticket.token===ticket.token) return read(current,false)
      observation=null
    }
    if (observation?.interrupted) {
      db.interrupted(ticket,observation.interrupted)
      return
    }
    const current = db.pending()
    if (!current || current.ticket.offer !== ticket.offer) return
    // Concurrent pick-up takes precedence over an older read.
    if (current.claimed !== previous.claimed) return
    if (observation?.signal) db.signal(ticket,observation.signal)
    if (now() < current.due && !observation?.proof) return
    const pinned=current.claimed || !!current.staged
    const proof = observation?.proof ?? {kind:pinned ? 'uncertain':'not-picked',id:key()}
    if (!db.reconcile(ticket,proof) && pinned && now()>=current.due)
      db.reconcile(ticket,{kind:'uncertain',id:key()})
  }
  async function drain() {
    let interrupted = false
    for (;;) {
      const status = db.status()
      if (status.recheckDue) {
        db.autoRecheck()
        continue
      }
      if (status.mode !== 'ACTIVE') return status
      if (status.phase === 'RECEIVED') {
        db.process()
        continue
      }
      const previous = db.pending()
      const replacing=previous?.replaceable && now()>=previous.due
      if (previous && !replacing && (signalled || now() >= previous.due)) {
        signalled = false
        await read(previous)
        continue
      }
      if ((previous && !replacing) || now() < status.due || interrupted) return status
      signalled = false
      const ticket = db.offer()
      if (!ticket) continue
      try {
        const notification = await portFor(ticket).notify(ticket)
        if (notification) db.signal(ticket,notification)
      } catch (e) {
        // A timeout can mean success. Always read the same operation back first.
        onError(e,ticket)
        const saved = db.pending()
        if (saved?.ticket.offer === ticket.offer) {
          db.signal(ticket,{type:'unknown',id:key()})
          await read(saved)
          interrupted = db.pending()?.ticket.offer === ticket.offer
        }
      }
    }
  }
  function wake() {
    signalled = true
    if (!active) active = drain().finally(() => { active = null })
    return active
  }
  return {wake}
}

// A single deadline for the next outstanding action. Notifications are hints;
// startup, an event, and the bounded reconciliation timeout use the same drain.
export async function serve(driver, listen, {now=Date.now, signal, onState=()=>{}}={}) {
  let dirty = true, release
  const notify = () => { dirty = true; release?.() }
  const close = listen(notify)
  signal?.addEventListener('abort',notify)
  try {
    for (;;) {
      dirty = false
      const state = await driver.wake()
      onState(state)
      if (state.mode !== 'ACTIVE' || signal?.aborted) return state
      if (dirty) continue
      const delay = Math.max(0,Math.min(2147483647,state.due - now()))
      await new Promise(resolve => {
        const timer = setTimeout(resolve,delay)
        release = () => { clearTimeout(timer); resolve() }
      })
      release = null
    }
  } finally {
    close?.()
    signal?.removeEventListener('abort',notify)
  }
}

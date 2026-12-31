// A Drive change is only a hint. A private original must still pass all
// file, author, version, final envelope and challenge checks on readback.
import {createHmac,timingSafeEqual} from 'node:crypto'

export function driveEvents({db,google,route,address,proxySecret,changed,onError,now=Date.now}) {
  const token=id=>createHmac('sha256',proxySecret).update('drive/'+id).digest('hex')
  let pending
  function ensure(ticket) {
    const existing=db.status().watch
    if (pending || (existing && existing.expires>now())) return
    const valid=()=>db.status().mode==='ACTIVE' && now()<ticket.until
    let reservation
    pending=google.watch(address,()=>{
      const w=db.beginWatch(ticket)
      reservation=w?.id
      return w && {...w,token:token(w.id)}
    },valid).then(reply=>{
      if (reply) db.observeWatch(reply)
    }).catch(e=>{
      if (reservation && e.registrationRejected) db.observeWatch({id:reservation,type:'rejected'})
      onError(e)
    }).finally(()=>{pending=null})
  }
  function receive(headers) {
    const h=name=>headers['x-goog-'+name]
    const id=h('channel-id'), resource=h('resource-id'), type=h('resource-state')
    const w=db.status().watch
    if (!w || w.id!==id || w.route!==route || w.expires<=now() || w.stopped ||
        (w.resource && w.resource!==resource) || !['sync','change'].includes(type)) return false
    const supplied=Buffer.from(h('channel-token')??''), expected=Buffer.from(token(id))
    if (supplied.length!==expected.length || !timingSafeEqual(supplied,expected)) return false
    const fresh=db.observeWatch({id,resource,type,sequence:h('message-number')})
    if (fresh && type==='change') {
      const p=db.pending()
      if (p?.claimed && p.ticket.route===route) changed()
    }
    return true
  }
  async function close() {
    await pending
    const {mode,watch:w}=db.status()
    if (!['COMPLETE','STOPPED','WRAPPED'].includes(mode) || w?.route!==route ||
        !w.resource || w.stopped || now()>=w.expires) return
    try {
      await google.unwatch(w,()=>now()<w.expires)
      db.observeWatch({...w,type:'stopped'})
    } catch (e) {onError(e)}
  }
  return {ensure,receive,close}
}

import {RunStore} from '../storage/run-store.mjs'
import {begin,control,confirm,summary,assert,transition} from '../runs/state.mjs'
import {observe} from '../runs/observe.mjs'
import {reconcile,inspect,nextCheck} from '../recovery/reconcile.mjs'

// Backwards-compatible ledger. A local receipt never grants an external write.
export class RelayLedger{
  constructor(path,now=Date.now){
    this.now=now
    this.store=new RunStore(path)
  }
  close(){this.store.close()}
  list(project){return this.store.list(project).map(s=>summary(s,this.now()))}
  begin(input){
    const now=this.now(),s=begin(now,input)
    this.store.create(s)
    return summary(s,now)
  }
  _write(ref,fn){return this.store.update(ref,s=>transition(s,this.now(),fn))}
  control(ref,action){return this._write(ref,(s,now)=>control(s,now,action))}
  observeMarker(ref,mail,pair,evidence){return this._observe(ref,evidence,{mail,pair})}
  observe(ref,e){return this._observe(ref,e,null)}
  recordVerified(ref,e){
    assert(e?.source==='EVENT')
    return this._observe(ref,e,null,null,true)
  }
  receipts(ref){return this.store.get(ref).receipts||[]}
  _observe(ref,e,marker,checkpoint=null,recordOnly=false){
    return this._write(ref,(s,now)=>observe(s,now,{e,marker,checkpoint,recordOnly}))
  }
  recoverResult(ref,read,limits){return reconcile(this,ref,read,limits,true)}
  reconcile(ref,read,limits){return reconcile(this,ref,read,limits,false)}
  confirm(ref,input){return this._write(ref,(s,now)=>confirm(s,now,input))}
  nextCheck(ref,limits){return nextCheck(this.store.get(ref),this.now(),limits)}
  inspect(ref,limits){return this._write(ref,(s,now)=>inspect(s,now,limits))}
}

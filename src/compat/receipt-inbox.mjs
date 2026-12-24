import {ReceiptStore} from '../storage/receipt-store.mjs'
import {resolveResult,hold} from '../receipts/resolve.mjs'

export class ResultInbox{
  constructor(path){this.store=new ReceiptStore(path)}
  close(){this.store.close()}
  receive(input){
    const verdict=resolveResult(input)
    if(verdict.decision!=='VERIFIED')return verdict
    const {provider:p,event,now}=input
    const bound=input.registry.find(x=>x.project===verdict.project&&x.run===verdict.run&&
      x.workspace===p.workspace&&x.conversationId===p.conversationId)
    const ref=[p.workspace,p.conversationId,verdict.project,verdict.run]
    const {inserted,stored}=this.store.insert(ref,bound.askId,event.data.messageId,verdict.source,now)
    if(stored?.ask!==bound.askId||stored.message!==event.data.messageId)return hold('CONFLICTING_RECEIPT')
    return {decision:inserted?'RECORDED':'DUPLICATE',firstSource:stored.origin,send:false,cloudAck:false}
  }
}

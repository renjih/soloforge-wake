// Page to the fixed anchor on a cold start. Later reads extend only a
// verified overlapping prefix. A new process never inherits this cache.
export function anchoredWindow({pair:p,run,anchor}){
  let cache=[]
  const need=ok=>{if(!ok)throw Error('Changed private history')}
  return async function history(read){
    let before,tail=[]
    const ids=new Set()
    for(let page=0;page<4;page++){
      const h=await read('read_relay_conversation',{agent:p.b,as:p.a,limit:30,
        ...(before?{before,conversation_id:p.cid}:{})})
      need(h.you===p.a&&h.conversation_id===p.cid&&!h.other_conversation_id&&
        !h.truncated&&Array.isArray(h.messages)&&h.messages.length>0&&h.messages.length<=30)
      for(const m of h.messages){
        need(typeof m.message_id==='string'&&m.message_id&&!ids.has(m.message_id))
        ids.add(m.message_id)
      }
      tail=h.messages.concat(tail)
      const pos=tail.findIndex(x=>x.message_id===anchor)
      let prefix=[]
      if(pos>=0){
        need(tail.slice(0,pos+1).every(x=>typeof x.text==='string'&&!x.text.includes(run)))
        tail=tail.slice(pos+1)
      }else{
        const i=cache.findIndex(x=>x.message_id===tail[0].message_id)
        if(i<0){
          need(typeof h.earlier==='string'&&h.earlier&&h.earlier!==before)
          before=h.earlier
          continue
        }
        need(cache.length-i>=2)
        prefix=cache.slice(0,i)
      }
      const rows=prefix.concat(tail.map(m=>{
        const ask=m.sender===p.a
        need(m.mine===ask&&(ask||m.sender===p.b)&&m.thread_id==null&&
          typeof m.text==='string'&&m.text.startsWith('SFW1 '+run+' ')&&m.text.length<100)
        return {message_id:m.message_id,text:m.text,created_at:m.created_at,mine:m.mine,sender:m.sender,
          fromId:ask?p.i:p.j,toId:ask?p.j:p.i}
      }))
      need(rows.length<=60&&new Set(rows.map(m=>m.message_id)).size===rows.length&&
        cache.every((m,i)=>JSON.stringify(m)===JSON.stringify(rows[i])))
      cache=rows
      return {you:p.a,conversation_id:p.cid,messages:[{message_id:anchor,text:'[anchor]'},...rows]}
    }
    throw Error('Anchor unavailable')
  }
}

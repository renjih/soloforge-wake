// One bounded read for an already stored RESULT with no new worker turn.
// The host owns the stop gate and durable reservation before invoking the
// authenticated get_recent_events port. A matching event is never an ACK.
export async function refreshMissing({cfg,n,history,lastDelivery,now,refresh}){
  const requireMatch=ok=>{if(!ok)throw Error('Unverified missing-event evidence')}
  const status=reason=>({round:n,refreshed:reason==='EVENT_FOUND',reason})
  const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,180}$/.test(x)
  const agent=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(x)
  const agentId=x=>typeof x==='string'&&/^[1-9]\d{0,31}$/.test(x)
  // Preserve sub-millisecond watermark precision. A tie cannot authorize a refresh.
  const instant=iso=>{
    requireMatch(typeof iso==='string')
    const parts=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(iso)
    requireMatch(parts)
    const ms=Date.parse(parts[1]+'Z')
    requireMatch(Number.isSafeInteger(ms*1000)&&new Date(ms).toISOString().slice(0,19)===parts[1])
    return ms*1000+Number((parts[2]??'').padEnd(6,'0'))
  }
  const clock=()=>{
    const t=typeof now==='function'?now():now
    requireMatch(Number.isSafeInteger(t)&&Number.isSafeInteger(t*1000))
    return t*1000
  }
  const {pair:p,anchor,run,until}=cfg??{}
  requireMatch(Number.isInteger(n)&&n>=1&&n<=30&&id(anchor)&&id(p?.w)&&id(p.cid)&&
    agent(p.a)&&agent(p.b)&&p.a.toLowerCase()!==p.b.toLowerCase()&&
    agentId(p.i)&&agentId(p.j)&&p.i!==p.j&&typeof run==='string'&&/^[A-F0-9]{20}$/.test(run))
  const at=clock(),deadline=instant(until)
  if(at>=deadline)return status('EXPIRED')
  const rows=history?.messages
  requireMatch(history?.you===p.a&&history.conversation_id===p.cid&&!history.truncated&&
    !history.other_conversation_id&&Array.isArray(rows)&&[2*n,2*n+1].includes(rows.length)&&
    rows[0]?.message_id===anchor&&rows[0].text==='[anchor]')
  const ids=new Set([anchor])
  let previous=-Infinity,askAt
  for(let k=1;k<rows.length;k++){
    const m=rows[k],ask=k%2===1,round=Math.ceil(k/2)
    const value=(18*2**(round-1)-1)*(ask?1:2)
    requireMatch(id(m?.message_id)&&!ids.has(m.message_id)&&m.thread_id==null&&
      m.sender===(ask?p.a:p.b)&&m.mine===ask&&m.fromId===(ask?p.i:p.j)&&m.toId===(ask?p.j:p.i)&&
      m.text==='SFW1 '+run+' '+round+(ask?' ASK':' RESULT')+'\n'+value)
    ids.add(m.message_id)
    const when=instant(m.created_at)
    requireMatch(when>previous&&when<=at)
    previous=when
    if(ask)askAt=m.created_at
  }
  if(rows.length===2*n)return status('NO_RESULT')
  if(at-previous<60000000)return status('TOO_EARLY')
  if(lastDelivery==null)return status('NO_WATERMARK')
  const watermark=instant(lastDelivery)
  requireMatch(watermark<=at)
  if(watermark>=previous)return status('DELIVERY_CURRENT')

  const {message_id:messageId,text}=rows.at(-1)
  const {a,b,cid}=p
  requireMatch(typeof refresh==='function')
  let reply
  try{reply=await refresh({agent:a,since:askAt,limit:5})}
  catch{throw Error('Missing-event lookup unavailable')}
  const finished=clock()
  requireMatch(finished>=at)
  if(finished>=deadline)return status('EXPIRED')
  requireMatch(reply?.refresh?.status==='ok'&&!reply.error&&!reply.isError&&!reply.truncated&&
    !reply.hasMore&&!reply.has_more&&Array.isArray(reply.events)&&reply.events.length<=1)
  if(!reply.events.length)return status('NO_EVENT')
  const [e]=reply.events,d=e?.data
  requireMatch(e?.name==='relay.message'&&id(e.eventId)&&e.trustedSender!==false&&
    d?.from===b&&d.agent===a&&d.conversationId===cid&&d.messageId===messageId&&d.threadId==null&&
    e.text===text&&instant(e.timestamp)===previous)
  return status('EVENT_FOUND')
}

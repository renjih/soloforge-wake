// Bind two pre-authorized accounts, never arbitrary recipients from messages.
// invoke is an authenticated Gmail connector. No actions except exact lookups,
// single-message reads of the experimental marker and scoped sends.
export function markerPort({invoke,links,addresses,slots,continuousRun}){
  if(!Array.isArray(links)||links.length!==2||new Set(links).size!==2||
    links.some(x=>typeof x!=='string'||!x)||typeof invoke!=='function'||
    !Array.isArray(addresses)||addresses.length!==2||addresses.some(x=>typeof x!=='string'||
    !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(x))||addresses[0].toLowerCase()===addresses[1].toLowerCase())
    throw Error('Invalid mail route')
  const [from,to]=addresses,[sender,inbox]=links
  const allowed=new Set(slots.map(s=>s.marker)),issued=new Set()
  if(continuousRun!==undefined&&(!/^[A-F0-9]{20}$/.test(continuousRun)||allowed.size!==30||
    slots.length!==30||slots.some((s,i)=>s.marker!=='SFW1 '+continuousRun+' '+(i+1)+' ASK')))
    throw Error('Invalid extended scope')
  const exact=marker=>{
    if(!allowed.has(marker)||!/^SFW1 [A-F0-9]{20} (?:[1-9]|[12]\d|30) ASK$/.test(marker)||
      (continuousRun===undefined&&Number(marker.split(' ')[2])>10))throw Error('Unexpected marker')
  }
  async function request(name,args){
    const res=await invoke(name,args)
    if(res?.isError||!res?.structuredContent)throw Error('Unknown mail outcome')
    return res.structuredContent
  }
  async function lookup(link_id,marker){
    exact(marker)
    const query=(link_id===inbox?'in:anywhere':'in:sent')+' from:'+from+' to:'+to+' subject:"'+marker+'"'
    const res=await request('search_email_ids',{link_id,query,max_results:4})
    if(res.next_page_token||!Array.isArray(res.message_ids))throw Error('Incomplete lookup')
    return res.message_ids
  }
  async function read(link_id,id,marker){
    exact(marker)
    if(!id||typeof id!=='string')throw Error('Missing mail ID')
    const m=await request('read_email',{link_id,message_id:id})
    const header=name=>{
      const h=m.payload.headers.filter(x=>x.name.toLowerCase()===name)
      if(h.length>1)throw Error('Ambiguous headers')
      return h[0]?.value
    }
    const address=v=>v?.match(/<([^>]+)>$/)?.[1]||v
    if(m.id!==id||address(header('from'))!==from||address(header('to'))!==to||header('subject')!==marker||
      m.payload.mime_type!=='text/plain'||m.payload.parts?.length||m.payload.body.attachment_id||m.payload.filename||
      ![marker,marker+'\n',marker+'\r\n'].includes(m.payload.body.content)||
      header('references')||header('in-reply-to')||!m.thread_id||!header('message-id')||!m.internal_date)
      throw Error('Unexpected marker mail')
    return {id,marker,at:new Date(Number(m.internal_date)).toISOString(),thread:m.thread_id,ref:header('message-id')}
  }
  return Object.freeze({
    absent:async marker=>(await lookup(sender,marker)).length===0,
    send:async marker=>{
      exact(marker)
      if(issued.has(marker))throw Error('Already attempted')
      issued.add(marker)
      const x=await request('send_email',{link_id:sender,from_address:from,to,subject:marker,
        payload:{mime_type:'text/plain',body:{content:marker}}})
      if(!x.id)throw Error('Uncertain send')
      return x.id
    },
    verifySent:(marker,id)=>read(sender,id,marker),
    async findSent(marker){
      const ids=await lookup(sender,marker)
      if(ids.length!==1)throw Error('Unverified send, do not repeat')
      return read(sender,ids[0],marker)
    },
    async verifyInbox(sent){
      const ids=await lookup(inbox,sent.marker)
      if(ids.length!==1)throw Error('Expected one original')
      const m=await read(inbox,ids[0],sent.marker)
      if(m.ref!==sent.ref)throw Error('Wrong original')
      return m
    }
  })
}

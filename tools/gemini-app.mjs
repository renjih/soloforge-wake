import {createServer} from 'node:http'
import {timingSafeEqual} from 'node:crypto'
import {once} from 'node:events'
import {key} from '../src/runs/state.mjs'
import {requireThat as check} from '../src/research/files.mjs'
import {finishTurn,prompt} from './turn-protocol.mjs'

// This route releases no research data to Gmail. Only a successful pickup
// by the configured private connected app may read the package.
export function geminiAppPort({db,google,route,onChange,events,now=Date.now}) {
  const current=t=> {
    const p=db.pending()
    return p && p.ticket.offer===t.offer && p.ticket.route===route && !p.claimed && now()<t.until
  }
  async function notify(ticket) {
    try {await google.verify()} catch {return {type:'auth-required',id:key()}}
    if (!current(ticket)) return
    db.signal(ticket,{type:'configured',id:ticket.offer})
    events?.ensure(ticket)
    const r=await google.send(ticket.offer,()=>current(ticket),()=>{
      // Record the local dispatch boundary even when the HTTP reply never arrives.
      check(db.signal(ticket,{type:'marker-dispatch',id:ticket.offer}) && current(ticket),
        'Inactive marker dispatch')
    })
    if (r.delivered) return {type:'delivered',id:r.delivered}
    return {type:'unknown',id:r.sent ?? ticket.offer}
  }
  async function read(pending) {
    const {ticket}=pending
    if (!pending.claimed) {
      const r=await google.lookup(ticket.offer)
      if (r.delivered) return {signal:{type:'delivered',id:r.delivered}}
      // An absent search result alone is insufficient proof of non-delivery.
      return null
    }
    const original=await google.original(ticket.offer,pending.claimAt??pending.created)
    if (!original) return null
    const claim=db.claimed(ticket)
    if (!claim) return null
    const receipt=await finishTurn(claim,original)
    receipt.original={bytes:original.bytes,version:original.version}
    return {receipt}
  }
  function pickup(offer,execution) {
    const p=db.pending()
    if (!p || p.ticket.route!==route || p.ticket.offer!==offer || now()>=p.ticket.until) return null
    // A repeated HTTP request may read the same package only for the original call.
    const claim=p.claimed ? (p.worker===execution ? db.claimed(p.ticket):null) : db.take(p.ticket,execution)
    if (!claim) return null
    const name='SFW3-'+offer+'-FINAL.json'
    const payload=prompt(claim.request,{privateSave:[
      'Begin only before '+new Date(p.ticket.until).toISOString()+'. Finish before '+new Date(claim.request.header.deadline).toISOString()+'.',
      'The only authorized tool action after pickup is saving one private final file in the approved Drive folder with ID '+google.folder+'.',
      'Save as '+name+' with the outer envelope {"final":true,"offer":"'+offer+'","answer":<the complete answer object>}.',
      'Do not create another copy or change permissions. Respect any mandatory confirmation. Do not use any other tools.'
    ].join(' ')})
    db.signal(claim.ticket,{type:'event',id:execution})
    onChange()
    // The file set can take time to serialize. A pause or cutoff while
    // preparing the response must not send data or strand a first pickup.
    const last=db.pending()
    if (last?.ticket.token!==claim.ticket.token || now()>=claim.ticket.until) {
      if (!p.claimed) db.reconcile(claim.ticket,{kind:'not-started',worker:execution,id:key()})
      return null
    }
    return payload
  }
  return {notify,read,pickup,close:events?.close}
}

const versions=['2025-11-25','2025-06-18','2025-03-26']
const tool={name:'wake_pickup',description:'Exclusively claim one pending study action and read its verified files. A claim changes the task state.',
  inputSchema:{type:'object',properties:{offer:{type:'string',pattern:'^[A-F0-9]{20}$'},
    execution:{type:'string',description:'Choose a unique call ID for this task. Reuse only for transport recovery.'}},
    required:['offer','execution'],additionalProperties:false},
  annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false}}

// Private backend for a user-managed HTTPS/OAuth reverse proxy. No public listener,
// OAuth implementation, credentials in URLs, or trust in forwarded identity headers.
export async function startGateway({port,proxySecret,origin,app,changed,events}) {
  check(typeof proxySecret==='string' && Buffer.byteLength(proxySecret)>=32 &&
    Number.isInteger(port) && port>=0 && port<=65535, 'Missing private gateway binding')
  const auth=Buffer.from('Bearer '+proxySecret)
  const server=createServer(async(req,res)=>{
    const reply=(code,data)=>{
      if (res.headersSent) return
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(data===undefined ? undefined:JSON.stringify(data))
    }
    try {
      const header=Buffer.from(req.headers.authorization??'')
      if (req.headers.origin && req.headers.origin!==origin) return reply(403)
      if (header.length!==auth.length || !timingSafeEqual(header,auth)) return reply(401)
      if (req.method!=='POST') return reply(405)
      if (req.url==='/drive' && events) {
        req.resume()
        return reply(events.receive(req.headers)?204:403)
      }
      if (req.url==='/changed') {changed();return reply(202)}
      if (req.url!=='/mcp') return reply(404)
      if (!/^application\/json\b/i.test(req.headers['content-type']??'')) return reply(415)
      const version=req.headers['mcp-protocol-version']
      if (version && !versions.includes(version)) return reply(400)
      let size=0, body=[]
      for await (const chunk of req) {
        size+=chunk.length
        if (size>16384) return reply(413)
        body.push(chunk)
      }
      const {id,method,params,jsonrpc}=JSON.parse(Buffer.concat(body).toString('utf8'))
      if (jsonrpc!=='2.0') return reply(400)
      if (id===undefined) return reply(202)
      const result=value=>reply(200,{id,jsonrpc,result:value})
      const error=(code,message)=>reply(200,{id,jsonrpc,error:{code,message}})
      if (method==='initialize') return result({
        protocolVersion:versions.includes(params?.protocolVersion)?params.protocolVersion:versions[0],
        capabilities:{tools:{}},serverInfo:{name:'soloforge-wake',version:'1.0'}})
      if (method==='ping') return result({})
      if (method==='tools/list') return result({tools:[tool]})
      if (method!=='tools/call') return error(-32601,'Unsupported method')
      const {offer,execution}=params?.arguments??{}
      if (params?.name!==tool.name || typeof offer!=='string' || !/^[0-9A-F]{20}$/.test(offer) ||
          typeof execution!=='string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(execution))
        return error(-32602,'Invalid claim')
      const text=app.pickup(offer,execution)
      return result({content:[{type:'text',text:text??'No current claim. Do not start work.'}],isError:!text})
    } catch {reply(400)}
  })
  server.listen(port,'127.0.0.1')
  await once(server,'listening')
  return {port:server.address().port, close(){server.close();server.closeAllConnections()}}
}

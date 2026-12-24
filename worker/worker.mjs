// Relaycast sends a signature header. Only an authenticated, minimal signal
// crosses the boundary to Apps Script, whose doPost event lacks that header.
const utf = new TextEncoder()
const bytes = x => utf.encode(x)
const hex = a => Array.from(new Uint8Array(a), b=>b.toString(16).padStart(2,'0')).join('')
const key = secret => crypto.subtle.importKey('raw',bytes(secret),
  {name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
const answer = (status,msg) => new Response(msg,{status})
const maxBytes = 262144

async function bodyOf(req) {
  if (!req.body || Number(req.headers.get('content-length'))>maxBytes) return null
  const reader=req.body.getReader()
  const buffer=new Uint8Array(maxBytes)
  let n=0
  for (;;) {
    const {value,done}=await reader.read()
    if (done) return buffer.subarray(0,n)
    if (n+value.length>maxBytes) {await reader.cancel();return null}
    buffer.set(value,n);n+=value.length
  }
}

function parseDM(e,c) {
  if (e?.type!=='dm.received'||e.workspace_id!==c.WORKSPACE_ID) return
  const d=e.data, m=d?.message
  if (!m || !Array.isArray(d.recipients) || d.recipients.length!==1 ||
      d.recipients_truncated || !m.id || typeof m.text!=='string') return
  const sender=m.agent_id, recipient=d.recipients[0]?.agent_id
  const kind=sender===c.CHATGPT_ID && recipient===c.GEMINI_ID ? 'ASK'
    : sender===c.GEMINI_ID && recipient===c.CHATGPT_ID ? 'RESULT' : ''
  if (!kind) return
  const line=m.text.split(/\r?\n/,1)[0]
  const parts=/^SFW1 ([A-Z0-9]{8,24}) ([1-9]|10) (ASK|RESULT)$/.exec(line)
  if (!parts || parts[1]!==c.RUN || parts[3]!==kind) return
  return {run:c.RUN,round:Number(parts[2]),kind}
}

async function deliver(signal,c,send) {
  const payload=JSON.stringify({...signal,ts:Date.now()})
  const mac=hex(await crypto.subtle.sign('HMAC',await key(c.BRIDGE_KEY),bytes(payload)))
  const opts={method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({payload,mac}),redirect:'manual',signal:AbortSignal.timeout(7500)}
  let r=await send(c.SCRIPT_URL,opts)
  if ([302,303].includes(r.status)) {
    const jump=new URL(r.headers.get('location'))
    if (jump.origin!=='https://script.googleusercontent.com'||jump.username||jump.password) throw Error()
    // Never send a secret or POST body to the redirect.
    r=await send(jump.href,{method:'GET',redirect:'error',signal:opts.signal})
  }
  if (!r.ok) throw Error()
  const result=await r.json()
  if (!['SUBMITTED','COMPLETE','READY','DUPLICATE','STOPPED','EXPIRED','BLOCKED'].includes(result.code))
    return answer(503,'bridge did not accept')
  return answer(200,'handled')
}

export default {
  async fetch(req,c,ctx) {
    if (new URL(req.url).pathname!=='/relay'||req.method!=='POST') return answer(404,'not found')
    if (!/^[a-f0-9]{64}$/.test(c.RELAY_SECRET)||!/^[a-f0-9]{64}$/.test(c.BRIDGE_KEY)||
        c.RELAY_SECRET===c.BRIDGE_KEY || !c.WORKSPACE_ID || !c.CHATGPT_ID ||
        !c.GEMINI_ID || c.CHATGPT_ID===c.GEMINI_ID || !/^[A-Z0-9]{8,24}$/.test(c.RUN) ||
        !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(c.SCRIPT_URL))
      return answer(503,'configuration required')
    const sig=/^sha256=([a-f0-9]{64})$/i.exec(req.headers.get('x-relay-signature')||'')
    if (!sig) return answer(401,'signature required')
    try {
      const raw=await bodyOf(req)
      if (!raw) return answer(413,'size')
      const mac=Uint8Array.from(sig[1].match(/../g),p=>parseInt(p,16))
      if (!await crypto.subtle.verify('HMAC',await key(c.RELAY_SECRET),mac,raw))
        return answer(401,'bad signature')
      let e
      try { e=JSON.parse(new TextDecoder().decode(raw)) } catch {return answer(400,'invalid JSON')}
      const signal=parseDM(e,c)
      if (!signal) return answer(200,'ignored')
      // The timestamp is part of the signed event. Never restart a stale run.
      const ms=Date.parse(e.timestamp)
      if (!Number.isFinite(ms)||ms>Date.now()+60000||ms<Date.now()-900000)
        return answer(400,'stale')
      return await deliver(signal,c,ctx?.testTransport || fetch)
    } catch {return answer(503,'transport unavailable')}
  }
}

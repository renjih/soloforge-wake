// Opt-in adapter for an existing, private pair of Google OAuth grants. No consent
// flow, browser session, account changes or model APIs. Google endpoints are fixed.
import {readFileSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {requireThat as check, sha256} from '../src/research/files.mjs'

const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me'
const drive = 'https://www.googleapis.com/drive/v3'
const tokenURL = 'https://oauth2.googleapis.com/token'
const email = x => typeof x === 'string' && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(x)
const id = x => typeof x === 'string' && /^[a-zA-Z0-9_-]+$/.test(x)
const docType='application/vnd.google-apps.document'
const fields='id,name,mimeType,parents,trashed,shared,owners(emailAddress),lastModifyingUser(emailAddress),createdTime,version,sha256Checksum'

export function googleGrant(file) {
  check(isAbsolute(file),'Use a private absolute grant path')
  let until=0, token
  return async function access(force=false) {
    if (!force && token && until>Date.now()+60000) return token
    let credentials
    try {credentials=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))}
    catch {throw Error('Cannot load private Google grant')}
    const {client_id,client_secret,refresh_token}=credentials??{}
    check([client_id,client_secret,refresh_token].every(x=>typeof x==='string' && x.length),
      'Existing Google authorization required')
    const response=await fetch(tokenURL,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      body:new URLSearchParams({client_id,client_secret,refresh_token,grant_type:'refresh_token'})})
    check(response.ok,'Google authorization unavailable')
    const data=await response.json()
    check(data.token_type==='Bearer' && data.access_token && data.expires_in>0, 'Invalid grant response')
    token=data.access_token
    until=Date.now()+data.expires_in*1000
    return token
  }
}

function client(grant, request, account) {
  let verified
  return async function call(url,{bytes=false,method='GET',body,permitted,issuing}={}) {
    const read=async force=>{
      const access=await grant(force)
      const headers={Authorization:'Bearer '+access,'Content-Type':'application/json'}
      if (access!==verified) {
        const profile=await request(gmail+'/profile',{method:'GET',headers,redirect:'error',
          signal:AbortSignal.timeout(20000)})
        if (profile.status===401 && !force) return read(true)
        check(profile.ok && (await profile.json()).emailAddress===account,'Google account mismatch')
        verified=access
      }
      if (method!=='GET') check(permitted?.(),'Inactive delivery ticket')
      issuing?.()
      return request(url,{method,redirect:'error',signal:AbortSignal.timeout(20000),
        headers,
        ...(body?{body:JSON.stringify(body)}:{})})
    }
    let res=await read(false)
    if (method==='GET' && res.status===401) res=await read(true)
    if (url.startsWith(drive+'/changes/watch?') && [400,401,403,404,429].includes(res.status))
      throw Object.assign(Error('Drive subscription rejected ('+res.status+')'),{registrationRejected:true})
    check(res.ok,'Google '+(method==='GET'?'read':'write')+' unavailable ('+res.status+')')
    if (res.status===204 || url===drive+'/channels/stop') return
    return bytes ? Buffer.from(await res.arrayBuffer()) : res.json()
  }
}

export function checkMailboxes({sender,receiver,folder}) {
  check(email(sender) && email(receiver) && sender!==receiver && id(folder),'Invalid private mailbox pair')
}

export function authorizedWorkspace(spec) {
  return workspace({...spec,senderGrant:googleGrant(spec.senderGrant),receiverGrant:googleGrant(spec.receiverGrant)})
}

export function workspace({sender, receiver, folder, senderGrant, receiverGrant}, request=fetch) {
  checkMailboxes({sender,receiver,folder})
  const from=client(senderGrant,request,sender), to=client(receiverGrant,request,receiver)
  const getMeta=fileId=>{
    check(id(fileId),'Invalid file identity')
    return to(drive+'/files/'+fileId+'?'+new URLSearchParams({fields}))
  }
  function owned(file) {
    check(file.trashed===false && file.shared===false && file.owners?.length===1 &&
      file.owners[0].emailAddress===receiver,'Wrong or shared Drive object')
  }
  async function verify() {
    const [left,dir]=await Promise.all([from(gmail+'/profile'),getMeta(folder)])
    check(left.emailAddress===sender,'Google account mismatch')
    owned(dir)
    check(dir.id===folder && dir.mimeType==='application/vnd.google-apps.folder','Private folder missing')
  }
  function title(offer) {
    check(/^[A-F0-9]{20}$/.test(offer),'Invalid reference')
    return 'SFW3 PICKUP '+offer
  }
  async function copies(call,offer,where) {
    const subject=title(offer)
    const query='in:'+where+' from:'+sender+' to:'+receiver+' subject:"'+subject+'"'
    const list=await call(gmail+'/messages?'+new URLSearchParams({q:query,maxResults:'10'}))
    check(!list.nextPageToken,'Ambiguous mail history')
    const exact=[]
    for (const m of list.messages??[]) {
      check(id(m.id),'Invalid Gmail reference')
      const original=await call(gmail+'/messages/'+m.id+'?format=full')
      const h=name=>original.payload.headers.filter(x=>x.name.toLowerCase()===name).map(x=>x.value)
      if (!h('subject').includes(subject)) continue
      const address=v=>v.match(/<([^<>]+)>$/)?.[1]??v
      check(h('subject').length===1 && h('from').length===1 && h('to').length===1 &&
        address(h('from')[0])===sender && address(h('to')[0])===receiver && !h('cc').length &&
        !h('bcc').length && original.payload.mimeType==='text/plain' && !original.payload.parts?.length &&
        Buffer.from(original.payload.body.data,'base64url').toString('utf8').trim()===subject,
      'Marker content mismatch')
      exact.push({id:m.id,original:h('message-id')[0]})
    }
    check(exact.length<2,'Duplicate marker')
    return exact[0]
  }
  async function lookup(offer) {
    const [out,inbox]=await Promise.all([copies(from,offer,'sent'),copies(to,offer,'anywhere')])
    if (out && inbox) {
      check(out.original && out.original===inbox.original,'Two different mail origins')
      return {delivered:inbox.id,sent:out.id}
    }
    return {sent:out?.id,unmatched:!!inbox}
  }
  async function send(offer,permitted,issuing) {
    const subject=title(offer)
    const raw=['From: '+sender,'To: '+receiver,'Subject: '+subject,
      'Message-ID: <sfw3-'+offer+'@'+sender.split('@')[1]+'>',
      'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','',subject].join('\r\n')
    const prior=await lookup(offer)
    if (prior.sent || prior.unmatched) return prior
    check(permitted(),'Inactive delivery ticket')
    const out=await from(gmail+'/messages/send',{method:'POST',permitted,issuing,
      body:{raw:Buffer.from(raw,'utf8').toString('base64url')}})
    check(id(out.id),'Missing Gmail message ID')
    const found=await lookup(offer)
    check(!found.sent || found.sent===out.id,'Gmail send conflict')
    return found
  }
  async function original(offer, earliest) {
    title(offer)
    const name='SFW3-'+offer+'-FINAL.json'
    const q="'"+folder+"' in parents and name='"+name+"' and trashed=false"
    const matches=await to(drive+'/files?'+new URLSearchParams({q,fields:'nextPageToken,incompleteSearch,files(id)',pageSize:'2'}))
    check(!matches.nextPageToken && !matches.incompleteSearch && (matches.files?.length??0)<2,
      'No unique original')
    if (!matches.files?.length) return null
    const file=await getMeta(matches.files[0].id)
    owned(file)
    check(file.id===matches.files[0].id && file.name===name && file.lastModifyingUser?.emailAddress===receiver &&
      file.parents?.length===1 && file.parents[0]===folder && Date.parse(file.createdTime)>=earliest &&
      file.version && [docType,'application/json','text/plain'].includes(file.mimeType),'Unverified original')
    const url=drive+'/files/'+file.id+(file.mimeType===docType?'/export?mimeType=text%2Fplain':'?alt=media')
    const body=await to(url,{bytes:true})
    const after=await getMeta(file.id)
    owned(after)
    check(after.version===file.version && after.id===file.id && after.name===name &&
      after.parents?.[0]===folder && (file.mimeType===docType || file.sha256Checksum===sha256(body)),
    'Incomplete or changed original')
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(body)
    const parsed=JSON.parse(raw)
    check(parsed.final===true && parsed.offer===offer && parsed.answer && parsed.answer.challenge,
      'Draft or wrong original')
    return {source:'private-file',id:file.id,execution:offer,raw:JSON.stringify(parsed.answer),
      version:file.version,bytes:body}
  }
  async function watch(address,reserve,permitted) {
    const {startPageToken}=await to(drive+'/changes/startPageToken')
    check(typeof startPageToken==='string' && startPageToken,'Missing Drive change token')
    const channel=reserve()
    if (!channel) return
    const {id,token,expires}=channel
    let issued=false, result
    try {
      result=await to(drive+'/changes/watch?'+new URLSearchParams({pageToken:startPageToken}),{
        method:'POST',permitted,issuing:()=>{issued=true},
        body:{id,token,address,type:'web_hook',expiration:String(expires)}
      })
    } catch (e) {
      if (issued) throw e
      throw Object.assign(Error('Registration not issued'),{registrationRejected:true})
    }
    check(result.id===id && (!result.token || result.token===token) &&
      result.resourceId && Number(result.expiration)<=expires,'Unexpected Drive channel')
    return {id,type:'ack',resource:result.resourceId,expires:Number(result.expiration)}
  }
  async function unwatch({id,resource},permitted) {
    await to(drive+'/channels/stop',{method:'POST',permitted,body:{id,resourceId:resource}})
  }
  return {folder,verify,lookup,send,original,watch,unwatch}
}

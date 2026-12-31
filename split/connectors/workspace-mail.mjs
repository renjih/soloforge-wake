import {requireThat as check,sha256} from '../wake/files.mjs'
import {join} from 'node:path'
import {readFile,lstat} from 'node:fs/promises'

export const docType='application/vnd.google-apps.document'
const recipient='gemini@google.com'
export const providerId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,119}$/.test(s)
const address=s=>s?.trim().toLowerCase()
export const url=id=>'https://docs.google.com/document/d/'+id+'/edit'
export const rootName=o=>'SFW4-'+o
const subject=o=>'Wake task '+rootName(o)

export function createWorkspaceMail(spec,apps,{inputText,mailBody}) {
  const {account,mailLink:link_id}=spec
  const mail=(tool,args={})=>apps.call('gmail.'+tool,{link_id,...args})
  const drive=(tool,args={})=>apps.call('google_drive.'+tool,args)
  async function verify(){
    const profile=await mail('get_profile')
    const owner=await drive('get_profile')
    check(address(profile.email)===account&&address(owner.email)===account,'Different workspace account')
  }
  async function find(name){
    const r=await drive('search',{special_filter_query_str:"trashed = false and name = '"+name+"'",topn:2})
    check(Array.isArray(r.results)&&!r.next_page_token&&r.results.length<=1,'Ambiguous Drive object')
    if(!r.results.length)return null
    const {id}=r.results[0]
    check(providerId(id),'Invalid Drive identifier')
    return id
  }
  async function privateDoc(id,name,earliest,stored=false){
    const meta=await drive('get_file_metadata',{fileId:id,fields:
      'id,name,parents,mimeType,shared,permissions(type,role,emailAddress),createdTime,modifiedTime,trashed,size,sha256Checksum'})
    const p=meta.permissions
    check(meta.id===id&&meta.title===name&&meta.trashed!==true&&(stored||meta.mime_type===docType)&&
      meta.shared===false&&p?.length===1&&p[0].role==='owner'&&p[0].type==='user'&&
      address(p[0].emailAddress)===account&&Date.parse(meta.created_time)>=earliest,
      'Unverified private document')
    return meta
  }
  async function input(ticket,request,earliest,permitted,pinned,{candidate,remember}={}){
    const name=rootName(ticket.offer)+'-INPUT'
    const text=inputText(ticket,request,spec.handoff)
    let id=pinned??candidate??await find(name)
    if(pinned||candidate)check(providerId(id),'Invalid saved input reference')
    const created=!id
    if(!id){
      check(permitted(),'Dispatch no longer active')
      id=(await drive('create_file',{title:name,mime_type:docType})).fileId
      check(providerId(id),'Missing private document ID')
    }
    // Keep the exact ID even when the next read fails or the search index
    // lags. A located document has no authority to release a message.
    if(created&&remember)check(remember(id),'Input reservation changed')
    const before=await privateDoc(id,name,earliest)
    if(!created&&!candidate&&!pinned&&remember)check(remember(id),'Input reservation changed')
    const read=()=>drive('get_document_text',{document_id:id})
    let doc=await read()
    if(!pinned&&!doc.paragraphs?.length){
      check(doc.revisionId&&permitted(),'Missing revision or inactive dispatch')
      await drive('batch_update_document',{document_id:id,
        requests:[{insertText:{location:{index:1},text}}],
        write_control:{requiredRevisionId:doc.revisionId}})
      doc=await read()
    }
    check(doc.documentId===id&&doc.paragraphs?.map(p=>p.text).join('\n')===text,
      'Input readback mismatch')
    const after=await privateDoc(id,name,earliest)
    if(pinned)check(before.modified_time===after.modified_time,'Saved input changed during readback')
    return id
  }
  async function sent(ticket,id,label){
    const title=subject(ticket.offer)
    const r=await mail('search_emails',{query:'in:sent to:'+recipient+' subject:"'+title+'"',max_results:2})
    check(Array.isArray(r.emails)&&!r.next_page_token&&r.emails.length<=1,'Ambiguous task submission')
    if(!r.emails.length)return null
    const m=r.emails[0]
    check(m.subject===title&&m.to?.length===1&&address(m.to[0])===recipient&&
      !m.cc?.length&&!m.bcc?.length&&m.labels.includes('SENT')&&providerId(m.id),'Foreign sent copy')
    const copy=await mail('read_email',{message_id:m.id,format:'full'})
    check(copy.id===m.id&&copy.payload?.mime_type==='text/plain'&&
      copy.payload.body?.content?.replaceAll('\r\n','\n').trimEnd()===mailBody(ticket,id,label,spec.handoff),
      'Different outgoing message')
    return m.id
  }
  async function submit(ticket,id,label){
    const msg=await mail('send_email',{to:recipient,subject:subject(ticket.offer),
      payload:{mime_type:'text/plain',charset:'UTF-8',body:{content:mailBody(ticket,id,label,spec.handoff)}},
      response_fields:['id']})
    check(providerId(msg.id),'Submission outcome unknown')
    return msg.id
  }
  async function docVersion(id){
    const r=await drive('get_document',{document_id:id,fields:'documentId,revisionId'})
    check(r.documentId===id&&r.revisionId,'Missing document revision')
    return r.revisionId
  }
  async function download(id,name,before,sizeLimit){
    let bytes,revision
    if(before.mime_type===docType){
      revision=await docVersion(id)
      const data=await drive('fetch',{url:url(id),download_raw_file:true,include_base64:true,raw_export_mime_type:'text/plain'})
      bytes=Buffer.from(data.b64_string??'','base64')
      if(bytes.toString('base64')!==data.b64_string)return null
      if(bytes.length>3&&revision!==await docVersion(id))return null
    }else{
      const size=Number(before.size)
      if(!size||!before.sha256_checksum)return null
      check(Number.isSafeInteger(size)&&size>0&&size<=sizeLimit,'File exceeds limit')
      if(spec.syncedFolder){
        const file=join(spec.syncedFolder,name)
        try{
          const info=await lstat(file)
          if(info.isFile()&&info.size===size){
            const copy=await readFile(file)
            if(sha256(copy)===before.sha256_checksum)bytes=copy
          }
        }catch{ /* A missing or offline sync mount does not block a cloud read. */ }
      }
      if(!bytes){
        const data=await drive('fetch',{url:'https://drive.google.com/file/d/'+id+'/view',
          download_raw_file:true,include_base64:true})
        bytes=Buffer.from(data.b64_string??'','base64')
      }
      check(bytes.length===size&&sha256(bytes)===before.sha256_checksum,'Binary readback mismatch')
      revision=before.sha256_checksum
    }
    return {bytes,revision}
  }
  return {verify,input,submit,sent,drive,find,privateDoc,docVersion,download,
    close:apps.close,get closed(){return apps.closed}}
}

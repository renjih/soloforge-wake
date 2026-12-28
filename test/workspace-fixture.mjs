// Google Workspace wire double. Only an IPv4 loopback listener is used.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {workspace} from '../tools/google-workspace.mjs'
import {sha256} from '../src/research/files.mjs'

const sender='one@example.invalid',receiver='two@example.invalid',folder='private-folder'
export function loopbackWorkspace(port,beforeRead=()=>{}) {
  const invoke=(url,options)=>{
    const u=new URL(url)
    beforeRead()
    return fetch('http://127.0.0.1:'+port+u.pathname+u.search,options)
  }
  return workspace({sender,receiver,folder,senderGrant:async()=>'left',receiverGrant:async()=>'right'},invoke)
}

export async function localWorkspace(t,at) {
  const state={sends:0,mail:[],documents:[],drop:false,auth:false,reads:0,watches:[],closed:[]}
  const meta={trashed:false,shared:false,owners:[{emailAddress:receiver}],lastModifyingUser:{emailAddress:receiver},
    parents:[folder],version:'1',createdTime:new Date(at).toISOString()}
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1')
    const left=req.headers.authorization==='Bearer left'
    const send=(data,code=200)=>{
      res.writeHead(code)
      res.end(Buffer.isBuffer(data)?data:JSON.stringify(data))
    }
    if (state.auth) return send({},401)
    if (url.pathname.endsWith('/profile')) return send({emailAddress:left?sender:receiver})
    if (url.pathname.endsWith('/changes/startPageToken')) return send({startPageToken:'initial'})
    if (url.pathname.endsWith('/changes/watch') || url.pathname.endsWith('/channels/stop')) {
      if (left || req.method!=='POST') return send({},403)
      let data=''
      for await (const chunk of req) data+=chunk
      const value=JSON.parse(data)
      if (url.pathname.endsWith('/channels/stop')) {
        state.closed.push(value)
        return send({},204)
      }
      if (url.searchParams.get('pageToken')!=='initial' || value.type!=='web_hook') return send({},400)
      const channel={...value,resourceId:'test-resource'}
      state.watches.push(channel)
      if (state.onWatch) await state.onWatch(channel)
      if (state.dropWatch) return req.socket.destroy()
      return send(channel)
    }
    if (url.pathname.endsWith('/messages/send')) {
      let input=''
      for await (const chunk of req) input+=chunk
      const [header,text]=Buffer.from(JSON.parse(input).raw,'base64url').toString('utf8').split('\r\n\r\n')
      const headers=header.split('\r\n').map(line=>{
        const [name,...value]=line.split(': ')
        return {name,value:value.join(': ')}
      })
      state.sends++
      const id='m'+state.sends
      state.mail.push({id,text,payload:{headers,body:{data:Buffer.from(text).toString('base64url')},mimeType:'text/plain'}})
      state.onMarker?.(text)
      if (state.drop) return req.socket.destroy()
      return send({id})
    }
    if (url.pathname.endsWith('/messages')) {
      const q=url.searchParams.get('q')
      return send({messages:state.mail.filter(m=>q.includes(m.text)).map(m=>({id:m.id}))})
    }
    if (url.pathname.includes('/messages/')) return send(state.mail.find(m=>url.pathname.endsWith('/'+m.id)))
    if (url.pathname.endsWith('/'+folder)) return send({...meta,id:folder,mimeType:'application/vnd.google-apps.folder'})
    if (url.pathname.endsWith('/files')) {
      const q=url.searchParams.get('q')
      state.onList?.(q)
      return send({files:state.documents.filter(f=>q.includes(f.name)).map(f=>({id:f.id}))})
    }
    const doc=state.documents.find(f=>url.pathname.endsWith('/'+f.id) || url.pathname.endsWith('/'+f.id+'/export'))
    if (!doc) return send({},404)
    const {bytes,...fields}=doc
    if (url.searchParams.has('alt') || url.pathname.endsWith('/export')) {
      if (state.changeVersion) doc.version=String(Number(doc.version)+1)
      return send(bytes)
    }
    return send(fields)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();server.closeAllConnections()})
  function save(offer,answer,overrides={}) {
    const bytes=Buffer.from(JSON.stringify({offer,answer,final:true}))
    const file={...meta,id:'doc'+state.documents.length,name:'SFW3-'+offer+'-FINAL.json',
      mimeType:'application/json',sha256Checksum:sha256(bytes),bytes,...overrides}
    state.documents.push(file)
    return file
  }
  const port=server.address().port
  const google=loopbackWorkspace(port,()=>state.reads++)
  return {state,google,save,port}
}

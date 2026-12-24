import {open,readFile} from 'node:fs/promises'
import {join} from 'node:path'

// Caller supplies an existing private directory on a single local filesystem.
// Persist the reservation before calling Gmail. Never unlock an uncertain send.
async function createOnce(path,body) {
  let fd
  try {fd=await open(path,'wx',0o600)}
  catch(e){if(e.code==='EEXIST')return false;throw e}
  try {await fd.writeFile(body);await fd.sync()} finally {await fd.close()}
  return true
}

export async function markerGate({dir,run,round,op,evidence}){
  if(!dir||typeof run!=='string'||!/^[A-Z0-9]{8,24}$/.test(run)||
     !Number.isInteger(round)||round<1||round>10)throw Error('Invalid gate parameters')
  const marker='SFW1 '+run+' '+round+' ASK'
  const base=join(dir,run+'-'+round)
  const verify=async suffix=>{
    try {
      if(await readFile(base+suffix,'utf8')!==marker)throw Error('Incomplete state')
      return true
    } catch(e){if(e.code==='ENOENT')return false;throw e}
  }
  if(op==='claim'){
    if(await verify('.observed')){
      if(!await verify('.reserved'))throw Error('Missing original reservation')
      return 'ALREADY_OBSERVED'
    }
    return await createOnce(base+'.reserved',marker)?'SEND_ONCE':'DO_NOT_SEND'
  }
  if(op!=='observe'||!await verify('.reserved'))throw Error('Missing reservation')
  if(!evidence||evidence.marker!==marker||evidence.sent!==1||evidence.received!==1||
    evidence.exact!==true)throw Error('Insufficient evidence')
  await createOnce(base+'.observed',marker)
  if(!await verify('.observed'))throw Error('Missing evidence state')
  return 'OBSERVED'
}

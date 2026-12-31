// Validate explicit study bindings without importing a network adapter.
import {isAbsolute} from 'node:path'
import {requireThat as check} from '../src/research/files.mjs'
import {isAbsoluteExecutablePath, isSha256} from './client-pin.mjs'

const email = x => typeof x === 'string' && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(x)
const id = x => typeof x === 'string' && /^[a-zA-Z0-9_-]+$/.test(x)

export function checkMailboxes({sender,receiver,folder}) {
  check(email(sender) && email(receiver) && sender!==receiver && id(folder),'Invalid private mailbox pair')
}

function checkExecutablePin(entry) {
  if (entry.executable===undefined && entry.executableSha256===undefined) return
  if (entry.executable!==undefined) {
    check(isAbsoluteExecutablePath(entry.executable),
      'Executable pin must be an absolute non-script file path')
  }
  check(entry.executable!==undefined && entry.executableSha256!==undefined,
    'Executable pin requires both executable and executableSha256')
  check(isSha256(entry.executableSha256),
    'Executable pin executableSha256 must be a 64-hex sha256 digest')
}

export function checkBindings(clients,project){
  check(Array.isArray(clients) && clients.length>=2 &&
    clients.every(s=>s && typeof s==='object' && !Array.isArray(s) && !Object.hasOwn(s,'pin')) &&
    clients[0].client==='codex' && clients.slice(1).every(s=>['gemini-app','gemini-email','agy'].includes(s.client)) &&
    new Set(clients.map(s=>s.client)).size===clients.length,'Unsupported membership binding')
  for (const entry of clients) {
    if(entry.client==='gemini-email'){
      check(entry.executable===undefined && entry.executableSha256===undefined,'Unsupported executable pin')
      check(entry.handoff===undefined||entry.handoff==='research-files'&&project.length<=79,
        'Unsupported file handoff')
      check(clients.length===2&&typeof entry.account==='string'&&/^[a-z0-9.]+@gmail\.com$/.test(entry.account)&&
        typeof entry.mailLink==='string'&&/^link_[A-Za-z0-9_-]+$/.test(entry.mailLink)&&
        (!entry.syncedFolder||isAbsolute(entry.syncedFolder))&&
        entry.channelEnabled===true,'Pin one personal Email with Gemini account')
    }else if (entry.client==='gemini-app') {
      check(entry.executable===undefined && entry.executableSha256===undefined,'Unsupported executable pin')
      checkMailboxes(entry)
      check(Number.isInteger(entry.port) && entry.port>0 && entry.port<=65535 &&
        ['sender','receiver','folder','senderGrant','receiverGrant'].every(k=>typeof entry[k]==='string' && entry[k]) &&
        isAbsolute(entry.senderGrant) && isAbsolute(entry.receiverGrant) &&
        (!entry.driveWebhook || (entry.origin && entry.driveWebhook===entry.origin+'/drive')) &&
        (!entry.syncedFolder || isAbsolute(entry.syncedFolder)) &&
        (!entry.origin || (new URL(entry.origin).protocol==='https:' && new URL(entry.origin).origin===entry.origin)),
        'Invalid App binding')
    } else {
      const ok=entry.client==='agy'? /^gemini-[a-z0-9-]+$/.test(entry.model) :
        entry.model===undefined || /^gpt-[a-z0-9.-]+$/.test(entry.model)
      check(ok,'Pin an authorized member model')
      checkExecutablePin(entry)
    }
  }
}

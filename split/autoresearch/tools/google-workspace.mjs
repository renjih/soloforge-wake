import {requireThat as check} from '../../wake/files.mjs'
import * as transport from '../../connectors/google-workspace.mjs'
export {googleGrant,checkMailboxes} from '../../connectors/google-workspace.mjs'

function decode(body,offer) {
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(body)
  const parsed=JSON.parse(raw)
  check(parsed.final===true && parsed.offer===offer && parsed.answer && parsed.answer.challenge,
    'Draft or wrong original')
  return JSON.stringify(parsed.answer)
}
export const authorizedWorkspace = spec => transport.authorizedWorkspace(spec,decode)
export const workspace = (spec,request=fetch) => transport.workspace(spec,request,decode)

// Parse the transport once for both connected readback and offline replay.
// A malformed envelope may be returned to its author for repair. Never recover
// an answer, infer a verdict or execute source from a partial parse.
import {asText,assembleSubmission,isZip,reportPath,submissionParts} from './research-files.mjs'
import {requireThat as check} from '../src/research/files.mjs'
import {sectionResponse} from './sections.mjs'

function brokenControl(text,parts,offer,header,error){
  if(!header?.autoRepair||header.stage.endsWith('Check'))return
  const control=(parts?.json??text).trim()
  const raw=parts?.zip?JSON.stringify({control:parts.json,files:parts.files}):text
  const report=parts?.files.find(f=>f.name===reportPath(header.stage))?.text
  if(!(error instanceof SyntaxError)){
    if(!parts)return
    const meta=JSON.parse(control)
    if(!offer||!header.challenge||meta?.final!==true||meta.offer!==offer||
      meta.answer?.challenge!==header.challenge||meta.answer.hold!=='')return
    const reason=/^(Missing (ZIP|Markdown) report|Conflicting Markdown reports|Missing submission files|ZIP files must be physical entries|Duplicate artifact|Artifact digest mismatch)$/.test(error.message)
      ?error.message:'Invalid submission files'
    return {raw,report,damage:reason+'. Restore one complete report and one matching file list. Check the actual attachment names and contents.'}
  }
  // An intact, fixed-order header must precede the damaged payload. No
  // substring matching in the report or guessing through a missing field.
  const prefix=/^\{\s*"final"\s*:\s*true\s*,\s*"offer"\s*:\s*"([A-Z0-9]{20})"\s*,\s*"answer"\s*:\s*\{\s*"challenge"\s*:\s*"([A-Z0-9]{20})"\s*,\s*"hold"\s*:\s*""\s*,\s*"(?:data|files)"\s*:/.exec(control)
  if(!prefix||prefix[1]!==offer||prefix[2]!==header.challenge)return
  // A legacy Markdown report has a separate end marker. It can carry
  // unfinished control text back for correction, never for acceptance.
  if(!/\}\s*\}$/.test(control)&&(!report?.trim()||parts.zip||/^\s*WAKE-(BEGIN|END)\s*$/m.test(control)))return
  if(/"(?:offer|challenge|final|answer|hold)"\s*:/.test(control.slice(prefix[0].length)))return
  const offset=/at position (\d+)/.exec(error.message)?.[1]
  return {raw,report,damage:'Invalid private envelope JSON'+(offset?' at offset '+offset:'')+
    '. Serialize all data and files using a JSON encoder. Escape embedded quotes and newlines. Reparse and verify before saving the complete corrected package.'}
}

export function privateResponse(bytes,offer,header,markdown,request){
  const text=isZip(bytes)?null:asText(bytes)
  if(text!==null&&!text.trim())return null
  if(header?.protocol===2&&text!==null)return sectionResponse(text,offer,request)
  const parts=markdown?submissionParts(bytes,header.stage):null
  if(markdown&&!parts)return null
  let value
  try{
    if(markdown)return {raw:assembleSubmission(parts,header.stage,offer,header.challenge)}
    value=JSON.parse(text)
  }catch(error){
    const damage=brokenControl(text,parts,offer,header,error)
    if(damage)return damage
    if(!markdown&&error instanceof SyntaxError)return null
    throw error
  }
  if(value?.final!==true||!value.answer?.challenge)return null
  check(value.offer===offer,'Wrong final offer')
  if(header?.challenge)check(value.answer.challenge===header.challenge,'Foreign final')
  return {raw:JSON.stringify(value.answer)}
}

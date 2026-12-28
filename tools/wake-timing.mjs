// These reference series predate the new controller. No answer generation,
// review, confirmation or acknowledgment durations enter the distribution.
import {readFileSync} from 'node:fs'
import {distribution} from '../src/research/metrics.mjs'
import {requireThat as check} from '../src/research/files.mjs'
const read=name=>JSON.parse(readFileSync(new URL('../evidence/'+name,import.meta.url),'utf8'))

function series(rows) {
  const delays=[]
  for (const [,result,start,ack] of rows) {
    check(Number.isSafeInteger(result) && (start===null ||
      Number.isSafeInteger(start) && result<=start && start<=ack),'Invalid event chronology')
    if (start!==null) delays.push(start-result)
  }
  return {...distribution(delays),underOrAt20s:delays.filter(x=>x<=20000).length,
    unanswered:rows.length-delays.length,measuredMs:delays}
}
export function timing() {
  const {native,partial}=read('recovery/thread-start.json')
  const {rows}=read('relay-continuous.json')
  const prior=kind=>series(rows.filter(r=>r.path===kind).map(r=>
    [r.n,Date.parse(r.result),Date.parse(r.started),Date.parse(r.ack)]))
  check(rows.length===30 && rows.every(r=>['restart','normal'].includes(r.path)) &&
    native.rows.length===30 && native.eventAtEqualsResult && partial.rows.length===10,
    'Legacy sample mismatch')
  return {unit:'ms',measure:'legacy arithmetic result record to ChatGPT host thread start',
    native:series(native.rows),stoppedTrial:series(partial.rows),
    excluded:partial.unclosed,relayNormal:prior('normal'),relayWithOperatorRestart:prior('restart'),
    caveat:'A restarted run does not isolate fault recovery time. The excluded task has no result event.',
    pureMemberWake:{normal:null,recovery:null,unanswered:null}}
}
if (import.meta.main)
  console.log(JSON.stringify(timing(),null,2))

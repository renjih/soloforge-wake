// Read-only import boundary for the unversioned WW2.0 snapshots. No snapshot
// can authorize a new turn. Known old totals are preserved as historical claims.
import {requireThat as check} from '../src/research/files.mjs'

export function summarizeWeb(rows) {
  const raw=rows.filter(r=>r.answerChars!==null)
  const claimed=rows.filter(r=>['supported','refuted'].includes(r.oldOutcome))
  for (const [i,r] of rows.entries()) {
    check(r.n===i+1 && (i===rows.length-1 || r.reviewAt!==null),'Invalid web chronology')
    if (r.reviewAt!==null) check(r.answerAt!==null && r.reviewAt>=r.answerAt,'Review without receipt')
  }
  const last=rows.at(-1)
  const pending=last?.answerAt==null && last?.askedAt!=null ? 'AWAIT_ORIGINAL':
    last?.answerAt!=null && last.reviewAt===null ? 'REVIEW_DUE':'RECONCILE_ACCEPTANCE'
  return {raw:raw.length,characters:raw.reduce((total,r)=>total+r.answerChars,0),
    constrained:rows.filter(r=>r.hadShortInstruction).length,oldAccepted:claimed.length,
    identicalEvidence:claimed.filter(r=>r.copiedEvidence).length,
    submitted:rows.filter(r=>r.askedAt!==null).length,verifiedCrossReviews:0,
    verifiedFullAcceptances:0,pending,authority:false}
}

export function inspectWeb(snapshot) {
  check(snapshot.web_version==='WW2.0' && Array.isArray(snapshot.rounds) &&
    Array.isArray(snapshot.due) && Number.isSafeInteger(snapshot.rev),'Unsupported snapshot')
  const time=stamp=>stamp==null ? null:Date.parse(stamp)
  const facts=snapshot.rounds.map((r,i)=>{
    const receipt=r.receipt
    const ticket=r.tickets.at(-1)
    check(ticket.key===[snapshot.lane.run,i+1,r.tickets.length-1].join('/'),'Wrong legacy ticket')
    const text=receipt?.result_text
    const body=text?.replace(/^SFW1 [^\r\n]+\r?\n/,'')
    return {n:i+1,askedAt:time(ticket.echoed_at),answerAt:time(r.received_at),reviewAt:time(r.reviewed_at),
      answerChars:body===undefined?null:Array.from(body.replace(/[\r\n]/g,'')).length,
      oldOutcome:r.review?.outcome,hadShortInstruction:/110/.test(r.plan.task),
      copiedEvidence:!!r.review && r.review.evidence===r.review.conclusion}
  })
  return {...summarizeWeb(facts),revision:snapshot.rev,legacyDue:snapshot.due,
    window:snapshot.lane.mode==='rounds'?'count-only':'timed'}
}

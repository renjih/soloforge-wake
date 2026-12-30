// Read-only projection for native study exports and the handoffs command.
// Keep one subject per job. A pending offer can describe transport progress,
// but only the claim can bind an original to an offer.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'

export function selectedOffer(job) {
  return job?.claim ? job.offers.find(o=>o.id===job.claim.offer) : job?.offers.at(-1)
}

export function groupOffers(s) {
  const events=new Map()
  for (const e of s.log) {
    if (!e.offer) continue
    if (!events.has(e.offer)) events.set(e.offer,[])
    events.get(e.offer).push(e)
  }
  const forOffer=(job,offer)=>(events.get(offer?.id)??[]).filter(e=>e.job===job.id)
  const signals=(job,offer)=>forOffer(job,offer).filter(e=>e.event==='SIGNAL')
  const counts={jobs:0,offers:0,reconciled:0,admissions:0,multiple:0,activeAfterReplacement:0}
  const subjects=[]
  for (const job of [...s.jobs,s.current].filter(Boolean)) {
    const {round,stage,header}=job
    const claimed=job.claim && selectedOffer(job)
    const ticket=claimed ? job.offers.indexOf(claimed)+1 : null
    const admitted=!!(claimed && job.result?.original)
    const offers=job.offers.map((offer,i)=>{
      const entries=forOffer(job,offer)
      const stamp=kind=>entries.find(e=>e.event===kind)?.at??null
      const end=entries.find(e=>e.event==='RECONCILED')
      if (end) counts.reconciled++
      return {ticket:i+1,reserved:stamp('OFFER_RESERVED'),picked:stamp('PICKUP'),
        reconciled:end?.at??null,closed:end?.reason??offer.closed??null,
        sent:entries.find(e=>e.event==='SIGNAL'&&e.type==='sent')?.at??null,
        captured:offer.staged?.capture?.at??null,admitted:admitted&&offer===claimed}
    })
    counts.jobs++
    counts.offers+=offers.length
    if (offers.length>1) counts.multiple++
    if (admitted) counts.admissions++
    if (ticket>1 && offers.slice(0,ticket-1).some(o=>o.reconciled!==null))
      counts.activeAfterReplacement++
    subjects.push({round,stage,attempt:header.attempt,revision:header.revision,ticket,admitted,offers})
  }
  return {signals,history:{counts,subjects}}
}

// A count projection alone never certifies the archive or authorizes work.
if (import.meta.main) {
  const evidence=JSON.parse(readFileSync(join(process.argv[2],'evidence.json'),'utf8'))
  console.log(JSON.stringify(groupOffers(evidence).history.counts))
}

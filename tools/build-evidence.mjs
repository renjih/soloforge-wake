import {readFileSync,writeFileSync} from 'node:fs'
import {reuseProof} from './reuse.mjs'
import {verifyReturn} from './return-trial.mjs'
import {chainTiming} from './chain-timing.mjs'
import {verifyLatency,verifyIsolated,verifyLanes} from './isolated.mjs'
import {historical,millis} from './trace.mjs'
import {pathToFileURL} from 'node:url'
const load=n=>JSON.parse(readFileSync(new URL('../evidence/'+n+'-20261223.json',import.meta.url),'utf8'))
const diff=(a,b)=>b==null?null:(millis(b)-millis(a))/1000
const fmt=x=>x===null?'—':Number(x.toFixed(3))
const time=x=>new Date(millis(x)).toISOString().slice(11,19)
export function report(){
 const v=verifyIsolated(JSON.parse(readFileSync(new URL('../evidence/relay-isolated.json',import.meta.url),'utf8')))
 const sample=n=>JSON.parse(readFileSync(new URL('../evidence/relay-'+n+'.json',import.meta.url),'utf8'))
 const lanes=verifyLanes(sample('lanes'))
 const study=verifyLatency(sample('latency')),span=chainTiming(sample('latency')),gap=verifyReturn(sample('return'))
 const reused=reuseProof(sample('reuse'))
 const bars=study.timeline.map((r,i)=>{
   const f=study.timing[i],first=r.resultToWork,middle=fmt(f.resultToReads-first),last=fmt(f.readsToFinal)
   return '<div class="interval"><span>Round '+r.n+'</span><div><div class="scale">'+
     '<i style="width:'+first/1.5+'%"></i><b style="width:'+middle/1.5+'%"></b><em style="width:'+last/1.5+'%"></em></div>'+
     '<small>'+first+' + '+middle+' + '+last+' s</small></div><strong>'+r.resultToAck+' s</strong></div>'
 }).join('')
 const summary=v.aggregate
 const named=v.timeline.map(t=>'<tr><th>'+t.n+'</th><td>'+t.value+'</td>'+
   [t.ask,t.result,t.work,t.get,t.ack].map(x=>'<td>'+time(x)+'</td>').join('')+
   '<td>'+t.resultToWork+'</td><td>'+t.workToAck+'</td><td>'+t.resultToAck+'</td>'+
   '<td><div class="track"><i style="width:'+t.resultToWork/1.8+'%"></i><b style="width:'+t.workToAck/1.8+
   '%"></b></div></td></tr>').join('')
 const relay=load('relay'),control=load('control'),r=historical()
 const rows=relay.oneShot.map((x,i)=>{
   const f=diff(x.ask,x.result),b=diff(x.result,x.next),o=control.nativeEvent.rows[i],t=control.rounds[i]
   return '<tr><th>'+x.n+'</th><td>'+x.input+' → '+x.output+'</td><td>'+time(x.ask)+'</td><td>'+time(x.mail)+'</td><td>'+time(x.result)+'</td><td>'+fmt(f)+'</td><td>'+fmt(b)+'</td><td><div class="track"><i style="width:'+f/1.5+'%"></i><b style="width:'+(b||0)/1.5+'%"></b></div></td><td>'+fmt(diff(o.result,o.next))+'</td><td>'+fmt(diff(t.returned,t.ack))+'</td></tr>'
 }).join('')
 return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none'">
<title>SoloForge Wake · Ten-round handoff trials</title>
<style>
*{box-sizing:border-box}body{color:#15373a;background:#f6f6f2;font:16px/1.65 system-ui,sans-serif;margin:0}
main{max-width:1200px;margin:auto;padding:36px 24px}header{border-top:5px solid #117766;padding:20px 0 2px}
h1{font-size:clamp(26px,4vw,42px);line-height:1.2;letter-spacing:-1px;margin:20px 0}h2{font-size:21px;margin:28px 0 12px}p{margin:8px 0 12px}small,.sub{color:#486365;font-size:14px}strong{color:#07665a}.row{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:22px}
article,section,details{background:white;border:1px solid #dbe3e2;border-radius:10px}article,details{padding:16px 20px}article strong{font-size:29px;display:block;line-height:1.4}section{overflow-x:auto}
table{width:100%;border-collapse:collapse;white-space:nowrap;font:14px/1.4 ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums}
th,td{text-align:right;border-bottom:1px solid #e6ede9;padding:10px 11px}thead th{background:#173e42;color:white;font:13px/1.5 system-ui}tr:hover{background:#edf6f2}tr:last-child>*{border-bottom:0}
.track{display:flex;background:#edf0ed;min-width:130px;height:10px;border-radius:3px;overflow:hidden}i,b{display:inline-block;background:#117766;height:100%}b{background:#ce832c}.legend i,.legend b{width:12px;height:12px;border-radius:2px;margin-right:5px}
.interval{display:grid;grid-template-columns:3.5em 1fr 4.5em;gap:8px;align-items:baseline;margin:14px 0;font-variant-numeric:tabular-nums}
.interval strong{text-align:right}.scale{display:flex;height:14px;background:#f0f0eb;position:relative}
.scale:after{position:absolute;content:"";left:40%;top:-4px;bottom:-4px;border-left:2px dashed #193842}
.scale em,.legend em{display:inline-block;background:#7270a5}.legend em{height:12px;width:12px;margin-right:5px}
@media(max-width:460px){.interval{font-size:14px;gap:3px}.interval small{font-size:12px}}
.flow{display:flex;align-items:center;flex-wrap:wrap;gap:9px;padding:16px 18px;border-left:4px solid #117766;background:#e9f2ef}.flow span{font-weight:600}
details{margin:12px 0}summary{font-weight:650;cursor:pointer}.sub{margin-top:12px}.label{font-size:13px;letter-spacing:1px;color:#126456;font-weight:bold}
@media(max-width:740px){.row{grid-template-columns:1fr}main{padding:18px 12px}article strong{font-size:24px}}@media print{body{background:white}main{padding:0}td,th{padding:5px}table{font-size:11px}.track{min-width:92px}article,details{break-inside:avoid}*{print-color-adjust:exact}}
</style><main>
<header><div class="label">SOLOFORGE WAKE / AGENT RELAY · HISTORICAL TRIALS · SHIFTED CLOCKS</div>
<h1>Two ten-round handoff trials</h1>
<h2>Eight monitors for ten rounds</h2>
<p>First request to final acceptance took ${lanes.firstAskToLastAck} s. Inbox to result averaged ${fmt(lanes.aggregate.mailToResult.mean)} s and peaked at ${lanes.aggregate.mailToResult.max} s. Rounds 9 and 10 reused the first two monitors and took ${lanes.reuses[0].mailToResult} and ${lanes.reuses[1].mailToResult} s respectively.</p>
<p>Result to acceptance averaged ${fmt(lanes.aggregate.resultToAck.mean)} s and peaked at ${lanes.aggregate.resultToAck.max} s. Accepted within 60 s: ${lanes.ackWithin60} / 10. Automatic recovery from a live 503 remains unverified. The charts below use an earlier baseline.</p>
<h2>Baseline with one monitor per round</h2>
<p>The observer stayed online. A dedicated identity used ten Gmail monitors and one Relay event task. No manual resend or approval followed launch.</p></header>
<div class="row"><article>First request to final answer<strong>${Math.floor(v.firstAskToLastAck/60)} min ${v.firstAskToLastAck%60} s</strong><small>Final value ${v.timeline.at(-1).value} · ${v.emails} emails</small></article>
<article>Mean return time<strong>${summary.resultToAck.mean} s</strong><small>Max ${summary.resultToAck.max} s · Accepted within 60 s: ${v.ackWithin60} / 10</small></article>
<article>Mean time to read the event<strong>${summary.resultToEventRead.mean} s</strong><small>Read within 60 s: ${v.readWithin60} / 10</small></article></div>
<h2>Return time breakdown</h2>
<p class="legend sub"><i></i>Result to thread start <b></b>Thread start to final answer. Full width is 180 seconds. Times use shifted clocks.</p>
<section><table><thead><tr><th>Round</th><th>Value</th><th>Request</th><th>Result</th><th>Start</th><th>Read</th><th>Accepted</th><th>Before start (s)</th><th>After start (s)</th><th>Return (s)</th><th>Breakdown</th></tr></thead><tbody>${named}</tbody></table></section>
<p>Average wait before thread start was ${summary.resultToWork.mean} s. Processing after start averaged ${summary.workToAck.mean} s. In the first nine rounds, processing overlapped the next dispatch. No separate network-only measurement was available.</p>
<h2>Four rounds with revised rules</h2>
<p>Mean return time was ${study.aggregate.resultToAck.mean} s, with a median of ${study.aggregate.resultToAck.median} s. Accepted within one minute: ${study.ackWithin60} / 4. Different observation windows and sample sizes limit comparison.</p>
<p class="sub legend"><i></i>Waiting for thread <b></b>Through three checks <em></em>Final processing. Dashed line at 60 s. Full width is 150 s.</p>
${bars}
<p>Three rounds overlapped the next dispatch. Combined time of ${span.combined} s minus ${span.overlap} s overlap gives ${span.wall} s elapsed. All four queued requests had separate result and acceptance evidence.</p>
<details open><summary>Read-only recovery in ${gap.resultToRecovery} s</summary>
<p>A separate run intentionally excluded a result from the primary task. Its backup was due after ${gap.resultToDue} s, started ${gap.schedulerLag} s late and read the result in ${gap.scheduledWork} s. No resend or primary acceptance occurred. Automatic continuation was not verified.</p></details>
<h2>One monitor for separate tasks</h2>
<p>The first of three runs needed help after a failed DM read. The other two required no reconfiguration. Mail to result took <strong>${reused.rows[1].mailToResult} s</strong> and <strong>${reused.rows[2].mailToResult} s</strong>. Return times were ${reused.rows[1].resultToAck} and ${reused.rows[2].resultToAck} s. These samples cannot establish a fixed cadence.</p>
<details><summary>Reproduction</summary><p>Run node tools/isolated.mjs to check the redacted data. Match the DM, email, event, thread and final output. See docs/legacy.md for scope.</p></details>
<h2>Earlier trial with a different endpoint</h2><p>This trial ended at the last RESULT. It has no acceptance timestamp.</p>
<div class="row"><article>First ASK to last RESULT<strong>19 min 28 s</strong><small>Before final acceptance · final value 18430</small></article>
<article>ASK to RESULT · 10 rounds<strong>${r.relay.askToReturn.mean} s</strong><small>Mean including Gemini processing · max 46 s</small></article>
<article>RESULT to next ASK · 9 intervals<strong>${r.relay.returnToNextAsk.mean.toFixed(1)} s</strong><small>Mean including verification and dispatch</small></article></div>
<h2>How a round advances</h2>
<div class="flow"><span>ChatGPT</span> → Relay DM + Gmail marker → <span>Gemini monitor</span> → Read and return RESULT → <span>Relay event</span> → ChatGPT verifies and continues or stops</div>
<h2>Round observations</h2>
<p class="legend sub"><i></i>Request to result <b></b>Result to next request. Full width is 150 s. The two Offhand controls have different endpoints.</p>
<section><table><thead><tr><th>Round</th><th>Input → output</th><th>ASK</th><th>Mail</th><th>RESULT</th><th>Outbound (s)</th><th>Next (s)</th><th>Relay intervals</th><th>Event to next (s)</th><th>Timer to acceptance (s)</th></tr></thead><tbody>${rows}</tbody></table></section>
<p class="sub">Mail times use inbox internalDate. A dash means no next dispatch. Relay times use the original created_at field with a shared offset applied for publication.</p>
<details open><summary>Evidence and limitations</summary><p>20 unique DMs, 10 email threads, 10 trusted events and 10 ChatGPT outputs matched. All ASK receipts said queued_unconfirmed. Event timestamps reused RESULT creation times, so actual delivery latency remains unknown. Private IDs and accounts are omitted.</p></details>
<details open><summary>Long waits</summary><p>Three recurring monitor trials took 44, 846 and 750 seconds. In the two long waits the email was already present. Internal causes are unknown. With normal event handling paused, the Offhand timer control averaged ${r.control.returnToAck.mean} s, including ${r.control.returnToStart.mean} s before startup. The native event control averaged ${r.offhandEvent.returnToAck.mean} s. These are separate samples.</p></details>
<details><summary>Open questions</summary><p>Fresh installation, computer-off operation, long-term stability and concurrent cloud recovery require independent testing. Historical connection state cannot confirm current account eligibility.</p></details>
<footer class="sub">Redacted historical measurements · Offline report · Neither DM-only wake-up nor a 60-second guarantee has been established.</footer></main></html>`





































}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 writeFileSync(new URL('../RELAY-EVIDENCE.html',import.meta.url),report())

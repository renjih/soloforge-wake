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
   return '<div class="interval"><span>第 '+r.n+' 轮</span><div><div class="scale">'+
     '<i style="width:'+first/1.5+'%"></i><b style="width:'+middle/1.5+'%"></b><em style="width:'+last/1.5+'%"></em></div>'+
     '<small>'+first+' ＋ '+middle+' ＋ '+last+' 秒</small></div><strong>'+r.resultToAck+' 秒</strong></div>'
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
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none'">
<title>SoloForge Wake · 十轮交接证据</title>
<style>
*{box-sizing:border-box}body{color:#15373a;background:#f6f6f2;font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif;margin:0}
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
<header><div class="label">SOLOFORGE WAKE　 /　 AGENT RELAY　　 历史实验 · 公开时间轴已平移</div>
<h1>十轮自动签收的两次实测</h1>
<h2>八个监控分配十轮</h2>
<p>首发至最后签收 ${lanes.firstAskToLastAck} 秒。收件到结果均值 ${fmt(lanes.aggregate.mailToResult.mean)} 秒，最慢 ${lanes.aggregate.mailToResult.max} 秒。第 9、10 轮复用前两条监听，分别用时 ${lanes.reuses[0].mailToResult} 和 ${lanes.reuses[1].mailToResult} 秒。</p>
<p>结果到最终签收平均 ${fmt(lanes.aggregate.resultToAck.mean)} 秒，最长 ${lanes.aggregate.resultToAck.max} 秒。60 秒内签收 ${lanes.ackWithin60} / 10。真实云端 503 自动恢复仍待验证。下方图表使用较早的基线样本。</p>
<h2>基线 · 十个监控分配十轮</h2>
<p>独立身份复验 · 限定 <strong>L4</strong>。预设十个 Gmail 监控和一个 Relay 事件任务。启动后无人工补发或批准。观察电脑开机。</p></header>
<div class="row"><article>首发至末次签收<strong>${Math.floor(v.firstAskToLastAck/60)} 分 ${v.firstAskToLastAck%60} 秒</strong><small>终值 ${v.timeline.at(-1).value} · ${v.emails} 封邮件</small></article>
<article>回传至最终签收均值<strong>${summary.resultToAck.mean} 秒</strong><small>最慢 ${summary.resultToAck.max} 秒 · 60 秒内签收 ${v.ackWithin60} / 10</small></article>
<article>回传至事件读取均值<strong>${summary.resultToEventRead.mean} 秒</strong><small>60 秒内读回 ${v.readWithin60} / 10</small></article></div>
<h2>回程时间花在哪里</h2>
<p class="legend sub"><i></i>结果写入 → 工作线程启动　<b></b>线程启动 → 该轮最终签收　满宽 180 秒。日期相同，时刻显示至秒。</p>
<section><table><thead><tr><th>轮</th><th>结果</th><th>派单</th><th>回传</th><th>启动</th><th>读事件</th><th>签收</th><th>启动前 秒</th><th>启动后 秒</th><th>回程 秒</th><th>回程分解</th></tr></thead><tbody>${named}</tbody></table></section>
<p>工作线程启动前平均 ${summary.resultToWork.mean} 秒，启动后平均 ${summary.workToAck.mean} 秒。前九轮的签收包含派发下一轮，时间有重叠。工作线程包含模型与工具执行，纯通信耗时未知。</p>
<h2>新规则复验 · 四轮分开计数</h2>
<p>回程平均 <strong>${study.aggregate.resultToAck.mean} 秒</strong>，中位 ${study.aggregate.resultToAck.median} 秒，${study.ackWithin60} / 4 在一分钟内签收。两组样本的时段和轮数不同，尚不能确认提速。</p>
<p class="sub legend"><i></i>等待线程启动　<b></b>启动至三项核验返回　<em></em>后续处理至最终答复　虚线标出 60 秒，满宽 150 秒。</p>
${bars}
<p>前三轮还需派发下一单，末轮只签收。轮次耗时相加为 ${span.combined} 秒，扣除重叠 ${span.overlap} 秒，实际连续耗时 ${span.wall} 秒。四条派单状态仍显示 queued，另有独立结果及签收证据。</p>
<details open><summary>故障对照 · 只读找回花了 ${gap.resultToRecovery} 秒</summary>
<p>另一编号按计划被主任务排除。结果写入至预约时间 ${gap.resultToDue} 秒，实际晚启动 ${gap.schedulerLag} 秒，备用任务再用 ${gap.scheduledWork} 秒找回原结果。未重新派单。没有补写主任务签收，也没有证明恢复后会自动继续。</p></details>
<h2>同一个监听接收不同任务</h2>
<p>三个独立编号，第一项私信读取失败，辅助恢复。余下两项未重配，邮件到结果分别为 <strong>${reused.rows[1].mailToResult} 秒</strong> 和 <strong>${reused.rows[2].mailToResult} 秒</strong>，最终回程 ${reused.rows[1].resultToAck} 秒与 ${reused.rows[2].resultToAck} 秒。样本不足以确认固定周期。</p>
<details><summary>如何核验与复现</summary><p>运行 node tools/isolated.mjs 复核脱敏记录。对照同一私信、邮件、触发事件、任务线程与最终输出。未核实全新账号、关机运行或长期稳定性。安装和复验见 docs/legacy.md。</p></details>
<h2>早期独立样本 · 终点不同</h2><p>下方以末次 RESULT 为终点。该组缺少签收时钟，不能与上方的签收时间直接比较。</p>
<div class="row"><article>首条 ASK 到最后 RESULT<strong>19 分 28 秒</strong><small>不含末轮签收，终值 18430</small></article>
<article>ASK 至 RESULT · 10 轮<strong>${r.relay.askToReturn.mean} 秒</strong><small>平均值，最慢 46 秒，含 Gemini 工作</small></article>
<article>RESULT 至下一条 ASK · 9 次<strong>${r.relay.returnToNextAsk.mean.toFixed(1)} 秒</strong><small>平均值，含核对和再次派发</small></article></div>
<h2>每轮如何继续</h2>
<div class="flow"><span>ChatGPT</span> → Relay 私信 + Gmail 标记 → <span>Gemini 监控</span> → 读取并返回 RESULT → <span>Relay 事件</span> → ChatGPT 核验并派发或结束</div>
<h2>逐轮原始观测</h2>
<p class="legend sub"><i></i>派单至返回　 <b></b>返回至下一派单　 条形满宽 150 秒。最右两列是独立 Offhand 对照，定时组终点不同。</p>
<section><table><thead><tr><th>轮</th><th>输入 → 输出</th><th>ASK</th><th>邮件记录</th><th>RESULT</th><th>正向 秒</th><th>至再派 秒</th><th>Relay 两段用时</th><th>对照事件<br>至再派 秒</th><th>对照定时<br>至签收 秒</th></tr></thead><tbody>${rows}</tbody></table></section>
<p class="sub">邮件记录取收件箱 internalDate。破折号表示末轮没有后续派单。Relay 的消息时间取自原始 created_at，未用会话气泡时间替代。</p>
<details open><summary>核验依据与边界</summary><p>20 条唯一私信、10 个独立邮件会话、10 个受信事件、10 条 ChatGPT 验收输出一致。所有 ASK 的发送状态都是 queued_unconfirmed。事件时间沿用 RESULT 创建时间，无法推算实际投递耗时。原始 ID 与账号未公开。</p></details>
<details open><summary>为什么有时会等十几分钟</summary><p>Relay 持续监听样本三轮分别用时 44、846 和 750 秒。两次长尾发生在邮箱已有标记后，具体内部环节未知。Offhand 定时组暂停了正常事件处理，回程平均 ${r.control.returnToAck.mean} 秒，其中 ${r.control.returnToStart.mean} 秒发生在计划启动前。原生事件对照组返回至签收平均 ${r.offhandEvent.returnToAck.mean} 秒。三个试验分别统计。</p></details>
<details><summary>未满足的交付条件</summary><p>历史连接状态不能代表当前账号。全新账号安装、关机运行、长期稳定性和云端并发恢复尚待核实。原始会话可由账号持有人核查，外部复现仍需独立试验。</p></details>
<footer class="sub">内部验收材料 · 仅含脱敏统计 · 离线可用 · 禁止据此宣称纯私信双向唤醒或 60 秒保证</footer></main></html>`
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 writeFileSync(new URL('../RELAY-EVIDENCE.html',import.meta.url),report())

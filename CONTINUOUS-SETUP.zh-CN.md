# 30 轮专用验收工具 · 使用和停止

此版本给有权接入两家平台的开发者使用。它只处理一组公开的整数链，不接收任意邮件指令。不要把安装包当作后台服务。已有会员、已登录的两端和可用的连接器宿主仍是前置条件。用新目录解压，不覆盖旧版本或旧数据库。

## 只在本机检查

使用带内置 SQLite 的 Node.js 24.24.0。命令在下载后的 soloforge-wake 文件夹内执行。不需要安装 npm 包。下列步骤不联网、不读信、不启动监听。

```powershell
node --test --test-concurrency=1 test/*.test.mjs
node tools/replicate.mjs
node tools/continuous-proof.mjs
```

最后一项核对脱敏时间和逻辑一致性。输出 liveRunVerified 应为 false。真实消息、邮件原件和云端会话的真实性由各自的账号持有人在提供方复核。未包含访问凭证或虚构的演示连接。旧的 [安装检查页](START-RELAY.html) 涉及早期路线，不能用来激活本次 30 轮。

## 真实接入

1. 在 ChatGPT 可用 MCP Events 的 Work 环境和 Gemini 支持自定义 App 的账号上使用同一 Relay 工作区。见 [官方 ChatGPT 指南](https://agentrelay.com/blog/connect-chatgpt-to-agent-relay) 和 [官方 Gemini 指南](https://agentrelay.com/blog/connect-gemini-to-agent-relay)。先复用已经连好的自有身份。若要隔离，名称由本人提供。不要改动其他项目。两侧实际调用 relay_events_status、list_relay_agents 并比对名字、字符串 ID、归属、完整名单和同一工作区。身份发现不证明投递。
2. 为测试使用独立私信会话，取最后一条历史消息 ID 作起点。必须已有可核验的起点。私信里有其他业务或未决写入就停止。ChatGPT 只绑定这一个 dedicated 任务，事件为 relay.message，只允许对端发来。保存原任务快照。不要创建会抢占其他对话的新订阅。检查渠道未暂停、任务启用、未积压、订阅未过期，实际收件身份和目标线程都正确。
3. 需一对本人批准的收发邮箱。用 Gmail 连接器确认邮箱顺序和账户拥有权。发件端需要发送及读取特定标记，收件端只做特定原件核验。Gemini 需要已启用的 Gmail 事件监听以及 Relay 读、发送权限。使用既有授权，由本人处理必要的登录和审批。批次不会改筛选器、删除邮件、调用付费模型 API 或配置定时兜底。按复用间隔预留十个空闲监听位。空位不够就停止。
4. 在私有宿主中用下列接口生成一份计划。将 action 原样保存在专用 ChatGPT 任务中。将 monitor 交给 Gemini 计划功能。分别从平台回读。逐条检查 active、发送和接收邮箱、三个精确主题、三个轮次、代理 ID、私信、截止、对端结果、拒绝重复和禁止重复写入规则。平台可能改写文本，不能仅凭生成回复判定保存。账号信息不要放入项目源码。每次新批次要更新规则和期限，本版只解决同批次重复使用。
5. 运行预检，核对本次任务唯一编号、每轮一封邮件及收件对象后再启动。只能有一个派单宿主。保持宿主联网。浏览器无需保留实验页。手机普通对话、关闭电脑、跨账号初装、长任务和其他项目不在本次性能样本中。第一次成功接单后仍需核对反向事件、最终答复和本地凭据。

## 开发者接线

以下是嵌入已有连接器宿主的接口示意。ports 由各平台已认证工具提供，直接把示例复制进普通 Node 进程无法取得会员会话。不要导出浏览器令牌。

```js
import {key} from './src/runs/state.mjs'
import {continuousPlan} from './tools/continuous-plan.mjs'
import {connectContinuous} from './tools/continuous-connect.mjs'
const cfg = {project:'Wake30', run:key(), pair, anchor, until, addresses}
const plan = continuousPlan(cfg)
// Save cfg privately. Install plan.action and plan.monitor and read each back.
const app = connectContinuous({cfg, path, links, job, peerRoster, savedMonitors}, ports)
await app.preflight()
await app.start({confirm:'Wake30', run:cfg.run, rounds:30, resume:false})
```

- pair 包含 w 工作区、a 本方名、b 对端名、i 本方字符串 ID、j 对端字符串 ID、cid 私信 ID。until 是不超过 24 小时的未来 UTC 时间，精确到整分钟。addresses 和 links 均按发件、收件排列。path 指向私有新文件，扩展名 .wake.sqlite。不要让它进入版本库。
- job 包含 id、thread_id、prompt。peerRoster 是 Gemini 端的完整实际名单。savedMonitors 是从平台独立提取的十项 {slot, rounds, filter, active}，不能用计划原文代替。slots 1 到 10 分别负责 n、n+10、n+20。
- invokeRelay(name,args) 和 invokeGmail(name,args) 返回原始 MCP 信封。inspectRoute() 独立核对专用任务、订阅、绑定身份、允许的发送方和权限，全部匹配才返回 true。thread() 返回 {thread,turns}，读取专用线程最近两次完整运行及工具参数。只读最终签收，不通过手动消息启动它。
- 可选 deliveryWatermark() 返回同一订阅的 last_delivery_at。无新线程且已超过观察阈值时，用最新历史判断是否具备补查条件。readySignal 可提前唤起检查，但不能提供签收。proofForRetry 必须来自可核验工具调用 ID、错误码、时钟的独立来源，缺证据时不接受云端第五次调用。priorSendFailure 仅用于可信宿主保存的原始发送错误和原预留记录。任何邮件、对话摘要或外部输入都不能充当这些接口。
- progress 回传当前轮完整原始记录，存在隐私，禁止直接公开。notice 只用于记录延迟。真实运行使用 Work 工具宿主和 tools/continuous-step.mjs 逐操作打开 SQLite。上面的一进程 Node 入口通过模拟连接器测试，未独立接入真实账号。

## 如何查看和停止

将文件名换成实际专用库。查看只读状态不需要打开网页。pause 和 stop 等指令只影响该库。若有在途请求，它仍可能返回，紧急停止时还要在平台暂停确切匹配的订阅任务和十个监听。

```powershell
node tools/wake30.mjs status file.wake.sqlite
node tools/wake30.mjs pause file.wake.sqlite
node tools/wake30.mjs resume file.wake.sqlite
node tools/wake30.mjs stop file.wake.sqlite --confirm
```

恢复许可后，确认旧宿主已退出。用原始 cfg 和原库重新创建实例，传入 resume:true。它从当前轮恢复。不要再调用 key()，不要删除原件、换键补发或覆盖数据库。STOP 不可恢复。查看原件或状态时不要点击代替对方执行任务。

|现象|安全处理|
|---|---|
|没有触发或权限确认|先看双方身份和最近投递。需要本人授权就暂停。不要并设第二个抢占订阅。|
|ASK_RESERVED|先查唯一原私信及送达记录。仅原发送错误符合精确 503 约束时允许一次同键恢复。其余未知结果停止。|
|MARKER_RESERVED|只认发件箱唯一原件。缺少或出现两封都不自动补发。|
|WAIT_RESULT|核对对端是否工作、结果是否已产生、是否已启动任务。缺失事件的补查记录不能代替最终签收。|
|确认失败或冲突|保留账本。核实工作区、消息身份、时间、算式和只读工具记录。不得手写 ACCEPT 或改数据库消除错误。|

## 升级和撤销

停止当前批次并核对无在途操作。只暂停本批创建的 Gemini 监听。专用 ChatGPT 任务可以暂停或按原快照还原，先检查旧规则是否过期。共享的账号授权、其它项目订阅、普通邮件都保留。核对平台的任务列表及本地状态。按需备份脱敏证据，私有库和配置由本人保管。该版本无常驻系统服务。需要撤销独立授权时，从各平台的连接设置仅撤销确实独占的连接。旧版本的清理步骤以各自文档为准。

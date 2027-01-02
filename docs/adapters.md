# 指定会话双向传话

核心只收发消息。应用可以按需导入 [adapters/index.mjs](../adapters/index.mjs)。必须由已经获得许可的宿主指定对端。没有常驻监听、自动登录、搜索最近会话、自动续投或付费 API 回退。任何端点一次只允许一个 turn。只传 UTF-8 文本，附件交给支持附件的信箱。携带附件调用文字端点会在发送前失败。

## 接入条件

普通会员聊天可用[前台窗口接入](foreground.md)。下表介绍本地命令和事件通道。

| 接口 | 如何指定目标 | 如何识别回传 |
| --- | --- | --- |
| [Codex App Server](https://developers.openai.com/codex/app-server/) | 已登录 ChatGPT 的本地 Codex，以 thread/resume 选择 UUID | 发出正文前核对线程，只接收本轮已完成的最终答复 |
| [Gemini](https://antigravity.google/docs/cli/commands/resume/) | 已有 Google OAuth 的 Antigravity CLI，指定模型和 --conversation | 核对成功结果和 conversation_id |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | 本机订阅登录，使用 --resume | 核对成功结果和 session_id |
| [ChatGPT Work](https://agentrelay.com/blog/connect-chatgpt-to-agent-relay) | 已绑定事件订阅的 Relay 收件端 | 由宿主传入与对端和原消息号一致的回复 |
| [Grok Bot](https://agentrelay.com/blog/connect-grok-bot-to-agent-relay) | 已绑定唤醒 Routine 的 Relay 收件端 | 同上 |

表中的接口分别面向本地客户端和指定的事件收件端。不支持按网页标签、姓名猜测账号或向任意普通网页对话推送。ChatGPT 和 Grok 共用 Relay 传输，宿主负责在调用前确认绑定的对端产品和会话。没有对应绑定时，请保持该接口关闭。

## 本地命令

用 Node.js 24.2 或更新版本。无需安装运行依赖。将原文通过标准输入交给命令，每次只执行一轮。UUID、模型名和客户端路径请替换为已核准的值。命令行示例使用 POSIX 语法。

```sh
printf '%s' 'ping' | node bin/wake.mjs codex --session "$CODEX_SESSION"
printf '%s' 'ping' | node bin/wake.mjs gemini --session "$AGY_SESSION" --model "$GEMINI_MODEL"
printf '%s' 'ping' | node bin/wake.mjs claude --session "$CLAUDE_SESSION"
```

程序默认从可信 PATH 中寻找 codex、agy 或 claude。需要指定安装版本时加 --exe 和绝对路径。返回的 JSON 包含 provider、session 和 text，可能涉及私密信息。仅在允许新建会话时，才用 --new 取代 --session UUID。之后使用返回的会话号。不会自动新建来替代失败的恢复。

现有登录和会员额度由客户端管理。程序遇到常见 API 计费环境变量会停止，Codex 检查登录及额度窗口，Gemini 检查可用模型和额度并关闭积分选项，Claude Code 要求可以辨认的订阅登录。客户端版本或返回格式不支持时，程序会停止。会员调用会占用额度。宿主应事先关闭额外用量付费和自定义计费路径，尤其是无法读出剩余额度的 Claude Code。

## 一次往返

也可以直接指定两个已经绑定的本地会话。以下命令先唤醒 Gemini，再把实际回复送回 Codex。调换方向时将对应的模型选项改为 --return-model。两端均需已有会话号。

```sh
printf '%s' 'ping' | node bin/wake.mjs gemini --session "$AGY_SESSION" --model "$GEMINI_MODEL" --return-to codex --return-session "$CODEX_SESSION"
```

使用库接口时，可以将本地客户端换成下面的事件对端。

```js
import {local, exchange} from './adapters/index.mjs'

const a = local({provider:'codex',session:process.env.CODEX_SESSION})
const b = local({provider:'gemini',session:process.env.AGY_SESSION,model:process.env.GEMINI_MODEL})
const result = await exchange(a,b,'请只回复收到')
```

先将原文送往 b，将 b 的实际回复原样送回 a。返回的 outward 和 reply 分别是两端输出。交换参数即可调换方向。不会将 a 的回答再送回 b。两端都应当是获准互传内容的专用对话。调用超时或第二步失败时，请先在指定客户端核对交付情况再决定如何恢复。不要自动重跑整次往返。

在本地信箱中，可以用 `{onMessage:receiver(b),onReply:handleReply}` 作为对端配置。receiver 从本地信箱取出文本并通过原消息号回复。接到已有回复时不会再唤醒会话。并发消息由宿主排队或显式处理拒绝。

## 通信通道

[直接通信示例](transports.md) 提供本机端口、进程管道、WebSocket 和自定义服务的接入方式。这些路径都可以独立运行。下面是已绑定 Agent Relay 的用法。

## 已绑定的事件通道

```js
import {chatgpt, grok, local, receiver} from './adapters/index.mjs'

// self、peer、mcp 和 register 来自已经登录并完成绑定的宿主。
const client = local({provider:'codex',session:process.env.CODEX_SESSION})
const peerLink = chatgpt({self,peer,
  callTool:(name,args) => mcp.callTool({name,arguments:args}),
  onMessage:receiver(client)
})
// 只传来自相同授权连接的可信事件元数据。
const stop = register(event => peerLink.receive(event))
try {
  const answer = await peerLink.turn('ping')
  // answer.text 是该消息的关联回复。
} finally {
  stop()
}
```

已有 Grok Bot 对端时使用 grok 替换 chatgpt。register 是宿主现有的事件分发函数，返回取消本地回调的函数。它不应创建新订阅。示例中的 onMessage 会将对方主动发来的新消息交给本地会话，并回复该消息。仅需收取关联回复时省略 onMessage。适配器不自行设置订阅、Routine 或回复权限。

- callTool 接收工具名和参数，返回结构化结果或带 structuredContent 的 MCP 响应。发送结果应包含 message_id。仅需发信时，调用 send(text,{key}) 并为每条消息提供唯一且可复用的幂等键。status(id) 仅按需查询一次。遵守服务端的下一次查询时间。
- 宿主将已认证事件规范化为 `{type:'relay.message',data:{from,agent,messageId,text,replyTo}}`。from 必须是 peer，agent 必须是 self。回复必须携带原消息 ID。缺失关联信息的线程回复不得当作新消息提交。禁止从正文推导身份或回复关系。
- turn 等待匹配回复，默认 90 秒。只有提交回执时仍会超时，错误携带 key 以及已知的 id。每个活动端点在内存中保留最近 1024 个已见事件编号。需要跨重启去重时，由宿主持久化事件游标和已处理编号。
- 本地进程传话只在临时工作目录启动。工具限制是额外保护，不能替代客户端隔离和对端授权。仅将可信测试内容发给受控会话。不得把未过滤的公共收件箱接到能执行操作的客户端。

## 验证范围

运行 npm test 只使用本地端口、模拟响应和临时子进程。测试覆盖五个接口之间的 20 个有方向的组合、原始换行、会话错位、迟到或重复回复、提前到达的回复和超时。它无法证明某个会员账号在线，或某个具体网页对话可被唤醒。真实联调应按 [计量说明](measurement.md) 独立记录。

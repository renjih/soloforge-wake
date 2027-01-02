# SoloForge Wake

把原话和附件送到指定会话，收到回复后按原消息编号传回。

Node.js 24.2 或更新版本，无第三方运行依赖。普通传话入口为 [src/index.mjs](src/index.mjs)。旧的 split/wake/index.mjs 路径仍可使用。

```js
import {connect} from './src/index.mjs'

const link = connect(
  {onMessage: console.log, onReply(message) {
    console.log(message.inReplyTo, message.text)
    link.close()
  }},
  {onMessage(message, reply) { reply(message.text, message.files) }}
)
link.left.send('你好', [{name: 'a.txt', text: '保留换行\n'}])
```

`onDelivered` 表示对端信箱收到完整内容。只有收到实际回复才触发 `onReply`。不推断人工阅读、客户端执行或业务完成。适配器应保留正文、顺序和关联编号。

使用 `openWake(port, options)` 接入独立可信的一对一 MessagePort。默认信箱仅在内存中存在。按需为每个对端分别指定私有 SQLite `path`。持久信箱会保存原话与附件。不要共享或复用不同对端的数据库。可用 `status(id)`、`read(id)`、`pending()`、`unread()` 查看消息，`retry(id)` 用原编号向对端信箱再次投递。`redeliver(id)` 会重新调用本地处理器，若外部执行结果未知，应先人工确认，防止重复触发。完成后调用 `close()`。

## 可选的 AI 会话接口

[选择通信通道](docs/transports.md) 支持本机 MessagePort、独立进程的标准输入输出、已连接的私有 WebSocket 和自定义消息服务。Agent Relay 是可选通道，原有配置继续可用。两端可以同时发起唤醒。

[后台双向唤醒测试](docs/background.md) 连接指定的会员会话与已有的私有事件通道。只传随机编号，限制发送方、时长和次数，使用本地记录拦截重复触发。需要宿主提供已授权的事件源。

[前台会员会话](docs/foreground.md) 可通过已授权的宿主向已打开的 ChatGPT 网页、Claude 桌面和 Grok 网页发送单行唤醒消息，核对原会话中的实际回复。需要中文界面和可操作的前台窗口。

[接入说明与双向示例](docs/adapters.md) 包含 Codex、Gemini、Claude Code 的本地会话和 ChatGPT Work、Grok Bot 的已绑定 Relay 对端。仅支持文字。后两种需要宿主提供现有的连接与事件源。使用前核对会话和会员用量设置。运行 npm test 进行离线检查，测试不会向真实账号发送消息。

[计量说明](docs/measurement.md) · [贡献说明](CONTRIBUTING.md)

旧的融合版、研究工具、接力示范和历史测试仍可从 [b92ecbb](https://github.com/renjih/soloforge-wake/tree/b92ecbb494961dd6e89e8b6d8ead538307ced483) 获取。旧研究数据无需转换，旧入口请使用匹配的研究工具。此版本不运行研究工作流。

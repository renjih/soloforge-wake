# 后台双向唤醒测试

后台入口只传随机编号。可以通过[本机端口、进程管道、WebSocket 或自定义收发服务](transports.md)连接已绑定的会员会话，也可以使用 Agent Relay。没有打开网页、抢占输入焦点、注册账户、创建订阅、修改回复权限或查询整个收件箱的行为。没有提供事件源时，启动进程本身不会让远端聊天自动回复。

## 选择通道

两端都有本机客户端时可用私有端口或进程管道直接通信，无需 Agent Relay。双方均可同时发起探测。已有专用 WebSocket 时可复用该连接。以下表格和宿主示例说明 Agent Relay 接法。

| 对端 | 需要已有的能力 | 如何验证 |
| --- | --- | --- |
| [ChatGPT Work](https://agentrelay.com/blog/using-chatgpt-threads-like-grok-bots) | 云端 Work 对话可接收 Relay 消息事件，并允许向指定测试发送方回复 | 由事件触发回复，保留原消息号 |
| [Claude Code](https://code.claude.com/docs/en/channels) | 已登录且正在运行的接收通道，或把已绑定的 Claude Code 会话作为本地接收端 | 保持客户端在后台，核对实际回传的编号和会话 |
| [Grok Bot](https://agentrelay.com/blog/connect-grok-bot-to-agent-relay) | 独立 Bot 身份、已启用的消息触发例程和回复权限 | 发送一次探活，核对例程执行和关联回复 |

普通聊天窗口与上述后台通道分别绑定。不能将浏览器会话地址或前台客户端名称当作 Relay 身份。绑定时先核对双方均为自有的测试端，只允许对应的发送者。不要复用生产通道，尤其不要扩大既有账号的自动回复范围。接入客户端可能消耗会员额度，先确认计划和额外计费设置。

## 在已授权的宿主里运行

每个实例只连接一个对端和一条本地会话。宿主负责身份确认、已有的 MCP 连接和事件订阅。将该连接的真实事件传给 Wake，不接收任意网络请求。不要把正文解析成事件、接收者或授权指令。

```js
import {background,local} from './adapters/index.mjs'

export function startTest(host,config) {
  return background({
    provider:config.provider, self:config.self, peer:config.peer,
    path:config.path,
    endpoint:local(config.client),
    durationMs:300000, timeoutMs:60000, maxMessages:4,
    callTool:(name,args)=>host.callTool({name,arguments:args}),
    subscribe:receive=>host.onVerifiedDirectMessage(receive),
    onState:({state,direction})=>console.log(direction,state)
  })
}
```

onVerifiedDirectMessage 必须同步返回取消该本地回调的函数。回调只接收受信任宿主提供的 relay.message 事件。data 中需要 from、agent、messageId 和 text，直接回复还需要 replyTo 表明原始消息号。只接收当前测试开始后的新消息，禁止加载旧消息作为新任务。回复缺少原消息号时，宿主应丢弃该事件。callTool 将调用转交给同一绑定身份，返回具有 message_id 的提交回执。

- 调用 route.probe() 会生成新编号，发给指定远端。只有实际收到该远端带正确原消息号和编号的回复，并在绑定的本地会话再次得到原编号，才返回 true。
- 从对端主动发送单行编号也可触发本地会话。消息只允许 WAKE- 后接 10 到 32 位大写十六进制字符。首次使用专用对话时，先在对端约定原样回复这样的编号，不调用工具，不附加解释。普通正文、附件、群聊和错配回复均不触发。
- 只用同一个方向的 reply-submitted 不能证明对方收到。双方分别发起一次探活，各自检查 roundtrip-confirmed。测试中不应点击对话、手动检查收件箱或替对方回复。
- 默认 5 分钟或 4 次触发后关闭，单次运行最长 1 小时。等待 route.finished 或显式调用 await route.close()。关停会移除回调并丢弃迟到的结果。已经交给外部客户端的执行可能直到客户端超时才结束。
- 同一对端的消息编号和随机码以摘要记入私有 SQLite 文件。即使进程重启也不重放已受理的编号。发生崩溃或回执丢失时，记录只能证明受理过，请核对原会话。程序不会改用新编号自行重试。

## 使用 Agent Relay 的独立进程

也可由宿主以私有标准输入输出管道运行 `node bin/background.mjs /absolute/path/route.private.json`。不开放网络端口。配置保存在本地私有目录，禁止加入版本库。以下值仅为示意，client.session 必须替换为本机已获准的会话 UUID。client.executable 可选，若提供必须为官方客户端的绝对路径。直接用进程管道互传时改用 [stdio 配置](transports.md#独立进程)。

```json
{
  "provider":"chatgpt",
  "self":"local-test",
  "peer":"remote-test",
  "path":"/private/wake-peer.sqlite",
  "durationMs":300000,
  "timeoutMs":60000,
  "maxMessages":4,
  "client":{"provider":"codex","session":"EXISTING-SESSION-UUID"}
}
```

每行一个 JSON 对象。仅由已认证的宿主控制管道。不得把管道暴露给客户端消息正文或公共网络。

| 方向 | type | 处理 |
| --- | --- | --- |
| 宿主输入 | probe | 发起一次测试 |
| 宿主输入 | event | event 字段为上述专用连接的已确认事件 |
| 进程输出 | request | 宿主核对 name 为 send_relay_message，使用 args 原样调用已有连接，保留 id |
| 宿主输入 | receipt | 将 request 的 id 及工具返回的 receipt 送回 |
| 进程输出 | state、probe-result | 分别表示状态和最终 ok 值 |
| 宿主输入 | stop | 停止接收，不再回传迟到结果。关闭输入管道也会停止 |

ready 仅表示本地程序就绪。closed 表示本地回调已关闭。进程不管理远端权限或例程的生命周期。离线回归使用 `npm test`，覆盖双向事件、重启去重、回执错配和限时停机，不会向真实账号发送消息。

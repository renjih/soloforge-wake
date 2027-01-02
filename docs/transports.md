# 选择唤醒通道

同一条连接只绑定两个端点。宿主负责登录、确认双方身份和取得私有连接。Wake 只处理消息、关联回复和停止接收。每条连接使用一种通道。提交失败或等不到回复时不会切换到别的服务重发。

| 已有条件 | 入口 | 发送方式 |
| --- | --- | --- |
| 同一 Node.js 应用或工作线程 | `portTransport(port)` | 一对独占 MessagePort，各用一端 |
| 两个独立进程 | `bin/background.mjs` 配置 `"transport":"stdio"` | 宿主只转发两端的 message 行 |
| 两台机器已有经过身份确认的专用 WebSocket | `socketTransport(socket)` | 每条消息一个 JSON 文本帧，最多 32768 个 UTF-8 字节 |
| 已有点对点消息服务 | `duplexTransport({post,subscribe})` 或直接实现 send 和 subscribe | 见下文的消息格式 |
| 已接入 Agent Relay | [旧版调用](background.md#在已授权的宿主里运行)或 `relayTransport` | 保留工具名和 Relay 事件格式 |

上述通道可供同一个后台测试入口选择。切换通道不会自动让某款 AI 的网页获得后台收信能力。服务端或已绑定的客户端必须能接收消息，向该会话提交内容并取回实际回复。

## 本机双向实测

下面的函数只在调用者传入两个专用会员端点后运行。两个端点都要先在原对话约定只回显随机编号。可用 `local({provider:'codex',session:...})` 和 `local({provider:'claude',session:...})`。使用前核实会员额度、额外计费配置以及两端的会话归属。传入不同的私有数据库绝对路径。

```js
import {MessageChannel} from 'node:worker_threads'
import {background,portTransport} from './adapters/index.mjs'

export async function probeBoth(a,b,pathA,pathB) {
  const {port1,port2}=new MessageChannel()
  let left,right
  try {
    const limits={durationMs:90000,timeoutMs:60000,maxMessages:2}
    left=background({...limits,self:'a',peer:'b',endpoint:a,path:pathA,
      transport:portTransport(port1)})
    right=background({...limits,self:'b',peer:'a',endpoint:b,path:pathB,
      transport:portTransport(port2)})
    return await Promise.all([left.probe(),right.probe()])
  } finally {
    await Promise.all([left?.close(),right?.close()])
    port1.close()
    port2.close()
  }
}
```

两个方向可以同时发起。每端各处理一条新请求和一条关联回复，对同一会员会话的调用始终排队。两项均为 true 才表示两端都完成了往返。每项都要求对端按原消息号返回正确编号，且本地已绑定会话实际回显。上述端口只承载本页的消息格式。要传原文与附件，请在独立端口上使用核心的 [openWake](../README.md)。

## 独立进程

用 `node bin/background.mjs /absolute/path/route.private.json` 启动。两端分别配置，调换 self 和 peer，使用各自的会话号与私有文件路径。

```json
{
  "transport":"stdio",
  "self":"a",
  "peer":"b",
  "path":"/private/a.sqlite",
  "client":{"provider":"codex","session":"EXISTING-SESSION-UUID"},
  "durationMs":90000,
  "timeoutMs":60000,
  "maxMessages":2
}
```

1. 宿主等待两个进程的 `ready`，分别向标准输入写入一行 `{"type":"probe"}`。
2. 仅将 `{"type":"message","message":{...}}` 原样转交另一端。发起、停止、状态和结果均是本地控制信息，禁止转给另一端。不要把整个标准输出直接接到对方的标准输入。
3. 核对每端 `probe-result` 的 ok 值，结束时向仍在运行的端点发送 `{"type":"stop"}`，等待 `closed` 及进程退出。收到消息或显示 ready 都不能代替确认。

没有 transport 字段的原有进程配置保持 Relay 行为。stdio 不接受 Relay 专用的 event 和 receipt，也不输出工具请求。

## 接入其他收发服务

后台传入 `background({self,peer,transport,endpoint,path})`。provider 可省略，默认标签为 direct。传入 transport 后不能同时传入旧版 callTool 或 subscribe。

- `transport.send({from,to,key,text,inReplyTo})` 以 key 作为幂等键提交一次，返回且仅返回 `{from,to,id,inReplyTo}`。id 是该服务确认的消息号。失败时抛错。
- `transport.subscribe(receive,stop)` 只绑定新到达的私信，同步返回取消本地回调的函数。断开时调用 stop。宿主保留对连接的所有权。
- 交给 receive 的对象严格包含 `{from,to,id,text,inReplyTo}` 五个字段。新消息必须明确传 null 作为 inReplyTo，回复必须带原始消息号并使用新的 id。身份和消息号为不含空白、长度 1 至 256 的字符串。群发、附件、不完整以及关联不明的消息应在入口丢弃。后台探测只处理 WAKE- 后接 10 至 32 位大写十六进制字符的单行编号。
- 若通道支持自定消息号，可用 `duplexTransport({post,subscribe})`。post 收到上述五字段对象，id 取自 key。WebSocket 和 MessagePort 都使用这套格式。传输层必须保留字段，尤其不能丢弃值为 null 的字段。
- 例如，接邮件服务时，需要已有的授权收信端和可信发件人识别，将服务提供的 Message-ID 及 In-Reply-To 映射到 id 和 inReplyTo。无法判定是否属于新请求时应丢弃。请勿依据正文或显示名称确定身份。此仓库没有邮箱登录和收件箱扫描功能。

需要传普通文字时，可用 `direct({self,peer,send:m=>transport.send(m),onMessage})` 手动接线。宿主将已确认来源的五字段消息交给 `link.receive(message)` 并处理异常，使用 `link.turn(text)` 等待关联回复，结束时取消回调并调用 `link.close()`。该接口只在内存中去重，跨进程重启的消息游标由宿主保存。具体业务权限、文件版本和结果验收由调用方处理。

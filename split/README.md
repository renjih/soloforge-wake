# SoloForge Wake · 双向传话

**把原话和附件一起送到。对方一有回复，马上按原消息编号送回。**

单独使用 [wake](wake/index.mjs) 即可。它只依赖 Node.js 内置模块，要求 Node.js 24.2 或更新版本。普通消息没有研究阶段、评审、返修、定时轮询或文件静置等待。

## 一句话怎样往返

1. 发送方交给 Wake 原文和附件。Wake 给这条消息分配一个编号，保存发送时的内容，立即交给已连接的通道。空格、换行、代码、标点和附件顺序均保留。
2. 接收端核对消息摘要和每个附件的名称、字节数与摘要。内容完整并写入信箱后，接收端发回收件回执，同时把原话交给接收方。消息缺件或损坏时不确认收件。
3. 接收方的客户端每产生一条实际回复，就调用该消息自带的 `reply`。Wake 用原编号把回复送回去，发送方在收到事件时直接得到回复。多条消息可同时在途，先回哪条就先交哪条。同一条原话也可收到多次回复。

| 发送方看到的状态 | 实际含义 |
| --- | --- |
| `send` 返回编号 | 本端已存下这条消息，并已尝试交给通道 |
| `onDelivered(id)` | 对端 Wake 已收到完整内容，无法据此判断人是否看过、模型是否执行 |
| `onReply(message)` | 对端发回了具体内容。`message.inReplyTo` 指向对应的原话 |

## 接入已有客户端

同一台主机内可以用 `connect` 连接两个已经绑定的客户端。下面的 `forward` 和 `present` 由宿主提供。前者把收到的原话交给对端，并在对端返回实际消息时立即调用 `reply(回复原文, 回复附件)`。后者把回件交还给原发送方。

```js
import {connect} from './wake/index.mjs'

export function pair(forward, present, onError) {
  return connect(
    {onMessage: present, onReply: present, onError},
    {onMessage: forward, onError}
  )
}

// const link = pair(forward, present, onError)
// const id = link.left.send(originalText, originalFiles)
// link.left.status(id)     // 查看收件回执及关联的回复编号
// link.close()             // 处理完成后释放两个端口
```

- `forward(message, reply)` 直接取得 `message.text` 和 `message.files`。客户端若把回复作为异步结果返回，可用 `const result = await client.send(message.text, message.files)` 接收，再调用 `reply(result.text, result.files)`。仅当这个结果确实是对方的回复时才调用。回执、进度、正在编辑的文稿不自动转成回复。
- `present(message)` 可用 `message.inReplyTo` 找到原会话，用 `message.text` 和 `message.files` 原样展示。若展示或转交是异步操作，返回相应的 Promise，便于保留失败记录。
- 正文直接传字符串，附件默认为空列表。文本附件用 `{name, text}`，二进制附件用 `{name, base64}`。文件名使用安全的相对名称。需要保留任意文件原始字节时用 Base64。
- 双方已有各自的 Node.js MessagePort 时，各自在自己的端口调用 `openWake(port, options)`。每个端口专用于一个可信对端。调用 `close()` 解除 Wake 监听，外部端口由提供方关闭。

## 中断时怎样知道漏了什么

默认信箱位于内存，关闭后清空。**要跨重启保留消息，给两端分别指定独立的私有 SQLite 文件路径 `path`**。文件会保存原文与附件，请在本地私有目录使用，每个对端单独分配路径。重新打开时沿用原绑定，不会自动向外重发。

- `pending()` 列出尚未收到回执的消息。回执丢失也会导致这个状态。`retry(id)` 使用同一编号和同一份原文再次传递。只要对端保留原信箱，重复到达只补回执。
- `unread()` 列出已收到但本地处理未完成的消息。`read(id)` 可取回原文和附件。`redeliver(id)` 会重新交给本地处理函数。若外部客户端可能已经执行过，应按原编号确认其状态。
- `onError(error, id)` 接收通道、解析及转交异常。损坏到无法辨识的消息可能没有编号。发送方可从未确认列表找回原件。

## 源码分工

| 目录 | 负责什么 |
| --- | --- |
| [wake](wake/index.mjs) | 原文、附件、消息编号、收件回执和事件回传。[票据驱动](wake/driver.mjs)供已有作业使用，收到结果后交回调用方 |
| [connectors](connectors/) | 客户端、邮件、文件和应用通道的接入及身份绑定。提示词和答复格式由调用方提供 |
| [autoresearch](autoresearch/index.mjs) | 研究任务、提示词、复算、双审、裁决、返修、签收和研究文件的稳定期。原研究命令入口移至 [autoresearch/tools/study.mjs](autoresearch/tools/study.mjs)，其依赖和锁文件只在这个目录内 |
| [legacy](legacy/index.mjs) | 旧算术接力的 `openHandoff` 兼容入口 |

拆分版基于 `797a3a6`。研究流程使用 Wake 的票据驱动，普通双向消息使用直接传话入口。两条路径分开，既有研究文件通道的耗时不会因此自动缩短。

本版已做静态语法与引用核对，尚未运行测试、联调或实测时延。源码需要宿主绑定实际客户端。端到端时延取决于客户端何时给出完整回复、通道传输及本地处理时间。

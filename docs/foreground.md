# 通过已打开的会员对话传递唤醒消息

使用已登录的 ChatGPT 网页、Grok 网页或 Claude Windows 桌面端。适合需要在现有对话继续沟通的场景。仅支持当前中文界面上的单行短消息。前台宿主需要保持运行，并能读取当前窗口的无障碍文本及操作指定输入框。Wake 不读取浏览器配置、账号凭据或私有接口。

## 绑定

只使用获得许可的专用会话。在对应客户端单独开启一条聊天，以随机编号测试一次原样回复，等第一轮结束。在本机保存该对话地址，并把它与当前登录账号、指定标签页或窗口一起交给宿主。不要把真实地址、私信或窗口记录提交到仓库。不能根据标题、昵称、最近聊天或侧栏顺序匹配。

| 界面 | 绑定地址 | 收到回复时的证据 |
| --- | --- | --- |
| ChatGPT 网页 | https://chatgpt.com/c/会话编号 | 对话中新增“你说”和“ChatGPT 说”，后者显示复制操作 |
| Grok 网页 | https://grok.com/c/会话编号 | 同一会话中新增用户与 Grok 两条消息，后者显示复制响应。允许地址中的 rid 随回复改变 |
| Claude 桌面 | https://claude.ai/chat/会话编号 | 当前文档地址一致，新增用户和 Claude 两条消息，正文与回复标题一致且复制按钮已出现 |

## 接到宿主

以下示例使用宿主已选定的页面或窗口对象 surface。该对象应由宿主提供。单独在终端中执行示例不会获得浏览器控制权。

```js
import {foreground, local, exchange} from './adapters/index.mjs'

export function pair(surface, address, codexSession, confirm) {
  const chat = foreground({address, surface, confirm})
  const codex = local({provider:'codex',session:codexSession})
  return {
    toChat: text => exchange(codex,chat,text),
    toCodex: text => exchange(chat,codex,text)
  }
}
```

两个方向都只运行一轮往返。toChat 将当前输入送至前台会话，把其实际回复送回绑定的 Codex。toCodex 先送至 Codex，再把其实际回复送回前台会话。只有获准互传内容时才使用 exchange。单端调用可使用 chat.turn(text)。

- 共同接口为 getAXState({emit:false,disableDiffing:true})，返回本次完整、带数字元素序号的无障碍文本。浏览器宿主还要提供 url()、typeText(index,text) 和 pressKey(index,'Return')。桌面宿主提供 click(index) 与 typeText(text)，并在输入前确认焦点。宿主应独占这条测试会话，为每个操作设置超时，避免并发抢占焦点。
- 可选的 confirm({provider,session,text}) 在草稿核对后、提交前运行，须返回 true 才能继续。若宿主需要人工确认，请在这里获取许可。拒绝时保留草稿。再次提交前仍会检查地址和草稿。
- 只在明确调用时操作前台。默认只等待本轮回复 90 秒，期间按需读当前窗口。没有后台订阅、守护进程、自动登录、自动建会话、自动重发或额外 API 调用。客户端自身会消耗账号使用额度。

## 边界

只接受 1 至 512 个 UTF-16 代码单元的单行文本。不要附加文件、换行或首尾空格。当前适配器只接收界面中结构明确的单一纯文本回复，不拼接分段、工具结果或富文本。若界面改版、语言不同、历史被截断、目标改变、结果不明确或存在草稿，先核对原窗口。提交后发生异常时该端点会停止继续发送。确认交付情况后才能重新绑定。

测试区分三种证据。离线测试覆盖适配器与模拟界面。前台联调使用已登录窗口，由宿主分步操作并核对原会话往返。无人值守的后台唤醒还需要独立验证实际订阅和回复事件。前台联调通过只说明受控窗口中的消息可以往返。

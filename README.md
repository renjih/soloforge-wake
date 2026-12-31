# SoloForge Wake

**原话和附件完整送到，对方一有回复就立即回传。**

[拆分版源码](split/) · [双向传话入口](split/wake/index.mjs) · [接入说明](split/README.md)

使用普通传话功能只需要 [`split/wake/`](split/wake/) 和 Node.js 24.2 或更新版本。宿主负责连接实际客户端。Wake 保留原文、换行和附件，按原消息编号转交每条回复。收件回执只表示对端信箱收到完整内容。

| 模块 | 职责 |
| --- | --- |
| [Wake](split/wake/) | 传递原文和附件，接收回执，按事件回传回复 |
| [Connectors](split/connectors/) | 连接客户端、邮件与文件通道 |
| [AutoResearch](split/autoresearch/) | 按需启用研究流程，独立处理复算、评审、返修和裁决 |
| [Legacy](split/legacy/) | 保留早期算术接力接口 |

拆分版已做静态语法和引用核对。实际客户端联调及端到端时延尚未验证。

## 原融合版

> **原融合版 `797a3a6` · 错误的融合方向。AI 惹的祸。**
>
> 旧版把研究任务的评审、复算、返修和裁决与传话流程耦合在一起。Wake 的职责是完整传递原话和附件，收到回复就立即回传。研究决策由 AutoResearch 独立负责。

仓库根目录的 `src/`、`tools/`、`test/` 和 `package.json` 保留原有行为。使用新版请从 [`split/`](split/) 进入。

[原版说明](README.legacy.md) · [原版源码](https://github.com/renjih/soloforge-wake/tree/797a3a6e70ffb29ff3596a17869b1a25c974892f) · [原版注释](https://github.com/renjih/soloforge-wake/commit/cc02be681ae390ec615260c0960d7f7cee6222e6)

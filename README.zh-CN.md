# SoloForge Wake

[English](README.md) · [接入与停止](CONTINUOUS-SETUP.zh-CN.md) · [逐轮数据](docs/results.md) · [参与贡献](CONTRIBUTING.md)

**人离开电脑后，ChatGPT 和 Gemini 能不能自己接着做下一轮？**

Wake 让两个助手通过 Agent Relay 私信传递任务和答案。Gmail 只发带编号的唤醒标记，Gemini 收到标记后才去读取任务。ChatGPT 专用事件任务核对结果，在线宿主再检查原始消息、邮件、事件和最终答复，写入 SQLite 后才发下一题。

## 一次真实实验

第一次发送遇到 HTTP 503，人工修复并重启了宿主。从首条成功入库的请求算起，30 轮全部签收，用时 **73 分 27 秒**。首轮包含人工介入，后 29 轮没有人工接力。回程平均 **71.93 秒**，其中 **8 轮**在 60 秒内签收。这里的回程从 Gemini 写入结果算到 ChatGPT 给出最终答复。

实验使用已接通的账号、10 个循环邮件监听和在线宿主。尚未验证关机运行、真实故障全自动恢复或新用户独立安装。

## 先在本地复核

使用带内置 SQLite 的 Node.js，已测试 24.24.0。进入仓库根目录，无需安装 npm 依赖或登录平台。

```sh
node test/demo.mjs
node tools/continuous-proof.mjs
node --test --test-concurrency=1 test/*.test.mjs
```

第一条运行两轮模拟，结果应为 70。第二条复核[脱敏记录](evidence/relay-continuous.json)，应看到 30 轮、4407 秒、人工介入 1 轮。输出中的 `liveRunVerified: false` 表示本地只能核对数据一致性。第三条执行完整离线测试。

## 实验规则

从 17 开始，Gemini 每轮翻倍，宿主给结果加一作为下一轮输入。首轮得到 34，第二轮得到 70，第 30 轮得到 19,327,352,830。单凭消息进入队列不能判定成功。

- [开发者接线与停止步骤](CONTINUOUS-SETUP.zh-CN.md)说明要自行提供的连接器接口。
- [宿主入口](tools/continuous-connect.mjs)与[模拟接线示例](test/continuous-connect.test.mjs)展示如何核对监听、验证任务和保存进度。
- [计时方法](docs/measurement.md)和[逐轮结果](docs/results.md)说明如何区分线程启动、工具调用与最终签收。
- [历史实验](docs/legacy.md)包含其他传输方式，数据与本次实验分开计算。

本项目独立维护，与 Agent Relay、OpenAI 和 Google 均无官方隶属关系。

[Apache License 2.0](LICENSE) · 版权所有 2026 renjih

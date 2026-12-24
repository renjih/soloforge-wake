# Earlier experiments

Use the [Wake30 host guide](setup.md) for the 30-round protocol. The older tools are retained for comparison and offline regression tests.

- [Setup worksheet](../START-RELAY.html) generates instructions for earlier routes. It cannot activate the Wake30 experiment. Use placeholders when exploring the worksheet and keep any private configuration out of shared screens and version control.
- [Historical report](../RELAY-EVIDENCE.html) shows separate tests with different measurement endpoints. The displayed clocks have been shifted. Run `node tools/replicate.mjs` to replay the earlier fixtures and test suite.
- The Worker, Apps Script and Offhand examples in this repository are separate experiments. No deployment of those components is required for the 30-round replay.

历史安装页和报告仅用于对照。30 轮实验使用独立的在线宿主，详见[中文接入说明](../CONTINUOUS-SETUP.zh-CN.md)。请勿向历史页面填入密钥或在公开环境中展示私人配置。

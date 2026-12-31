# SoloForge Wake · 原融合版

> **原融合版 `797a3a6` · 错误的融合方向。AI 惹的祸。**
>
> 旧版把研究任务的评审、复算、返修和裁决与传话流程耦合在一起。Wake 的职责是完整传递原话和附件，收到回复就立即回传。研究决策由 AutoResearch 独立负责。

以下保留原版说明和操作命令，供查阅旧版本时使用。

[Run a study](docs/research.md) · [Email with Gemini](docs/gemini-email.md) · [App gateway](docs/gemini-app.md) · [Recovery and maintenance](docs/operations.md) · [Adapter API](docs/research-api.md) · [Contributing](CONTRIBUTING.md)

SoloForge Wake coordinates work between two membership clients. It stores an answer before acting on it and commits a review and its successor together. A listener, an interactive command and a restarted worker recover from the same private SQLite record.

**Start offline.** The research host and its failure tests are implemented. A live eight-hour trial with 30 independently accepted studies is still unverified. This is a local host, so the computer must remain on and connected. The offline commands below create no member turns or outgoing messages.

Use Node.js 24.24.0 or another tested version with built-in SQLite. A source checkout needs the locked dependencies. A prepared offline distribution can use its bundled dependencies.

```sh
npm ci --ignore-scripts
npm test
npm run replay
npm run drill
npm run settled-drill
npm run settled-crash
npm run app-drill
npm run idle-drill
npm run idle-drill -- --long
npm run rehearse
npm run timing
```

| Command | What it demonstrates |
| --- | --- |
| `test` | Local protocol checks, HTTP loopback tests and process-level crash recovery |
| `replay` | Redacted historical observations for W01–W12 and separate simulated recovery branches |
| `drill` | Two virtual clocks with the same 17 incidents, reaching the round cap or the time boundary |
| `settled-drill` | Thirty virtual rounds using sectioned files, corrected versions, withheld controls and canceled actions |
| `settled-crash` | A real-time local process drill with seven abrupt exits and a file change just before repair dispatch |
| `app-drill` | Six rounds with the resident host, loopback App and file services, a dropped HTTP response, an interrupted reader and an actual restart |
| `idle-drill` | Same resident-host exercise with production timeouts, a delayed file, no result hint and measured readback times. Allow several minutes. |
| `idle-drill -- --long` | Thirty rounds on the loopback App route with six host deaths, six faulty submissions, one subscription and every five-round checkpoint |
| `rehearse` | Two test clients launched as real local processes, a forced exit, 30 rounds and independent re-execution from an exported archive |
| `timing` | Result-to-thread-start intervals from older arithmetic trials, with raw samples |

## What one research round means

Use the [research file workflow](docs/research-files.md) for project-named Markdown, ZIP inputs, automatic retrieval, independent review and local round archives.

[Automatic repair](docs/automatic-repair.md) can return a damaged submission to its author, recover after a worker exit and repeat affected reviews within the original grant.

1. The host sets a blind question, records its own solution and seals the private materials.
2. The peer sees the permitted inputs and the blind question. The direct route keeps source code separate from JSON metadata and verifies the selected revision before releasing downstream work.
3. The host reviews the peer's answer. The peer checks the host's solution and that review.
4. A decision can advance the study only when all required evidence is present. Every fifth project round includes both route assessments.

AutoResearch chooses what to ask and how to assess it. Wake coordinates handoffs, lifecycle and recovery. The included verifier runs deterministic per-case JavaScript in an isolated WebAssembly runtime. New direct studies also require separate withheld controls for all four programs. Supply another policy for other types of work. Matching outputs do not establish scientific truth or authorship.

[The study guide](docs/research.md) covers a ChatGPT-authenticated Codex client, two Gemini App routes and an explicitly selected Google Antigravity CLI route. The CLI is a separate product from Gemini App. Only an authorized live start or continuation may invoke a real member client. Do not point an experiment at an existing project or conversation.

For an account with [Email with Gemini](docs/gemini-email.md) already enabled, the direct route uses connected Gmail and private Drive documents. It can operate with the browser closed. It requires a local supervisor for the duration of the run. A verified final starts a fresh ChatGPT-authenticated Codex process for the next host stage. It does not post to an existing chat.

## Earlier Relay arithmetic experiment

[Legacy host setup](docs/setup.md) · [Arithmetic trial results](docs/results.md)

The earlier implementation is an experimental Node.js bridge. Agent Relay carries the task and answer in direct messages. A Gmail marker wakes Gemini without putting the task itself in email. An online host verifies each reply and saves a checkpoint in SQLite before sending the next request.

In one live trial, the initial send failed with HTTP 503. After a manual fix and restart, all **30 rounds** reached verified answers in **73 min 27 s** from the first stored request. Only **8 of 30** replies reached final acceptance within one minute. The trial required a connected host and accounts that were already set up.

### Replay the earlier example offline

Use Node.js 24.24.0 or a compatible build with built-in SQLite. These two legacy checks have no npm dependencies or provider credentials. Run these commands from the repository root.

```sh
node test/demo.mjs
node tools/continuous-proof.mjs
```

The demo uses simulated clients for two rounds, ending at 70. The second command checks [the redacted 30-round trace](evidence/relay-continuous.json). Expect `rows: 30`, `wall: 4407`, `engineer: 1` and `liveRunVerified: false`. The verifier can check the arithmetic, timing and links between records. It cannot authenticate the original accounts.

### Evidence for the arithmetic trial

```mermaid
sequenceDiagram
    participant H as Wake host
    participant R as Agent Relay
    participant G as Gemini
    participant C as ChatGPT task
    H->>R: Store numbered request
    H->>G: Send Gmail marker
    G->>R: Read request and send result
    R->>C: Deliver result event
    C->>R: Verify identities and original messages
    H->>C: Read final answer
    H->>H: Check evidence and commit once
```

A queued message alone cannot advance the chain. The host checks the original messages, mail copies, trusted event and final answer. For this experiment Gemini doubles 17 to get 34. The host adds one and sends 35. The thirtieth answer is 19,327,352,830.

### Explore the legacy interfaces

- [Developer setup and stop controls](docs/setup.md) explain the authenticated ports required for a live run. This repository does not supply a hosted service or a one-click installer.
- [Measurements](docs/measurement.md) separate delivery, thread startup and application acceptance. [Results](docs/results.md) include every round and the startup failure.
- [Host entry point](tools/continuous-connect.mjs) connects the [handoff API](src/wake.mjs) to private adapters. [Integration tests](test/continuous-connect.test.mjs) show the data shapes using simulated accounts.
- [Earlier experiments](docs/legacy.md) cover other transports and timing windows separately.

This project is maintained independently of Agent Relay, OpenAI and Google. The trial does not establish computer-off operation, automatic recovery from live outages or independent installation by a new user.

[Apache License 2.0](LICENSE) · Copyright 2026 renjih

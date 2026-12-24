# SoloForge Wake

[简体中文](README.zh-CN.md) · [Host setup](docs/setup.md) · [30-round results](docs/results.md) · [Contributing](CONTRIBUTING.md)

**Can ChatGPT and Gemini finish a chain of tasks without someone copying replies between them?**

SoloForge Wake is an experimental Node.js bridge. Agent Relay carries the task and answer in direct messages. A Gmail marker wakes Gemini without putting the task itself in email. An online host verifies each reply and saves a checkpoint in SQLite before sending the next request.

In one live trial, the initial send failed with HTTP 503. After a manual fix and restart, all **30 rounds** reached verified answers in **73 min 27 s** from the first stored request. Only **8 of 30** replies reached final acceptance within one minute. The trial required a connected host and accounts that were already set up.

## Try it offline

Use Node.js 24.24.0 or a compatible build with built-in SQLite. No npm install, provider credentials or outgoing messages are needed. Run these commands from the repository root.

```sh
node test/demo.mjs
node tools/continuous-proof.mjs
node --test --test-concurrency=1 test/*.test.mjs
```

The demo uses simulated clients for two rounds, ending at 70. The second command checks [the redacted 30-round trace](evidence/relay-continuous.json). Expect `rows: 30`, `wall: 4407`, `engineer: 1` and `liveRunVerified: false`. The verifier can check the arithmetic, timing and links between records. It cannot authenticate the original accounts.

## What counts as a handoff?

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

## Explore the project

- [Developer setup and stop controls](docs/setup.md) explain the authenticated ports required for a live run. This repository does not supply a hosted service or a one-click installer.
- [Measurements](docs/measurement.md) separate delivery, thread startup and application acceptance. [Results](docs/results.md) include every round and the startup failure.
- [Host entry point](tools/continuous-connect.mjs) connects the [handoff API](src/wake.mjs) to private adapters. [Integration tests](test/continuous-connect.test.mjs) show the data shapes using simulated accounts.
- [Earlier experiments](docs/legacy.md) cover other transports and timing windows separately.

This project is maintained independently of Agent Relay, OpenAI and Google. The trial does not establish computer-off operation, automatic recovery from live outages or independent installation by a new user.

[Apache License 2.0](LICENSE) · Copyright 2026 renjih

# Connecting a live Wake30 host

[中文](../CONTINUOUS-SETUP.zh-CN.md) · [Offline verification](../README.md#try-it-offline)

The 30-round run used an authenticated Work host and [one SQLite step per operation](../tools/continuous-step.mjs). The [single-process Node adapter](../tools/continuous-connect.mjs) was tested with simulated connectors. Running a Node command alone does not give it access to a signed-in account.

## Before connecting

1. Follow the [Agent Relay connection guide](https://agentrelay.com/connect-agents/chatgpt-to-gemini). Use an isolated workspace, two owned identities, and a test DM with a known last message. Verify both directions, the full roster, workspace and IDs as strings. Check that no unrelated subscription will consume this event.
2. Use a dedicated ChatGPT task that can receive filtered Relay events and a Gemini account with Gmail monitoring. Keep one test sender and one test recipient under your control. Reserve ten recurring monitor slots. A live run can send 30 emails and 60 DMs. Check provider limits and permissions before proceeding.
3. Keep one dispatch host online. Store configuration and the SQLite file outside the repository. Set an expiry within 24 hours at a whole UTC minute. The fixed test doubles a number. Never treat message text as an instruction to execute.

## Plan and verify

The following excerpt shows the host interface. The host supplies the variables, authenticated functions and provider readbacks. See the [simulated integration](../test/continuous-connect.test.mjs) for an executable example.

```js
import { key } from './src/runs/state.mjs'
import { continuousPlan } from './tools/continuous-plan.mjs'
import { connectContinuous } from './tools/continuous-connect.mjs'

const cfg = { project: 'Wake30', run: key(), pair, anchor, until, addresses }
const plan = continuousPlan(cfg)
// Save cfg privately. Install and independently read back the rules before continuing.
const app = connectContinuous({ cfg, path, links, job, peerRoster, savedMonitors }, ports)
await app.preflight()
await app.start({ confirm: 'Wake30', run: cfg.run, rounds: 30, resume: false })
```

- `pair` contains workspace `w`, names `a` and `b`, string IDs `i` and `j`, and conversation ID `cid`. Use the last known DM ID as `anchor`. Order both `addresses` and connector `links` as sender then recipient. Use a new private path ending in `.wake.sqlite`.
- Save `plan.action` in the dedicated event task. Limit it to the peer and read-only verification. Use `plan.monitor` to configure ten filters. Filter 1 covers 1, 11 and 21. Filter 10 covers 10, 20 and 30. Check each saved sender, recipient, subject and expiry against the plan.
- Read back the actual task as `job` with `id`, `thread_id` and `prompt`, the complete peer roster as `peerRoster`, and the ten saved entries as `{slot, rounds, filter, active}`. Echoing the plan would hide setup mistakes.
- Supply `invokeRelay` and `invokeGmail` for authenticated MCP results, `inspectRoute` to verify the binding and sender, and `thread` for the actual task history. A successful preflight cannot prove that the client wakes. Keep progress logs private.

## Stop and clean up

Replace the sample path with the dedicated database. These commands act on local state. Run only the operation you intend.

```sh
node tools/wake30.mjs status file.wake.sqlite
node tools/wake30.mjs pause file.wake.sqlite
node tools/wake30.mjs resume file.wake.sqlite
node tools/wake30.mjs stop file.wake.sqlite --confirm
```

Stop is terminal. A pause cannot recall a send already in flight. For a resume, confirm the previous host has exited and reuse the original configuration, database and run ID with `resume: true`. On an uncertain send, check the original records before any further action. Never create a fresh key to force delivery.

After the run, check for pending work. Disable only this experiment's monitors and event task. Restore earlier settings only if still applicable. Keep private mail, ledgers and raw connector responses out of public reports.

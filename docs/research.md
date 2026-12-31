# Running a research study

For a project with a full report, source, data and a named evidence ZIP, see [research files](research-files.md). The same run limit, receipts and stop commands apply.

Wake runs locally. Keep the host powered, awake and connected for the entire authorized window. All real client calls are opt-in. The project has offline evidence for recovery and traceability. Platform wake latency, unattended completion and charges for a future live run remain unmeasured.

## Choose the two actors

| Binding | How it works | What must already exist |
| --- | --- | --- |
| `codex` | A fresh, ephemeral execution signed in through ChatGPT | The Codex executable, ChatGPT sign-in and an available included usage window |
| `gemini-email` | One direct message to the official Gemini task address per action. Private Docs carry the payloads. | Gmail and Drive connected to Codex for the same personal account with Email with Gemini on. See [direct delivery](gemini-email.md). |
| `gemini-app` | A marker reaches an existing Gmail monitor. A private connected app retrieves one package. The host reads the original from Drive. | Two authorized mailboxes, a private results folder, a configured monitor, an authenticated connected app and private OAuth grants. See the [App guide](gemini-app.md). |
| `agy` | A fresh Google Antigravity CLI session with an explicitly pinned Gemini model | The installed client, eligible membership, a visible quota group and the selected model |

The host is `codex`. Use `gemini-email` as the sole peer for direct tasks. The gateway-based Gemini App and Google CLI routes can be used individually or together in the specified order. Adding another route authorizes that route to receive the same private research inputs. Never add a fallback without that permission. Gemini App and the Google CLI have separate capabilities, policies and quotas. This command does not operate the ChatGPT web UI or require a ChatGPT Automation.

Read [Codex authentication](https://developers.openai.com/codex/auth/), [non-interactive mode](https://developers.openai.com/codex/noninteractive/), [usage limits](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) and [account rate limits](https://developers.openai.com/codex/app-server/). The host checks ChatGPT login and the Codex quota window, forces ChatGPT login for the command and rejects API-key or external billing overrides. Quota status is a snapshot. Other sessions may consume capacity and account credit rules still apply. Use a membership with included capacity and no automatic paid overages. Do not start if its billing terms are unclear.

For Google, see [CLI headless operation](https://antigravity.google/docs/cli/headless/), [credits](https://antigravity.google/docs/cli/credits/) and [permission rules](https://antigravity.google/docs/permissions/). The session disables extra Google AI credit use and denies tool access for the study content. The older Gemini CLI has [changed consumer access](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals). Wake has no model API key or pay-as-you-go fallback. The software cannot guarantee a future invoice.

## Prepare a private project

Use a separate local directory outside version control, shared folders and public sync roots. Restrict it to the operator. Never commit a real configuration, grant file, export or raw output. Node.js 24.24.0 and 26.13.0 are the validation targets. Run tools from the repository root. With a source checkout, install the lockfile once with `npm ci --ignore-scripts`. A prepared offline bundle already includes the pinned libraries.

1. Copy [the CLI template](../examples/study.example.json), [the App gateway template](../examples/study-app.example.json) or [the direct email template](../examples/study-email.example.json) to `study.private.json` in the private directory. Direct email requires a single peer route.
2. Generate a fresh run identifier using `node tools/study.mjs key`. Replace the all-zero template value. Use a unique project name. Keep letters, numbers, underscores, dots and hyphens in identifiers.
3. Replace every example objective, baseline and acceptance criterion. Set `cap` from 1 through 30, `durationMinutes` from 1 through 1440 and `wrapMinutes` below the duration. Keep the funding setting. Choose actual models available to the account.
4. Add any input files using paths relative to the configuration. Use regular, dedicated files within that directory. The host rejects paths into a run store, configuration, grant or external directory. At start it captures the original bytes. Both actors may receive every input. Do not include the private host solution here.
5. Validate locally and check the installed clients. Read [client binding and legacy audit](client-binding.md) before changing a client or moving a study. PowerShell users can invoke `npm.cmd` if their policy blocks shell shims.

```json
{
  "inputs": [
    {"name":"protocol.md","path":"inputs/protocol.md"},
    {"name":"data/samples.csv","path":"inputs/samples.csv"}
  ]
}
```

```sh
node tools/study.mjs validate /private/project/study.private.json
node tools/study.mjs doctor /private/project/study.private.json
```

`validate` uses local configuration and files only. The zero run ID allows template validation but cannot start a study. `doctor` checks local clients, may read the official account status and model listings, and never starts a model turn. For the App it reports the presence of grant files and a private gateway secret. It does not test a live monitor, permission, receipt or document creation. Startup challenges establish evidence inside the authorized run.

## Start only with live authorization

**A start, resume, revision or rerun can invoke real clients, consume membership allowances and send a task on an App or direct email route.** Use a dedicated project and identities approved for this test. Never reference a stopped or unrelated experiment. Start with a separately authorized capability trial before approving a long run.

Direct Gemini studies default to [automatic repair](automatic-repair.md). Include the possible extra member turns and messages in your authorization. Set `autoRepair` to `false` in a new configuration for the earlier single-amendment behavior. Keep existing private configurations unchanged.

```sh
node tools/study.mjs start /private/project/study.private.json --authorize REPLACE_WITH_THE_EXACT_RUN
```

Run this once from a terminal that stays open. A foreground supervisor restarts an interrupted worker. The worker reads the persisted action, opens the selected client and checks the capability challenges before research. The command runs until completion, expiry, pause, stop or a substantive hold. The host does not register a background service, edit an account or create automations. A second resident worker cannot own the same run's listeners.

Use a second terminal for controls if needed. These examples use a Unix-style absolute path. On Windows supply a quoted private Windows path instead.

```sh
node tools/study.mjs status /private/project/study.private.json
node tools/study.mjs pause /private/project/study.private.json
node tools/study.mjs resume /private/project/study.private.json
node tools/study.mjs stop /private/project/study.private.json
```

Pause blocks new work. Already released requests may still produce results. Resume reuses the same clock and original grant. Stop is final. A terminal grant cannot be reopened by changing the clock or editing the configuration. Closing the entire supervisor or losing the machine requires a new local process to resume within the original window. The supervisor can restore its worker while the supervisor itself is alive.

## Evidence contract

Every logical round contains five actions. The host plan is recorded before blind release. The peer sees public inputs, the question and files under `question/`. Host analysis stays private until both originals exist. Both reviews carry a method comparison, a counterexample search, reproduction evidence and a disposition. Every fifth round requires both participants' route decisions and an explicit host response. The decision can accept or dispute. It cannot shorten the configured cap.

The built-in research adapter is for computationally checkable studies with a common per-case experiment. Provide these files in the generated response.

| Stage | Files generated by the actor |
| --- | --- |
| Plan | `question/task.md`, `question/cases.json` and the host solution files below |
| Plan and answer | `solution/report.md`, `solution/source/main.js` and `solution/data/expected.json` |
| Forward and reverse review | `review/report.md`, `review/source/main.js` and `review/data/expected.json` |
| Decision | A decision report under `decision/report`, such as `decision/report.md` |

For a new direct email study supply private `validation` controls for each round or have the planner seal `solution/data/holdout.json`. Keep these controls out of public inputs. Read [private controls and project continuity](research-files.md#private-controls-and-project-continuity) before continuing an existing project under a new grant.

Return complete UTF-8 files. Additional binary files use canonical base64. The controller creates manifests from the bytes and supplies the exact schema and evidence fields with each request. It does not truncate files, shorten questions or synthesize missing model answers. The client and platform still impose their own context, output, document and attachment limits. Large inputs are embedded in the private request. Measure these limits before relying on a long workload.

The program is a pure JavaScript function expression from a JSON array of cases to a JSON array of independent results. The verifier runs it in QuickJS WebAssembly without host file, network or process bindings. Each invocation has a 32 MiB memory limit, a 512 KiB stack and a three-second interrupt deadline. The host compares predicted and measured values, repeats inputs, permutes their order and checks a subset. Include discriminating controls. For an invariant, include intermediate measurements that vary. Four programs must reproduce comparable results. New direct studies require four distinct source digests and repeat the tests on disjoint withheld inputs with a common reference. The host writes the verification logs. Never submit an invented log or a verification field.

Use the exact required paths. The host compares both solution reports and both review reports after normalizing whitespace and Unicode while preserving the actual bytes. It rejects a repeated question, a numbers-only variation, or a reused blind task template with the same hypothesis, controls and method. This is a narrow check. A paraphrase can escape it. Authors and reviewers must still identify parameter sweeps, disguised repetition and unsupported claims. A subject that genuinely requires a sweep should include all values in one experiment.

Matching tested outputs are necessary for this policy. They cannot prove originality, physical validity, complete domain coverage or the quality of a claim. Both agents still need to review the work. The system does not run arbitrary downloaded programs, notebook cells, shell scripts or archive contents. A project requiring different evidence should implement a separate AutoResearch policy and verifier and validate it offline. See the [adapter contract](research-api.md).

## Audit and handoff

Use fresh private export names. The archive can include raw provider output, sensitive work and superseded drafts. Do not send it without separate authorization.

```sh
node tools/study.mjs audit /private/project/study.private.json
node tools/study.mjs export /private/project/study.private.json /private/archive/study
node tools/verify-export.mjs /private/archive/study
node tools/study.mjs bundle /private/project/study.private.json 1 /private/archive/round-01.zip
node tools/study.mjs verify-bundle /private/project/study.private.json 1 /private/archive/round-01.zip
```

`audit` checks stored files and links. `export` creates an index, the event record, the run summary and content-addressed objects. `verify-export` reads that export offline and repeats each accepted experiment. The ZIP groups one accepted round's inputs, full reports, evidence, source, data, original outputs, corrections and superseded attempts under readable paths. Rebuild and compare it with the same software version and original database. Hashes can detect changed bytes. They cannot authenticate a completely replaced database or exporter.

For additional failure behavior, operating procedures and measurement rules, see [operations](operations.md).

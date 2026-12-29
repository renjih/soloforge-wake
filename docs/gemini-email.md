# Direct Gemini tasks with a local ChatGPT host

New grants use the [research file workflow](research-files.md). The peer writes report, code and data in separate text sections. The local reader builds the structured receipt, checks withheld cases and releases the next stage only after verifying the current version. Earlier grants retain their recorded wire format.

Use this route when the operator already has a personal Google account eligible for [Email with Gemini](https://support.google.com/gemini/answer/18745518?hl=en&co=GENIE.Platform%3DDesktop), a matching Gmail and Drive connection in Codex, and an included ChatGPT membership. Google creates a new task for each direct request to its official address. A Gmail monitor, public MCP endpoint, new service account and separate OAuth token files are unnecessary on this route. No browser is needed in the steady state. An owner may have to sign in, set up the channel or authorize a connector before starting.

## Bind an isolated study

1. Copy [the sample](../examples/study-email.example.json) to a new private local directory as `study.private.json`. Use fresh project and run identifiers. Follow [the study guide](research.md) for the objective, independent inputs, evidence, quota and stop conditions.
2. Set `account` to the lowercase Gmail address used by Gemini. Set `mailLink` to the Gmail connector link ID for this email, as listed by the connected Gmail tool. This is an account selector. Never paste a password, token or API key into the config. Use the same owner for Drive. Keep account identifiers and private paths out of source control.
3. Check the Gemini channel is enabled. Set `channelEnabled` only when this is true. This value records the operator's selection. The first round-trip challenge is the runtime proof.
4. Optionally set `syncedFolder` to the absolute local path of the matching account's My Drive root on Drive for desktop. The directory watcher filters for the assigned document or archive name. Only a match wakes the reader. The pointer file never supplies an answer. Without a watcher, a recovery deadline reads the same named file through the authorized connector.
5. Select only `codex` followed by `gemini-email`. The outbox cannot rotate to an unrelated recipient. Check that all inputs are appropriate for both member clients and private storage in the chosen account.

The official [Codex app server](https://developers.openai.com/codex/app-server/) provides a private stdio connection to the connected Gmail and Drive tools. The bridge opens an ephemeral read-only thread for the tools, without starting a model turn on that thread. Its tool list and request shapes must be available in the installed client. Login prompts and approval requests are never answered by the host.

## Run and resume

Windows PowerShell users can run the wrapper below to prefer the Codex CLI shipped with the registered desktop package. The wrapper restores the process search path. A stale standalone CLI can report a valid ChatGPT login but select a retired default model. Elsewhere use `node tools/study.mjs` with the same arguments.

```powershell
$cfg = 'C:\PrivateStudy\study.private.json'
.\tools\study-windows.ps1 key
.\tools\study-windows.ps1 validate $cfg
.\tools\study-windows.ps1 doctor $cfg
.\tools\study-windows.ps1 check-storage $cfg
```

The first command prints a candidate run ID. Put the new ID into the private config before starting. The other commands do not create tasks. Storage verification checks the identities of the two Google connections. Neither quota inspection nor a tool inventory proves that a task will run.

After the operator authorizes this specific run, use the matching run ID. Keep the machine online, awake and powered while the command runs. The launcher uses the attached terminal for the supervisor. Closing that terminal can stop the supervisor.

```powershell
$run = (Get-Content -LiteralPath $cfg -Raw -Encoding UTF8 | ConvertFrom-Json).run
.\tools\study-windows.ps1 start $cfg --authorize $run
```

Use the same file with `status`, `pause`, `resume`, `stop`, `audit`, `export` or `bundle`. Resume after a full host shutdown with `resume` on the same private config. A second active host cannot take the lock. No service or scheduled job is installed. An interrupted worker restarts under the running supervisor. Turning the entire computer off stops that supervisor.

## What happens

- The host stores one private input Doc per action under a fresh reference. It checks the owner, permissions, current revision and full readback. The marker goes only to `gemini@google.com` through the bound personal account. The message contains a private document URL, the reference, instructions and a deadline. Email does not contain the challenge or research data.
- After an interruption with a prepared input, the worker checks that exact file's privacy and bytes again before release. A missing, edited or shared input cannot authorize a new send. Restoring the original private file allows the same task to continue.
- Google can acknowledge creation by email. Sending another email to ask for status creates another task. Never do that. The outbox records the dispatch boundary before calling the sender. On a lost response the reader checks the exact sent copy or the matching final, without resending. A crash in the narrow interval between reservation and the external call can leave an unresolved send. An absent search result does not authorize a duplicate.
- Use one new private Doc with the assigned project filename and the exact first and last lines in its input. An event, an empty export, an incomplete section, a wrong offer, a changing revision, a shared file or a mismatched challenge cannot prove success. Privacy and revision are checked around the download. The host retains the actual bytes and version locally.
- A confirmed peer result drives the next pending host action. A separate ChatGPT-authenticated Codex CLI process receives that action, isolated from the Workspace transport. The controller validates the answer and reproduction certificates before advancing. This process is not an injection into an existing ChatGPT conversation.
- For a one-round grant, the normal path creates three Gemini tasks (capability, blind answer and reverse review). The Codex client handles the host challenge, plan, forward review and decision. A validation repair is a distinct amendment of the same job. `cap` limits accepted studies. Set a time limit as well.
- [Automatic repair](automatic-repair.md) is on by default for newly created direct studies. A permanently malformed, clearly bound final can request a replacement. An incomplete draft or an unverifiable file remains ineligible. Both valid and defective candidates are observed before capture. A fresh read precedes the next release.
- The synced-folder event is optional. Some virtual disks announce creation while the document is still empty, then change its modification time silently. During a pending email handoff the host also checks local file metadata for that one pointer every 15 seconds. An observed timestamp change can wake the reader. The journal uses separate `directory-` and `mtime-` event IDs for directory notifications and local metadata sampling. This interval does not trigger periodic cloud requests. The first cloud recovery check is due 45 seconds after an offer. A single unresolved offer is checked again at approximately 60-second intervals. Provider work time and connector limits can add delay. A lost event cannot authorize another send.
- A Drive event or task creation acknowledgment does not give an authenticated model start time. Measure the interval from stored original to host release separately. The provider can delay creating and filling the document. The deadline fences new work and records. A late cloud artifact cannot restart a completed or expired grant.

## Scope and limits

Use only included capacity. Never change a model provider, account or concurrency policy to evade a limit. Stop or pause explicitly before changing an account. Keep the original folder and private database intact. If the account requires interactive approval or the provider has no accessible final, preserve the existing reference and investigate the original task. Neither a second send nor a locally authored peer answer is a valid recovery. Do not publish an archive containing a private study.

# Recovery and maintenance

The [direct email route](gemini-email.md) uses Drive for desktop changes as hints. The response is proof of pickup after validation. On this route, `counts.markerToPickup` includes computation and delivery of the final. Do not report it as wake latency.

## Authority and lifecycle

A run is bound to a project, run key, research policy, exact configuration hash and absolute grant times. Use the same private configuration for start, status, resume and event handling. The authoritative record is `.wake/<run>/study.wake.sqlite` beside the configuration. The run row, pending action, immutable evidence references and acceptance transition share a transaction. The object table holds file bytes keyed by run and digest. A completed job is sealed in that store. The resident host also uses an empty `host.lock` for OS-level exclusion. This file contains no progress and needs no heartbeat.

`turns/<offer>/` contains private transport evidence, including the stream, schema, release marker, diagnostics and close evidence when available. Preserve it with the database. Do not place a live database on a file share, clone a live run into another controller, hand-edit the ledger or remove a marker to release a job. Use a coherent SQLite snapshot or a private copy while the host is quiescent. Keep configuration and pending transport records together. Exports have no execution authority.

| State or phase | Behavior |
| --- | --- |
| `PENDING` | Work is committed. The driver can reserve the next offer. |
| `OFFERED` | An opaque reference exists. Successful transport alone cannot advance the round. |
| `CLAIMED` | A worker has exclusive input. Look up that execution before considering a retry. |
| `EXECUTING` | A trusted start record exists. An older negative observation cannot release it. |
| `RECEIVED` | A durable original can be processed after restart without requesting another answer. |
| `HOLD` | A qualifying revision request is consumed by the resident driver. Any other hold preserves outstanding evidence for a decision. |
| `PAUSED` | No new releases. The original deadline still applies. |
| `WRAPPED` | The no-new-work cutoff prevents another research action. |
| `EXPIRED` / `STOPPED` | Final. Late evidence cannot restart the study. |
| `COMPLETE` | All rounds through the configured cap passed the chosen policy. Check the environment before interpreting a count. |

A review result and its successor are committed together. Every fifth decision also commits a bilateral route record. The host checks authorization before releasing new work. Work already released to a remote service cannot necessarily be cancelled by a local stop.

## Restoration

- A foreground supervisor reads the same run after every worker exit, including exit code zero. A surviving worker excludes a second listener. Restart delay begins at one second and doubles up to sixty seconds across exits with no new accepted round. A newly accepted round resets the delay on the next exit. Registration, delivery, retries and changing revision numbers cannot reset it. All restarts observe the original deadline.
- Stream changes, client exit, authenticated hints, local file changes and startup drive the same recovery loop. One outstanding deadline bounds a lost hint. There is no hourly controller or repeating inbox scan.
- An unclaimed notice initially has a 20-second pickup target. An alternate can receive a fresh notice after the old one is revoked. After a pass over all routes the last notice stays claimable during backoff. Repeated slow delivery lengthens the grace period. Replacing a notice and disabling its predecessor share a transaction.
- An ambiguous write is read back first. An expired authorization, old project, stale offer or mismatched original cannot advance a job. A delivered marker, active subscription, preview or confirmation card has no decision authority.
- For an initially missed pickup on the only route, the existing offer stays useful for a second 20-second window before replacement. A claim schedules one early reconciliation at the shorter of the pickup and recovery intervals. Further missed observations use a one-minute base with backoff. Events can wake the reader sooner. These are recovery settings, not provider latency guarantees.
- An authenticated running observation keeps the current claim. Confirmed non-execution for that worker permits a new offer. A terminal local failure retains its stream and creates a distinct attempt. If the issuing process and its identified isolated CLI both die, the reader checks the exclusive stream again for a usable final before considering a new attempt. This proves local interruption only. It cannot determine whether the provider spent tokens before the interruption.
- A mismatched original and structured response are quarantined together. The driver asks for the same original again immediately once and preserves the current claim. A matching pair can continue without another research attempt. A connection error by itself cannot revoke an already released package.
- The App path re-reads the exact private file. When the App has claimed the work and there is no final or proof of non-execution, the host cannot safely assume a second copy is needed. It continues checking the original during the grant. If the platform blocks saving and provides no alternative access, this is an unresolved external dependency.
- For the direct Gemini route, [automatic repair](automatic-repair.md) preserves the failed version and asks the author for an amended package. Each new study has a bounded allowance. A separately authenticated metadata correction changes neither research content nor the round. Use `restore` for missing transport bytes. See the [API contract](research-api.md).
- The host can return a demonstrable defect during review or adjudication. A single outlying calculation can also trigger a private recheck when all reviewers approved. The author sees no majority result. The problem, public controls and historical prediction stay locked when correcting a plan. A revised answer invalidates both reviews and the decision. A split vote, objection or expired window cannot authorize acceptance.

## Explicit research decisions

A genuine unresolved scientific dispute may require a new authorized direction. It has no automatic pass. Check `status` for the current hold and amendable job IDs. Within the original window, a human operator may authorize one specific revision or rerun. This is an intervention and must be counted as such. A revision keeps the original attempt and increments its version. A rerun increments the attempt. Do not put the other actor's confidential answer in the reason.

```sh
node tools/study.mjs revise /private/project/study.private.json --job EXACT_ID --kind revision --reason "Recheck the calculation using the original controls"
```

The command resumes the worker. Use `rerun` only if a distinct execution is intended. Closed grants and earlier accepted rounds cannot be reopened.

## Evidence and measurement

Use `status` for local progress and `export` for the underlying evidence. Keep separate counts for the following.

| Field | Meaning |
| --- | --- |
| `communications` | Verified deliveries plus stored terminal result envelopes. Read attempts, reservations and corrections are separate. |
| `pickups` | Cumulative claims, including later-proven non-executions. |
| `executions` | Unique jobs with a trusted start or original final. A pickup alone is insufficient. |
| `timedStarts` | Jobs with a separate trusted execution timestamp. A final alone does not reveal this time. |
| `rawAnswerSubmissions` | All bound final answer envelopes, including held and superseded drafts and their corrections. Repeated copies and unrelated archives are excluded. |
| `originalAnswers` | Current eligible peer answer plus accepted rounds. Superseded answers remain in the audit. |
| `independent` | Host solutions with the required evidence plus accepted rounds. |
| `crossReviews` | Complete bilateral review pairs, independent of the final acceptance count. |
| `accepted` | Complete decisions under the bound research policy. |
| `routeChecks` | Accepted checkpoints with both route positions. |

Signal counters describe observations, even if no provider-side fact is available. An observed zero can mean there is no telemetry. Read `memberEvidence` separately. All its counters are zero for offline runs. Keep track of external provider execution records when verifying live launches, identities, credit usage and any recovery attempts. Use `latencyByActor.host` and `latencyByActor.peer` to separate the receiving parties.

`counts.latency` records only a trustworthy trigger and a separate execution start, grouped by initial and recovery offers. Missing starts remain unknown. A closed or superseded offer without response is counted separately. `clientObservation` measures local client-event observation from process dispatch and may be absent. A CLI initialization event cannot establish remote model startup. The bundled live ports do not fabricate a provider timestamp. `npm run timing` reports the legacy result-to-host-start series separately. Never add generation, research, approval wait or final acceptance time to a pure wake sample. Medians use the middle pair for even samples. P95 uses nearest rank.

`counts.markerToPickup` measures the local intent immediately before a Gmail POST through the server's exclusive pickup of that offer. It includes transport and monitor delays. A lost POST response can still have a pickup. An unanswered marker means a closed offer with no pickup. Its dispatch boundary does not prove transmission. Normal and recovery samples use separate distributions. The audit keeps the local timestamps and offer IDs on `marker-dispatch` and `PICKUP`. Leave provider wake timing unknown when provider records are unavailable.

## Repeatable offline evidence

Use new private output directories to inspect the generated files. The process exercise saves the exported archive under `export/` and a fifth-round verification package alongside it. Each App exercise saves an export directly in its destination. All use local doubles. The benchmark measures the host and database only. Compare runs on the same machine and avoid concurrent load.

```sh
node tools/rehearse.mjs --save /private/new-process-exercise
node tools/verify-export.mjs /private/new-process-exercise/export
node test/app-study.mjs --defaults --save /private/new-app-exercise
node tools/verify-export.mjs /private/new-app-exercise
node test/app-study.mjs --defaults --long --save /private/new-long-exercise
node tools/verify-export.mjs /private/new-long-exercise
node --expose-gc tools/host-bench.mjs
```

The long exercise kills the reader after a successful pickup in rounds 3, 8, 13, 18, 23 and 28. A separate fixture saves the corresponding original while the reader is down. Each restart must recover that exact file, review it, accept the round and finish the next one. The fixture also omits three source files and mispredicts three result arrays. It expects six corrections under the original attempts. The independent peer functions in `test/peer-workloads.mjs` use only the public task and cases. These small deterministic controls measure recovery. They cannot assess scientific quality or model latency.

## Maintenance and rollout

- The new launchers use [Node's `import.meta.main`](https://nodejs.org/api/esm.html#importmetamain) to work through symbolic links and directory junctions. They require at least Node.js 24.2.0. Use the tested LTS patch release or a separately tested later runtime. An empty response is never acceptance.
- Run `node tools/study.mjs inspect-legacy SNAPSHOT.json` on a private WW2.0 export for a read-only chronology. A legacy supported flag, historical claim, duplicate evidence or one short response does not grant a new execution or certify research. Never import a previous experiment's deadlines as authorization.
- Keep the exact client, runtime, lockfile and configuration versions with each private run. Test a new release against a separate directory. Do not replace software or change model settings mid-run. Do not deploy a new default scheduler beside an existing one.
- After a change run `npm ci --ignore-scripts` in a clean checkout, then `npm test`, `npm run replay`, `npm run drill`, `npm run app-drill` and `npm run rehearse`. The replay uses [anonymized incident offsets](../evidence/recovery/history.json). Timings are historical up to each breakpoint. Post-breakpoint actions and clocks are explicitly synthetic.
- Read [the Google route guide](gemini-app.md) before changing a Gmail monitor. A real grant or account change may require the owner. Never impersonate the owner, reuse a browser cookie, bypass an approval or use a paid API key as emergency recovery.
- For authorized release trials, start with new identities and a new run. Test capability and one representative full package first. Test the five-round checkpoint under a separate bounded grant. Only then approve a fresh 480-minute, 30-round trial with the intended workload. Prevent unrelated traffic and other controllers. Leave the supervisor running. Keep the start and end times, route choices, original records, actual interventions, unanswered offers, costs and any third-party failures. Require both a provider-side record and local evidence for every live claim.
- Stop if privacy, account, charge or scope constraints would be violated. Quarantine unresolved artifacts. A safety stop is not a recovery success. After the run, export and verify the complete archive. Report expired incomplete rounds separately from accepted research and require explicit review of any unresolved external dependency.

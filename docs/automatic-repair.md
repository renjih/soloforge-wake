# Automatic repair for private studies

A repair keeps the same question, study grant and stage. The author receives a new version with a new offer and challenge. Each rejected submission stays in the local archive. Neither a repaired format nor a matching output can approve the research.

## Starting a study

New [direct Gemini studies](gemini-email.md) use [file delivery](research-files.md) and default to `"autoRepair": true`. The same grant governs the local host. The legacy ledger reader remains available for older tasks. A new low-level integration must use `protocol: 2`, the reproducible policy and the private file adapter together.

Do not edit the private configuration of a running or archived study. Authorizations and the repair mode belong to a specific run. An existing ledger without the new flag retains its old rules. Use a fresh project and run ID for a new study. Never restart a stopped study by copying its identifier.

The original supervisor must remain available. A worker exit is recoverable from the local ledger. Power loss, loss of the entire supervisor or a signed-out client can require restoring the host. No browser monitor, extra scheduler, forwarded mail or model API key is required by the direct adapter.

## From private document to verified result

1. Before notifying the peer, the host remembers the input document ID and checks the private owner, exact contents and readback. It records the send reservation before the external call. A lost send response leads to reconciliation with the sent copy or the returned work. A missing search hit alone never authorizes a second send.
2. File events are hints. A bounded reconciliation timer covers missed hints. The reader checks the allowed name, creation time, sole owner, privacy, bytes and stable provider revision. For a file download it also verifies the provider digest. The answer must match the active offer and private challenge.
3. On the first authenticated closed version, store the exact bytes and record `FILE_OBSERVED`. A valid candidate without layout markers needs a second complete read at least 30 seconds later. A defective candidate needs 75 seconds. A different version, byte digest, file identity or diagnosis starts its own interval. An observed draft clears the earlier candidate. Duplicate local notifications cannot shorten either interval.
4. Freeze the reread bytes and verify against the stored request. The next worker must check that same private source immediately before claiming a local review or committing a new outbound send. A changed source withdraws the unreleased action. Its events remain under `SOURCE_REOPENED`. The controller returns to the same offer and challenge, with no new research call and no repair budget charged for the withdrawn branch.
5. Every replacement must satisfy the same reproduction and review requirements. The first differing public case is zero-based. Syntax lines and columns are one-based. A peer receives bounded diagnostics, without host exception text, private tests or arbitrary reviewer prose.

A Google Doc can change after any observation. A quiet interval is an admission policy, never proof that a provider has stopped writing. The host binds its decision to a specific verified snapshot. It cannot atomically lock Drive and release another process. It retains the admitted bytes after release and never silently substitutes subsequent edits. When readback is unavailable before release, the host retries within the grant. A supervisor crash cannot turn missing evidence into permission.

For legacy Markdown only, both outer markers, a nonempty report and a matching ordered header can establish a damaged submission even if the enclosed JSON lacks its closing brace. The reader never completes the JSON or accepts content from it.

Partial drafts, ambiguous identities, unknown ownership, unreadable archives, multiple competing documents and expired work cannot authorize a correction. The original offer stays fenced while active. Explicit access, scope and unresolved scientific holds are preserved. Restore legitimate access when required. A hard service confirmation cannot be bypassed.

A file carrying a reserved code block opener in the updated text format requires the same 75-second window as damaged content. This holds even if the program decodes and passes. Export checks derive the required interval from the original bytes.

## Correcting a substantive error

A marked protocol 2 request can also carry [up to two verified public findings](public-findings.md) for one author and snapshot. One combined notice spends one allowance unit for each distinct verified issue.

The forward reviewer can use `revise-plan` or `revise-answer`. The final adjudicator can also use `revise-review` or `revise-reverse`. Supply the report, a specific defect in `hold`, and a `focus` from the assigned schema. An optional `anchor` is a short, exact quotation from the target's own report or program. Only a validated local position and a fixed category are used to point the author to the defect. The blind solver receives only its own draft and public evidence. If the anchor cannot be verified, the location is omitted.

A unanimous recommendation with a single outlying reproduced output can trigger an independent recheck. It never chooses a winner. Genuine disagreement stays on hold. A host correction preserves the public task, controls and historical prediction so a valid blind result can be retained. A revised blind answer invalidates the two reviews and final decision. A revised reverse review invalidates the final decision. The full approval gates always apply.

For a verified implementation objection pointing to `source/main.js`, a change to the report alone does not reopen review. Correct the program or attach a new `rebuttal.md` beside `report.md` that explains and substantiates the existing code. Both paths still require independent review. A missing response can trigger a bounded correction to the original author. The same challenged code without a response cannot spend another correction by changing only the report. An explicit dispute remains unresolved.

An unchanged response to a substantive referral stays on hold before another reviewer runs. The check covers earlier drafts of that stage in the same round, even after a package repair. File order, regenerated logs and reformatting predicted JSON do not by themselves count as progress. A changed submission must still pass every independent check.

For a numerical measurement on an existing public case, the reviewer selects `measurement` and supplies two files. The structured claim is the only machine-readable count.

- `witness/measure.js` contains a pure function expression mapping the public cases array to an array of integer counts.
- `witness/claim.json` contains the associated zero-based index and value, for example `{"index":0,"value":42}`.

The verifier validates the claim, runs the witness on the complete controls and repeats the chosen case. A missing or inconsistent measurement returns to the reviewer before a referral. This checks the submitted computation. It cannot certify the meaning of the program or every number in free text. Use `complexity` for an analytical claim supported by a derivation. Neither the witness files nor the reviewer's target number are forwarded to a blind solver.

| Limit | Scope |
|---|---|
| 1 replacement | Each capability probe |
| 2 format corrections | Per stage in the same round |
| 2 verification corrections | Per stage in the same round |
| 2 ordinary targeted issue units | Per affected research stage in the same round |
| Further targeted revision | Only for a new focus, with a verified location in a file different from every previously referred version, within the same total allowance |
| 6 combined automatic units | Per round, including probe repairs and each verified item |

The six-unit ceiling covers all categories together. A repeated fault on the same evidence cannot spend a second allowance just because the challenge changed. A fresh scientific referral needs a changed target when its category and verified location repeat. Normal dependent reviews can require additional member calls. A limit, stop or deadline never approves incomplete work. Older grants retain their recorded limits.

On an authorized resume from an earlier repair-enabled build, a hold caused by the former per-author limit can be reconstructed once from the verified host review and changed file. This creates a `REVIEW_RESTORED` record. It cannot change the cutoff, total allowance, active question or original scope. It does not turn an ordinary objection into permission.

## Inspecting a run without sending anything

```sh
node tools/study.mjs status /private/project/study.private.json
node tools/study.mjs handoffs /private/project/study.private.json
node tools/study.mjs audit /private/project/study.private.json
node tools/verify-export.mjs /private/project/export
```

The last command expects an existing export. The status includes `recovery` for enabled studies. It separates package repairs, targeted revisions, confirmed damaged files and operator revisions. A raw answer count includes rejected versions. Check the accepted round and its five record IDs for the actual work. A pending automatic referral survives a worker interruption. It is consumed once without a manual revision command.

The handoff history records suspicion, capture, receipt and the next correction. `confirmedAfterMs` measures the observation interval and `captureToCorrectionMs` ends at the recorded send. Provider model start remains unknown unless directly observed. Keep all these records private.

## Offline fault checks

```sh
node --test --test-concurrency=1 test/sections.test.mjs test/settlement.test.mjs test/project-history.test.mjs test/auto-repair.test.mjs test/file-recovery.test.mjs test/email.test.mjs
node test/settled-study.mjs
node test/settlement-process.mjs
```

The tests use isolated stores and local transports. They cover repeated bad JSON, syntax and prediction failures, incomplete reports, broken ZIP controls, corrected drafts, delayed reads, interrupted workers, locked research inputs, dependent reviews, tampering, limits and cutoff. They never invoke member accounts.

The second command compresses 30 scripted rounds into a local rehearsal. Each round includes consecutive errors or referrals. It replays accepted evidence, checks the six route reviews and verifies every transition to a new question. Simulated throughput does not estimate live member capacity.

The last command uses real elapsed time, isolated child processes, local provider doubles and seven worker exits. Allow several minutes. The first six exits require a restart. The supervisor reconstructs the final directory after the last exit. No account or browser is accessed.

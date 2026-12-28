# Automatic repair for private studies

A repair keeps the same question, study grant and stage. The author receives a new version with a new offer and challenge. Each rejected submission stays in the local archive. Neither a repaired format nor a matching output can approve the research.

## Starting a study

Use the [file study](research-files.md) or [direct JSON](gemini-email.md) instructions. New direct Gemini studies default to `"autoRepair": true`. This enables the same review policy for the local host. Set the option to `false` before creating a study to select the previous behavior. Other routes retain their old defaults. Programmatic callers must explicitly enable this feature and use the reproducible policy for program checks.

Do not edit the private configuration of a running or archived study. Authorizations and the repair mode belong to a specific run. An existing ledger without the new flag retains its old rules. Use a fresh project and run ID for a new study. Never restart a stopped study by copying its identifier.

The original supervisor must remain available. A worker exit is recoverable from the local ledger. Power loss, loss of the entire supervisor or a signed-out client can require restoring the host. No browser monitor, extra scheduler, forwarded mail or model API key is required by the direct adapter.

## From private document to verified result

1. Before notifying the peer, the host remembers the input document ID and checks the private owner, exact contents and readback. It records the send reservation before the external call. A lost send response leads to reconciliation with the sent copy or the returned work. A missing search hit alone never authorizes a second send.
2. File events are hints. A bounded reconciliation timer covers missed hints. The reader checks the allowed name, creation time, sole owner, privacy, bytes and stable provider revision. For a file download it also verifies the provider digest. The answer must match the active offer and private challenge.
3. The host checks the envelope, required files, runnable source and declared predictions. Suspect files require the same identity, version, byte hash and diagnosis on two complete observations at least 15 seconds apart. A valid replacement can proceed immediately. A different damaged version restarts the observation interval.
4. The exact provider bytes are committed before pickup. A restart after capture uses those bytes even if the remote copy has since changed. A stable rejection goes back to the same author. A confirmed failure cannot become a success merely by retrying the same program.
5. Each replacement must pass all the usual checks. The host reruns pure JavaScript in a bounded QuickJS environment, including reordered, repeated and isolated controls. The first differing case is zero-based. Syntax lines and columns are one-based. Error messages and reviewer prose from untrusted content are excluded from blind instructions.

For malformed JSON, keep the envelope order shown in the assignment. The initial fields must be `final`, `offer`, then `answer` beginning with `challenge`, empty `hold` and `data` or `files`. The malformed payload must be inside an otherwise identifiable closed submission. Markdown requires both terminal marker lines. A ZIP must pass all archive checks and retain a readable `wake.json`. A structurally incomplete but identifiable final may also be returned. The code never extracts a guessed research verdict from malformed material.

Partial drafts, ambiguous identities, unknown ownership, unreadable archives, multiple competing documents and expired work cannot authorize a correction. The original offer stays fenced while active. Explicit access, scope and unresolved scientific holds are preserved. Restore legitimate access when required. A hard service confirmation cannot be bypassed.

## Correcting a substantive error

The forward reviewer can use `revise-plan` or `revise-answer`. The final adjudicator can also use `revise-review` or `revise-reverse`. Supply the report, a specific defect in `hold`, and a `focus` from the assigned schema. An optional `anchor` is a short, exact quotation from the target's own report or program. Only a validated local line number and a fixed category are used to point the author to the defect. The blind solver receives only its own draft and public evidence. If the anchor cannot be verified, the location is omitted.

A unanimous recommendation with a single outlying reproduced output can trigger an independent recheck. It never chooses a winner. Genuine disagreement stays on hold. A host correction preserves the public task, controls and historical prediction so a valid blind result can be retained. A revised blind answer invalidates the two reviews and final decision. A revised reverse review invalidates the final decision. The full approval gates always apply.

For a numerical measurement on an existing public case, the reviewer selects `measurement`, writes the exact nonnegative integer as `count=42` in the hold and supplies two files. Replace the example values with the actual case index and count.

- `witness/measure.js` contains a pure function expression mapping the public cases array to an array of integer counts.
- `witness/claim.json` contains the associated zero-based index and value, for example `{"index":0,"value":42}`.

The verifier checks the label, runs the witness on the complete controls and repeats the chosen case. A missing or inconsistent measurement returns to the reviewer before a referral. This checks the submitted computation. It cannot certify the meaning of the program or every number in free text. Use `complexity` for an analytical claim supported by a derivation. Neither the witness files nor the reviewer's target number are forwarded to a blind solver.

| Limit | Scope |
|---|---|
| 1 replacement | Each capability probe |
| 3 package corrections | Per stage in the same round |
| 2 ordinary targeted revisions | Per affected research stage in the same round |
| 1 further targeted revision | Only with a verified location in a file different from both previously returned versions |
| 6 combined automatic actions | Per round, including probe repairs |

These are upper bounds, not reserved turns. Normal dependent reviews can require additional member calls. The cutoff prevents initiating a new automatic repair. Stop and expiry remain binding. Restarting a worker does not reset the counters. At the limit, the controller retains a hold without issuing further amendments or accepting incomplete work.

The resident driver handles changed work immediately. On an authorized resume from an earlier repair-enabled build, a hold caused by the former per-author limit can be reconstructed once from the verified host review and changed file. This creates a `REVIEW_RESTORED` record. It cannot change the cutoff, total allowance, active question or original scope. It does not turn an ordinary objection into permission.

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
node --test test/auto-repair.test.mjs test/file-recovery.test.mjs test/email.test.mjs
node test/repair-study.mjs
```

The tests use isolated stores and local transports. They cover repeated bad JSON, syntax and prediction failures, incomplete reports, broken ZIP controls, corrected drafts, delayed reads, interrupted workers, locked research inputs, dependent reviews, tampering, limits and cutoff. They never invoke member accounts.

The second command compresses 30 scripted rounds into a local rehearsal. Each round includes consecutive errors or referrals. It replays accepted evidence, checks the six route reviews and verifies every transition to a new question. Simulated throughput does not estimate live member capacity.

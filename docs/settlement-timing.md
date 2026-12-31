# File settlement timing and recovery

## Controller contract

New protocol 2 ledgers carry a private top-level `settlementVersion = 1`. The marker selects stricter timing checks. It changes neither the worker header nor the grant. Other protocols and unmarked archives keep the original projection. Never add a marker, migrate an old authorization in place, or invent read starts from capture times. Keep the matching verifier with any archived marked evidence. Older verifiers may lack the checks required by the new records.

A trusted file adapter records safe integer milliseconds on the controller clock. Take `readStartedAt` immediately before reading the complete original, and `readCompletedAt` immediately on return. Pass those values together as the fourth `timing` argument of `captureFile(ticket, receipt, evidence, timing, expectedPreview)`. The supplied adapter also passes its snapshot of the preview as the optional fifth argument, using `null` for an observed absence. This lets the transaction discard a delayed response if another read has replaced the candidate. Apply the same condition when clearing a draft with `fileChanged(ticket, undefined, expectedPreview)`. Wrappers must forward the arguments. Legacy archive reading requires no fabricated timing.

## Quiet interval

1. A first authenticated, closed file records a provisional `FILE_OBSERVED`. Its `at` follows classification. Its `due` is that instant plus 30 seconds for a clean file, or 75 seconds for a defect or retained editing marker. The stored candidate deadline is never shortened. The worker schedule is bounded by the existing cutoff or deadline.
2. Use the driver's single wake deadline. File hints and recovery notices before maturity cannot advance or repeatedly postpone the reread. Unknown delivery stays on its reconciliation path. A failed read after maturity retains bounded backoff.
3. The repeat read must **start** at or after the candidate deadline. A read begun one millisecond early and completed 250 milliseconds later is ineligible. A changed file ID, version, digest, diagnostic or editing status starts a new interval. A draft clears the preview. A delayed read begun before a newer preview or a recorded reset cannot revive old bytes.
4. `FILE_CAPTURED` records the second read window and candidate deadline. A capture still requires the original byte, ownership, privacy, challenge and policy checks. It grants no authority to bypass repair, review or acceptance.
5. Before release, the trusted host rereads the exact source for the actual successor offer. The proof includes `sourceReadStartedAt` and `sourceReadCompletedAt`. The start must follow or equal both capture and reservation. `SOURCE_CONFIRMED` and the actual pickup or marker dispatch share one transaction. A changed source withdraws only unreleased work, keeps its evidence in `SOURCE_REOPENED`, and restores the prior offer. Withdrawn actions consume no new dispatch or repair allowance.

## Reading measurements

For marked file offers, `fileHistory(audit).rows[].settlement` reports the first and latest observed closed versions, the current candidate's deadline, read windows, capture and release. Missing times remain null. A first observed time is a local commit, so it includes upstream observation delay. It does not establish when an author finished editing.

`status.counts.settlement` counts captures, confirmations, reopens, early or unknown starts, and duration distributions in milliseconds. Scheduling lateness is `rereadStartedAt − due`. Provider time is `rereadCompletedAt − rereadStartedAt`. The last source read and subsequent commitment are recorded separately. Only committed, active events contribute to the capture and confirmation totals. Withdrawn events remain available for audit. P95 uses nearest rank.

Run `node --test --test-concurrency=1 "test/sfw-quiet*.test.mjs"` and `node test/sfw-quiet-measure.mjs --all` in a disposable offline checkout. The synthetic clock makes no claim about remote service performance. No new polling loop, watcher or model request is needed.

# Verified public findings in protocol 2

## Compatibility

The optional capability is advertised in the signed request as `details.findingLimit = 2`. It applies to a host review or decision with automatic repair and withheld verification. There is no new actor, route, permission, grant duration or program certificate. For replay, only a request that originally included the field selects this projection. Old packets keep their field order, single focus rules and evidentiary meaning. An unmarked ledger acquires no inferred findings. Retain the matching verifier when reverting software.

## Submitting a referral

Use one existing revise verdict for one active slot. The private hold and required referee report still accompany it. Optionally attach `referral/findings.json`, a UTF-8 JSON array of one or two objects. Each must have exactly the string keys `focus` and `anchor`. The first repeats the normal focus and anchor. Each quote must be a unique 6 to 240 character passage on one line of that slot's report. The target belongs to the same round, author, stage and immutable request. Duplicate claims consume one item. A missing or ambiguous quote, unverified defect, extra property or malformed list cannot produce a verified batch.

For a successful marked review, omit the attachment and use the normal empty anchor and focus `none`. Supplying a reserved file or an unrecognized envelope field triggers the existing author-side package repair path. Never place private findings in a public report.

## Scope of verification

The host recognizes standalone public example lines with a short case label. The following are valid illustrations of the grammar.

- `Case M. Inbound 20, shipped 7, discarded 3, remaining 10.` uses integer conservation.
- `Case N. Setup scans n records once, then tests one flag. Total work is O(n) for all n.` includes a positive number of full scans and a constant number of extra tests.
- `Case P. Stop when x >= 5, x = 5, exits yes.` evaluates the stated comparison with exact integers.

The grammar is deliberately narrow. It supports bounded decimal integers and specific predicates in tools/public-claims.mjs. General proofs, the interpretation of a program, informal prose and other asymptotic statements still require independent judgment. A contradiction in a passing marked forward review returns to the original reviewer before reverse dispatch. A correct statement never supplies any part of the reviewer's approval.

## Obligations and budget

A verified entry binds the report name and SHA-256, line, category, normalized premises, case identity, claimed and independently computed values, and the line digest. These fields remain private. The new request gives the original author fixed category guidance and verified positions in the author's own report. It carries no reviewer quotation, result, arbitrary field pointer, hold, witness or private test.

One `AUTO_RECHECK` requests one revision. Its two distinct findings consume two units of both the per-round and ordinary per-target allowance. A single item retains the existing conditional exception, which requires a new focus and evidence at a verified location in a file changed from all earlier referrals. A batch cannot combine multiple exceptions. The total ceiling stays at six, the generic package limit at three and the ordinary target limit at two. Category limits, identical-fault restrictions, duplicate-draft detection and cutoffs still apply.

The controller reconstructs obligations from committed, unwithdrawn entries in that round and slot. `FINDINGS_CHECKED` records the result for each item. A missing, ambiguous or changed premise remains open. New contradictions are tracked through later amendments. Any open or new item holds progression before another independent review. A fully corrected answer still needs new forward and reverse reviews and a decision on the new evidence. Earlier objections, submissions and invalidated record IDs stay in the history.

## Measurement and verification

`recovery.findings` distinguishes submitted candidates in committed batches, verified items, budget units, scheduled revisions, dispatch evidence, item states, invalidated completed reviews and superseded objections. Aborted or unconfirmed work can have null timings. Each measured interval belongs to the whole physical revision and follow-up. Never add it once per item. Withdrawn work remains auditable outside the active counts.

Run `node --test --test-concurrency=1 "test/sfw-batch*.test.mjs"` and `node test/sfw-batch-measure.mjs` in an isolated checkout. The benchmark includes a clean export replay. All costs come from a synthetic local execution and a scripted clock.

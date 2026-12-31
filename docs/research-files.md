# Research files

Use this mode for a private study that moves complete Markdown reports, source and measurements between Gemini and a local ChatGPT host. Start from the [example](../examples/study-files.example.json) in a fresh private directory. Use a unique project prefix and a new run. Follow the [direct route setup](gemini-email.md) and the [study guide](research.md) for the account, quotas, authorization, time limits and stop controls. The operator must have permission for both member clients to see the inputs.

The direct email adapter uses protocol 2 for new studies, including configurations with `"handoff": "research-files"`. The controller reads the recorded protocol on resume. Keep running configurations unchanged. A matching filename alone cannot authorize a handoff.

## Submit complete inputs

Place source materials next to the private configuration. For example, the following list supplies a description and one set of controls.

```json
"inputs": [
  {"name":"model.md","path":"model.md"},
  {"name":"controls.zip","path":"controls.zip","unpack":true}
]
```

The host retains the original archive and maps its entries to logical names such as `inputs/controls/cases.json`. The original ZIP remains in the ledger and the evidence pack. No received archive is installed. The bounded reader accepts classic stored or deflated ZIPs with contiguous records, UTF-8 names, valid sizes and CRCs, up to 4,096 entries and 128 MiB per archive before and after expansion. It rejects links, ambiguous paths, duplicate names, multiple volumes, encrypted and ZIP64 archives. Connector, document, prompt and quota limits can be lower. Verify that a complete assignment fits both clients. The included execution policy only evaluates deterministic per-case JavaScript in an isolated QuickJS runtime.

## Retrieve and review

1. The local supervisor verifies the two clients and the host seals a solution. Only the question and permitted inputs go to the blind solver. The direct email contains a pointer to the private assignment. No separate foreground confirmation is part of the file protocol.
2. Gemini saves a private Google Doc with a Markdown title. It includes a leading offer, readable fields, report, source, expected output and the closing challenge. The host watches exact names in the optional Drive desktop directory and reconciles with Drive on recovery deadlines. A pointer, an email receipt or an empty file cannot satisfy an assignment.
3. The host checks creation time, owner, permissions, file type, active offer, private challenge and completeness. It checks the document revision across the read. When an empty Doc has already appeared, a short bounded set of revision checks catches a later save even if the listing time stays stale. Normal reconciliation continues when no change event arrives.
4. The host records both valid and damaged candidates. It confirms the same file, version and digest across a quiet interval and checks again before releasing the next local Codex worker or outbound amendment. See the [release and recovery rules](automatic-repair.md) and [timing evidence](settlement-timing.md). Forward review leads to a separate Gemini review and a host decision. This does not write to any existing chat. The machine must remain awake, connected and authorized.
5. A successful decision commits the acceptance and the next authorized plan together, up to the round cap and cutoff. Every fifth round needs both route reviews. For a one-round study, the host records the next direction and stops. The private round directory contains the question, host and peer reports, both reviews, decision, evidence ZIP and manifest.

New studies enable [automatic repair](automatic-repair.md) for authenticated damaged submissions and specific reviewer requests. For example, a reviewer can set `revise-answer` with a defect in `hold`, a category, a location and the complete review report. The blind solver gets its own evidence and the original blind inputs. A new review and decision remain mandatory.

## Integrate a file producer

The standard Gemini route writes a single document. A project adapter can instead supply an owner-private, indexed Markdown file or ZIP in that same assignment. Use exactly one producer. The request supplies the offer, challenge, data schema and complete logical filenames. A new producer must adopt that binding. A legacy report with no proof remains ineligible.

| Stage | Accepted roles |
|---|---|
| Capability | Gemini-Ready |
| Blind report | Gemini, Gemini-Report |
| Reverse review | Review-Gemini, Gemini-Review, Gemini-ReverseReview |

For example, `RailStudy-R01-Gemini-v01.md` and `RailStudy-R01-Review-Gemini-v01.md` identify the first attempt. An amendment changes the version. A new attempt inserts `-a02` before the version. The adapter exports `researchNames(ticket)` for exact names. Use a fresh study prefix up to 79 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit.

## Plain text submission

Copy the assigned markers exactly. A probe has only the first and last lines. A blind answer uses the following layout. The specimen illustrates the framing alone. An actual submission needs the whole argument, evidence and all predictions.

```text
WAKE-BEGIN <offer>
WAKE-FIELD method
Describe the independent derivation.
WAKE-FIELD conclusion
State the conclusion and supporting evidence.
WAKE-FIELD limitations
Identify the applicable domain.
WAKE-FILE solution/report.md
Write the full report here.
WAKE-JS solution/source/main.js
xs => xs.map(x => x @STAR@ x)
WAKE-FILE solution/data/expected.json
[1,4,9]
WAKE-END <challenge>
```

Each marker starts a new line. Write code at column one without Markdown fences or automatic code block formatting. For an indented code line, put `WAKE-LITERAL ` before the indentation. Formatting characters in the actual code are never silently deleted. The locally declared `WAKE-JS` encoding substitutes one ASCII asterisk for each literal `@STAR@`. It preserves straight quotes and line breaks. Use a plain `WAKE-FILE` section for exact source that contains the reserved token itself. Other sections retain their content. Prefix a literal marker line with `WAKE-LITERAL ` followed by its exact contents. Never infer an absent operator. Place a standalone JSON array only in the predictions file. The caller constructs the outer object locally. For a blocker, place only `WAKE-HOLD` and a truthful reason between the binding lines.

A reverse review uses the assigned fields and `review/` paths. On project rounds divisible by five, also supply the requested `route.` fields. On a correction, a line such as `WAKE-KEEP solution/source/main.js` can reference an eligible unchanged file from the same author's bound earlier work. The host resolves its bytes from the ledger and recomputes verification. No verifier log, host solution or file from a different stage can be retained by the blind solver.

For new requests tagged with `edition: 2`, `WAKE-JS` also encodes a vertical bar as `@BAR@` to avoid table formatting. For example, logical OR becomes `@BAR@@BAR@`. Two more tokens describe layout. A line-leading U+EC03 immediately before code and a matching line-leading U+EC02 on an otherwise blank line or before a closing bracket (`}`, `)` or `]`) each decode to one ASCII space. The raw original, line count and column positions remain available. The parser does not remove unmatched tokens or interpret pairs in programs with potential multiline strings, templates or block comments. Use `WAKE-FILE` for literal source containing reserved tokens. A marked snapshot still needs the longer observation interval even if its decoded program verifies. Older contracts retain their previous grammar.

A `WAKE-KEEP` directive in this edition may also be the sole nonblank item under the matching file header. It must name that exact path. Conflicting content, repeated paths and foreign files are rejected. The recorded request determines the grammar during export verification. Older requests preserve their original interpretation.

### Binary packages

For a ZIP producer, call `researchArchive(ticket,answer)` from `tools/research-files.mjs` with complete files including the report. It returns the exact name and bytes without posting anything. The ZIP contains the logical files and a root `wake.json` containing the offer, challenge, fields and an empty embedded file list. A separate byte-identical Markdown report with the same stem can accompany it when Drive supplies a checksum. Binary discovery requires the connector to index that file type and return the SHA-256 checksum. If unavailable, use the single Google Doc format. Local copies can save a download only when they match the cloud size and checksum.

## Private controls and project continuity

All four programs must reproduce their public predictions and pass the same withheld cases. Every test batch is also reordered, repeated and sampled in isolation. The plan privately seals `solution/data/holdout.json` unless the operator supplies a local `validation` list, one reference per round. Each reference contains distinct `cases` and an `expected` array with different outcomes. Choose unused boundary cases in the task domain. For example, a square function on public inputs 1, 2 and 3 might use the following private configuration entry.

```json
"validation": [{"cases":[0,4,17],"expected":[0,16,289]}]
```

Use an independent reference or a separately checked derivation whenever possible. Keep it out of `inputs`. A finite suite can reject a public-answer lookup and still miss a general error. Both reviews and the decision remain mandatory. A blind task is only as private as the public question and the files supplied by its author.

For an authorized new grant in the same project, set `continueFrom` to the path of a previously exported, closed study. Validation replays that export locally. The new run needs a fresh run ID and time limit. Prior accepted questions and route decisions carry forward. Pending offers, credentials, unsettled work and private controls do not. Project round numbers drive filenames and every fifth joint route review. Local round numbers still select evidence directories and CLI commands. The host cannot discover grants outside the supplied history or authenticate the exporter. Keep the chain of evidence under private control.

## Inspect and recover locally

Run from the package directory and point to the same private configuration.

```sh
node tools/study.mjs handoffs /private/study.private.json
node tools/study.mjs collect /private/study.private.json
node tools/study.mjs export /private/study.private.json /private/new-export
node tools/verify-export.mjs /private/new-export
```

The handoff report separates the first directory hint, first observed object, provider listing time, verification, receipt and local launch. The listing time can predate final text. Model start time remains unknown unless independently observed. A local launch is an observable process event. Inspect the final result and acceptance counts as well.

The study host automatically creates `.wake/<run>/rounds/R01/` on acceptance. Repeating `collect` verifies existing files, recreates missing whole round directories from the ledger and refuses to replace edited files. Keep the original database, private outputs and exported evidence together. Move any edited copy aside before rebuilding. A failed projection does not start a new assignment. The supervisor recovers a worker exit. After an entire host shutdown, resume the same study within its authorization window. Never create a second run to recover a pending submission.

Run `node --test test/research-files.test.mjs test/file-recovery.test.mjs` offline to exercise delayed writes, mismatched files, archive validation, worker death after save and recovery between rounds.

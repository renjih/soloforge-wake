# Research files

Use this mode for a private study that moves complete Markdown reports, source and measurements between Gemini and a local ChatGPT host. Start from the [example](../examples/study-files.example.json) in a fresh private directory. Use a unique project prefix and a new run. Follow the [direct route setup](gemini-email.md) and the [study guide](research.md) for the account, quotas, authorization, time limits and stop controls. The operator must have permission for both member clients to see the inputs.

The switch is `"handoff": "research-files"` on the `gemini-email` client. Existing configurations keep the JSON route. Never edit an active configuration. A new run cannot ingest an older project's submissions by dropping a file with the right name into Drive.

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
2. Gemini saves a private Google Doc with a Markdown title. It includes the readable report, source, expected output and a final control block. The host watches exact names in the optional Drive desktop directory and reconciles with Drive on recovery deadlines. A pointer, an email receipt or an empty file cannot satisfy an assignment.
3. The host checks creation time, owner, permissions, file type, active offer, private challenge and completeness. It checks the document revision across the read. When an empty Doc has already appeared, a short bounded set of revision checks catches a later save even if the listing time stays stale. Normal reconciliation continues when no change event arrives.
4. The host pins the returned identity and digest, records the original bytes, reproduces the work and releases a fresh local Codex process using the authorized membership. Forward review leads to a separate Gemini review and a host decision. This does not write to any existing chat. The machine must remain awake, connected and authorized.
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

A Markdown submission starts with a full nonempty report. End with a literal line `WAKE-BEGIN`, one UTF-8 JSON object and a literal line `WAKE-END`. Here is the control block for a capability check only.

```text
WAKE-BEGIN
{"final":true,"offer":"<offer>","answer":{"challenge":"<challenge>","hold":"","data":{},"files":[]}}
WAKE-END
```

Research stages require the assigned data fields and complete remaining files. The reader derives `solution/report.md` or `review/report.md` from the body. Use `{name,text}` for source and `{name,base64}` for other binary material. Use literal straight quotes. Do not add commentary after the end line. Preserve the original output in the ledger even when a correction is needed.

For a ZIP producer, call `researchArchive(ticket,answer)` from `tools/research-files.mjs` with complete files including the report. It returns the exact name and bytes without posting anything. The ZIP contains the logical files and a root `wake.json` with the same control object and an empty embedded files list. A separate byte-identical Markdown report with the same stem can accompany it when Drive supplies a checksum. Binary discovery requires the connector to index that file type and return the SHA-256 checksum. If unavailable, use the single Google Doc format. Local copies can save a download only when they match the cloud size and checksum.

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

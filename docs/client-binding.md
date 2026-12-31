# Client binding and legacy audit

## What a grant covers

A fresh live grant binds the private study configuration and the local clients that will serve it. The host records canonical executable paths, SHA-256 hashes, versions where available, discovery sources and account digests in private SQLite. The binding is the existing JSON hash over `{configHash, clientPins}`. A missing observation is recorded as `unknown`. Paths, account digests and preflight records stay out of blind requests and doctor summaries. Treat private evidence exports as sensitive.

For the local `codex` and `agy` entries, an optional pair of fields selects a specific client. Provide `executable` as a canonical absolute path to the regular executable and `executableSha256` as its 64 lowercase hexadecimal digest. Provide both fields or omit both. The host rejects embedded, caller-supplied pin objects. On Windows the first Codex lookup checks the registered desktop package and then absolute PATH entries. The PowerShell wrapper delegates to the same Node entry point. Directories with spaces and non-ASCII names are supported.

An initial `doctor` inspection alone grants no permission. It cannot establish the future service response. Use the explicit path and digest pair if an unbound configuration must select a specific binary across separate invocations. For an existing grant the host reuses the saved identity and checks the executable again on takeover and before invocation. A changed PATH cannot redirect that grant.

## Model and identity evidence

- Codex checks ChatGPT sign-in, available quota, account identity and the paginated model catalogue through the [Codex app server](https://developers.openai.com/codex/app-server/). Preflight makes read requests without starting a model turn. The connector checks the authorized identity before using its Workspace tools.
- An explicit choice must be available. Without a specified Codex model, a new grant needs a unique selectable catalogue default. The host records the requested value as unknown, marks the mode as `catalog-default` and passes the resolved model explicitly. A changed default cannot silently replace the bound choice.
- The local Antigravity route requires a fixed Gemini model, positive included quota, a matching catalogue entry and unambiguous Google OAuth identity from the [CLI status command](https://antigravity.google/docs/cli/reference/). Unexpected or ambiguous status output prevents dispatch. The invocation disables additional credits.
- An observed service model comes from structural client output. Prose and local configuration supply no service evidence. Conflicting structural observations stop progress. The host retains the raw failure and its attempt. An execution identifier without a measured start time has a null timestamp.

## Holds, old ledgers and rollback

A confirmed executable or account change, a definite missing model or an unambiguous terminal catalogue rejection fences the current grant. A `client-drift` or `model-unavailable` hold preserves the checkpoint. Resume, operator revision, automatic repair and supervisor replacement cannot clear it. Stop and ordinary expiry remain available. Preserve the evidence, inspect the configured executable and catalogue, then obtain separate authorization for any future work. Never alter the old database to make it runnable.

A generic HTTP 400, rate limit, timeout, disconnect, author refusal or a quoted error in a successful response cannot itself establish a catalogue rejection. Existing uncertainty and retry rules still apply.

Old configuration-only grants can be inspected and audited without adding fields. They cannot acquire a new binding through a worker, revision or resume. CLI `audit` and `openResearch(..., {policy, readOnly: true})` open existing SQLite files read-only. Ordinary status on a writable handle still persists expiry, including across a later clock rollback. Keep the matching verifier with each exported generation. Roll back software only in a fresh checkout, leaving the data and every terminal grant untouched.

## Offline checks

Run `node --test --test-concurrency=1 "test/sfw-client*.test.mjs"`, then `node test/sfw-client-measure.mjs` and `node test/sfw-client-cost.mjs`. These use synthetic files and fake clients. The cost benchmark uses a 32 MiB inert target, one warm-up and 20 observations. The read-only compatibility fixture is created with `node test/sfw-legacy.mjs make <new-directory>` and checked with `node test/sfw-legacy.mjs check <same-directory>`. Only use newly created offline fixtures for these tests.

# Contributing

A useful report tells us exactly where a handoff stopped. Include the revision, client types, number of attempts, expected result, observed result and any manual intervention. Use the [measurement guide](docs/measurement.md) for timings.

Use synthetic examples. Replace identities with A and B and timestamps with offsets from the start of the run. Remove addresses, account and workspace identifiers, signed URLs, tokens, private task text and raw provider logs. Do not post credentials or security-sensitive details in public issues.

Keep changes focused on one behavior. For an adapter change, include an offline example of the event and its expected outcome. Report which checks ran locally and which required live accounts. Live tests should be opt-in and confined to accounts you control.

Use the pinned modules with Node.js 24.24.0 or an equivalent tested build. Run `npm test`, `npm run replay`, `npm run drill`, `npm run app-drill` and `npm run rehearse` from the checkout. A recovery regression should identify the interruption, verify the original action and check a subsequent round. Confirm that simulation leaves every member evidence count at zero. Include no provider calls in a default test command.

Keep research decisions in an AutoResearch policy. The transport handles authentication, exclusive pickup, readback and handoff. See the [controller contract](docs/research-api.md) and [maintenance guide](docs/operations.md).

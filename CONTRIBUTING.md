# Contributing

A useful report tells us exactly where a handoff stopped. Include the revision, client types, number of attempts, expected result, observed result and any manual intervention. Use the [measurement guide](docs/measurement.md) for timings.

Use synthetic examples. Replace identities with A and B and timestamps with offsets from the start of the run. Remove addresses, account and workspace identifiers, signed URLs, tokens, private task text and raw provider logs. Do not post credentials or security-sensitive details in public issues.

Keep changes focused on one behavior. For an adapter change, include an offline example of the event and its expected outcome. Report which checks ran locally and which required live accounts. Live tests should be opt-in and confined to accounts you control.

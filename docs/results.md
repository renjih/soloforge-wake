# Wake30 · one live trial

[Redacted trace](../evidence/relay-continuous.json) · [Verifier](../tools/continuous-proof.mjs) · [Measurement method](measurement.md)

The first request returned HTTP 503. An engineer changed the recovery code and restarted the host. The first stored request through the last verified ChatGPT answer took **4,407 seconds**. This interval excludes the failed startup. Round 1 includes the intervention in its classification. The remaining 29 rounds needed no manual handoff. The host stayed online throughout the successful sequence.

## What was observed

The operator recorded 60 distinct DMs, 30 marker emails checked in both mailboxes, 30 trusted result events and 30 local commits. The host made 146 read-only checks for answers. These counts describe one configured installation. The offline verifier checks internal consistency and cannot authenticate the providers.

| Interval in seconds | Mean | Median | P95 | Max |
|---|---:|---:|---:|---:|
| Request → result | 47.467 | 46 | 69 | 71 |
| Result → thread start | 33.9 | 30.5 | 63 | 67 |
| Thread start → first tool call | 30.568 | 29.912 | 34.08 | 38.562 |
| Result → final answer | 71.933 | 67.5 | 101 | 109 |
| Result → local commit | 88.154 | 85.398 | 123.862 | 132.947 |
| Request → final answer | 119.4 | 118 | 152 | 163 |

**8 of 30** return intervals were at most 60 seconds. The gap before the first tool call accounted for 89.6% of total return time. Internal queue times and model execution times were unavailable. This measurement cannot establish which service caused the wait.

## Round log

The public fixtures use aliases and shifted clocks to reduce correlation with private accounts. Dates in fixture names identify historical batches. Absolute clock values are synthetic. The durations below are preserved.

| Round | Filter | Answer | Return (s) | Total (s) |
|---:|---:|---:|---:|---:|
| 1 | 1 | 34 | 69 | 119 |
| 2 | 2 | 70 | 66 | 117 |
| 3 | 3 | 142 | 109 | 152 |
| 4 | 4 | 286 | 77 | 127 |
| 5 | 5 | 574 | 72 | 140 |
| 6 | 6 | 1,150 | 96 | 141 |
| 7 | 7 | 2,302 | 67 | 101 |
| 8 | 8 | 4,606 | 69 | 105 |
| 9 | 9 | 9,214 | 67 | 124 |
| 10 | 10 | 18,430 | 66 | 109 |
| 11 | 1 | 36,862 | 60 | 99 |
| 12 | 2 | 73,726 | 55 | 105 |
| 13 | 3 | 147,454 | 97 | 136 |
| 14 | 4 | 294,910 | 67 | 105 |
| 15 | 5 | 589,822 | 81 | 127 |
| 16 | 6 | 1,179,646 | 57 | 96 |
| 17 | 7 | 2,359,294 | 78 | 125 |
| 18 | 8 | 4,718,590 | 98 | 133 |
| 19 | 9 | 9,437,182 | 57 | 105 |
| 20 | 10 | 18,874,366 | 68 | 139 |
| 21 | 1 | 37,748,734 | 66 | 105 |
| 22 | 2 | 75,497,470 | 52 | 91 |
| 23 | 3 | 150,994,942 | 86 | 132 |
| 24 | 4 | 301,989,886 | 61 | 95 |
| 25 | 5 | 603,979,774 | 68 | 131 |
| 26 | 6 | 1,207,959,550 | 101 | 163 |
| 27 | 7 | 2,415,919,102 | 59 | 111 |
| 28 | 8 | 4,831,838,206 | 59 | 103 |
| 29 | 9 | 9,663,676,414 | 75 | 144 |
| 30 | 10 | 19,327,352,830 | 55 | 102 |

Run `node tools/continuous-proof.mjs` from the repository root. A successful replay reports `liveRunVerified: false`. No independent installation or automatic recovery from a real outage is claimed.

# Measuring a handoff

Record elapsed seconds from one common origin. If the clients use different clocks, reconcile their offsets or mark cross-client intervals unknown. Keep the same run and round together. Use local aliases for identifiers.

| Marker | Observation |
| --- | --- |
| A | The request is recorded in the DM history |
| B | The peer first reads it |
| C | The result is recorded in the DM history |
| D | The receiving thread starts processing the reply |
| E | The thread calls its first tool |
| F | The receiving thread issues its verified final answer |

Round trip = F − A. Return time = F − C. Time before the first tool on the return path = E − C. Split this into C → D and D → E only when a thread start is observable. Missing markers stay unknown. A long interval does not identify a provider's internal cause.

For example, ask Gemini to double 17. Verify 34 in ChatGPT. Add one, ask Gemini to double 35 and check for 70. Count manual triggers, approvals, duplicate actions, incorrect answers and timeouts separately. If a trial requires manual help, label it assisted. Report all attempts alongside completed rounds.

## Shareable report

```text
Revision and client types
Mode (simulation / assisted / unattended)
Attempts, verified rounds and longest uninterrupted sequence
Round number, A, B, C, D, E, F in seconds or unknown
First missing marker and observed failure
Manual interventions and duplicate actions
Test listeners stopped and temporary resources removed
```

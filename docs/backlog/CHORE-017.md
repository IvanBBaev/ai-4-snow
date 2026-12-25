---
id: CHORE-017
title: The cold-start budgets scale by a runner's speed up to three times
status: done 4e4cddae
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 1
depends: FIX-138
protection:
decisions: OD-77, OD-80
touches: test/support/timing.mjs, test/analyzer/cold-start.perf.js, test/analyzer/cold-calibration.test.js, CONTRIBUTING.md
review: standard
stability: stable
spec: BACKLOG.md#chore-017--the-cold-start-budgets-scale-by-a-runners-speed-up-to-three-times
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-017--the-cold-start-budgets-scale-by-a-runners-speed-up-to-three-times)

## Class (E8-Q7)

- Not in the cut by itself, as FIX-317: a test's scale, no control. It joins the cut if the nightly on the cut SHA fails only for the clamp (OD-77 E17-Q1: that would falsify the cut list's CI line).

## Outcome

- **Status:** in effect.
- `calibrationFactor` is clamped to [1, 3], where it was [1, 2]. The budgets, the reference and the Windows doubling are as
  they were. The comments and CONTRIBUTING.md name the clamp and what goes back to a decision: a factor that reaches 3, or a
  leg over its budget below it.
- `cold-calibration.test.js` pins the clamp's edge and the CI leg that failed: 39.4 ms against 13.3 gives 2.96, and budgets
  of 741 and 2,962 ms.
- **Figures from the nightly** (OD-81 E21-Q1):
  - Run 51735808219 (2026-12-25, on c08a7d63): the first figure over budget since this item. macOS with Node 26.x had a factor of 1.24, and at
    1,000 lines the best of 20 was 314.1 ms of 309.7, 1.4 % over. macOS with Node 22.13.0 and 22.x got no runner, and with 24.x it ended at its limit.
  - Run 51808876013 (2026-12-25, on 2f6878ba): macOS with Node 22.x was within its budget; the other three macOS legs got no runner.
  - No budget changes on one figure. The next nightly run with a leg over its budget at a factor below 3 is the second and reopens the question.
- **Limit:** on a machine busy with other work the timed tests can still fail, as before: the factor measures a short
  workload's best, which load slows less than it slows the analyzer. A run at a load average of 55 on ten cores had a
  factor of 1.01 and took 338.7 ms of 252.1.

---
id: CHORE-017
title: The cold-start budgets scale by a runner's speed up to three times
status: todo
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

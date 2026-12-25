---
id: CHORE-020
title: A growth test measures a small size that a clock can measure, and prints every measurement when it fails
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 2
depends: CHORE-015, FIX-135
protection:
decisions: OD-77, OD-81
touches: test/support/timing.mjs, test/support/stopped-children.mjs, test/analyzer/shared-passes.test.js, test/never-list.test.js, test/**, CONTRIBUTING.md
review: standard
stability: stable
spec: BACKLOG.md#chore-020--a-growth-test-measures-a-small-size-that-a-clock-can-measure-and-prints-every-measurement-when-it-fails
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-020--a-growth-test-measures-a-small-size-that-a-clock-can-measure-and-prints-every-measurement-when-it-fails)

## Class (E8-Q7)

- Not in the cut: tests only, no control and no line of the cut list. At 0.9-preview priority 2: a gate that fails so is run again, which costs time and hides a real jump.

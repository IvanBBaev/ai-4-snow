---
id: CHORE-010
title: The gates' known timing flakes become deterministic
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 2
depends: 
protection:
decisions: OD-68
touches: test/support/mask-scans.mjs, test/support/timing.mjs, test/story/invariants.test.js, test/cli/single-flight.test.js, test/eval/user.test.js
review: standard
stability: stable
spec: BACKLOG.md#chore-010--the-gates-known-timing-flakes-become-deterministic
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-010--the-gates-known-timing-flakes-become-deterministic)

## Class (E8-Q7)

- Not in the cut: class none (OD-77 E17-Q1): a test's timing on a slow runner, never a pass of anything unsafe; a gate red only on one of these tests is re-run once until it lands.

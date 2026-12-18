---
id: CHORE-012
title: The Linux test legs of `ci.yml` get 25 minutes
status: done 325e2d800
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends:
protection:
decisions: OD-68, OD-77
touches: .github/workflows/ci.yml, test/repo-hygiene.test.js
review: standard
stability: stable
spec: BACKLOG.md#chore-012--the-linux-test-legs-of-ciyml-get-25-minutes
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-012--the-linux-test-legs-of-ciyml-get-25-minutes)

## Class (E8-Q7)

- In the cut by the lead's call of 06:15, 2026-12-18 (OD-77 E17-Q1, as CHORE-009): the gates of the cut's last items run on it, and a Linux test leg was cancelled at its 15-minute limit with every test passed.

## Outcome

The `test` job's limit in `ci.yml` is now an expression of the leg: 45 minutes for a macOS `check` leg, 35 for a Windows
leg, 15 for a macOS `test:unit` leg, and 25 for every Linux leg. `test/repo-hygiene.test.js` pins the new string and its
comment; the workflow comment names the Linux runs that ran out at 15 with every test passed. Independent standard
review: approved, no findings (`docs/review-records/CHORE-012.md`).

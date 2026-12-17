---
id: CHORE-007
title: The nightly's Linux and Windows check legs get limits that fit the `check` they run: 25 and 40 minutes
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends: 
protection:
decisions: OD-73, OD-75, OD-77
touches: .github/workflows/nightly.yml, test/repo-hygiene.test.js, docs/DECISIONS.md
review: security
stability: stable
spec: BACKLOG.md#chore-007--the-nightlys-linux-and-windows-check-legs-get-limits-that-fit-the-check-they-run-25-and-40-minutes
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-007--the-nightlys-linux-and-windows-check-legs-get-limits-that-fit-the-check-they-run-25-and-40-minutes)

## Class (E8-Q7)

- In the cut by OD-77 (E17-Q1): it falsifies a cut line, as the cut needs a nightly that passes (FIX-138's criterion 2, B-513), and the nightly's Linux and Windows check legs end at their limits before the suite does.

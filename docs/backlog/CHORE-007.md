---
id: CHORE-007
title: The nightly's Linux and Windows check legs get limits that fit the `check` they run: 25 and 40 minutes
status: done d008866c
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

## Outcome

- The nightly's `check` job limit is now 25 minutes for a Linux leg and 40 for a Windows leg (was 15 and 25), as that job runs `npm run check` (coverage and perf), not only the unit tests that ci.yml's test job runs. A macOS leg keeps 45, and the pack smoke and ci.yml are unchanged. `test/repo-hygiene.test.js` pins the new value with a message naming CHORE-007 (OD-77, E17-Q3: limits go by what a leg runs).
- A data point from e22's gate: its Linux coverage step took about 19.5 minutes, against ci.yml's check job limit of 25. ci.yml is not part of this item.
- `docs/DECISIONS.md` is frozen and is not edited, though the item's `touches` lists it.
- Review: independent security review, none medium or higher (`docs/review-records/CHORE-007.md`).

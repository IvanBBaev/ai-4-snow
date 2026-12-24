---
id: CHORE-014
title: The `check` job and the nightly's Linux legs get 50 minutes
status: done 665e2a56
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends:
protection:
decisions: OD-77, OD-79
touches: .github/workflows/ci.yml, .github/workflows/nightly.yml, test/repo-hygiene.test.js, CONTRIBUTING.md
review: security
stability: stable
spec: BACKLOG.md#chore-014--the-check-job-and-the-nightlys-linux-legs-get-50-minutes
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-014--the-check-job-and-the-nightlys-linux-legs-get-50-minutes)

## Class (E8-Q7)

- In the cut (OD-79 E19-Q8): the cut needs the gates and the nightly green on its SHA, and a leg cancelled at its limit is neither.

## Outcome

- **Status:** in effect.
- `ci.yml`'s check job may run 50 minutes, where it had 35, and so may a Linux leg of the nightly's check, as its Windows
  legs already do; that limit is now one number. Every other limit is as it was: the test job's Linux legs keep 35 and its
  macOS and Windows legs theirs.
- `test/repo-hygiene.test.js` pins both numbers and keeps the pins of the others. The comments of the two workflows, the
  test and CONTRIBUTING.md name the reason, and CHORE-016, which brings the check job's limit down; the nightly's stays
  until its own runs say otherwise.
- **Limit:** a run that really hangs in the check job is stopped 15 minutes later than before; `--test-timeout` still ends a
  hanging test at 300 s.

---
id: CHORE-014
title: The `check` job and the nightly's Linux legs get 50 minutes
status: todo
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

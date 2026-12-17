---
id: CHORE-009
title: Node's per-file test limit is 300 s, and the gates' job limits fit the suite until FIX-222 and FIX-248 bring every file under 120 s
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends:
protection:
decisions: OD-73, OD-75, OD-77
touches: scripts/coverage.mjs, package.json, .github/workflows/ci.yml, .github/workflows/nightly.yml, test/repo-hygiene.test.js, docs/DECISIONS.md
review: security
stability: stable
spec: BACKLOG.md#chore-009--nodes-per-file-test-limit-is-300-s-and-the-gates-job-limits-fit-the-suite-until-fix-222-and-fix-248-bring-every-file-under-120-s
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-009--nodes-per-file-test-limit-is-300-s-and-the-gates-job-limits-fit-the-suite-until-fix-222-and-fix-248-bring-every-file-under-120-s)

## Class (E8-Q7)

- In the cut by OD-77 (E17-Q1): it falsifies the cut's CI line, as gates fail at random at Node's 180 s per-file limit and at the job limits.

---
id: CHORE-005
title: A docs tier without `test:coverage`, with the pinned list of tests that read the docs
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 2
depends: B-513
protection:
decisions: OD-38, OD-57, OD-77
touches: .github/workflows/ci.yml, scripts/ci-tier.mjs, scripts/ci-paths.json, test/ci-tier.test.js, test/repo-hygiene.test.js, CONTRIBUTING.md
review: security
stability: stable
spec: BACKLOG.md#chore-005--a-docs-tier-without-testcoverage-with-the-pinned-list-of-tests-that-read-the-docs
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-005--a-docs-tier-without-testcoverage-with-the-pinned-list-of-tests-that-read-the-docs)

## Class (E8-Q7)

- Not in the cut: a cost, not a control, and it falsifies no line of the cut list (OD-77 E17-Q2). It comes after the cut, as it changes the files FIX-215 changes.

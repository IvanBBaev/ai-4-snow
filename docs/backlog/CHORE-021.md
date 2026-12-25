---
id: CHORE-021
title: Each nightly leg runs to its end
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends: CHORE-014
protection:
decisions: OD-73, OD-77, OD-79
touches: .github/workflows/nightly.yml, .github/workflows/ci.yml, scripts/ci-tier.mjs, scripts/ci-audit.mjs, test/repo-hygiene.test.js, test/ci-tier.test.js, CONTRIBUTING.md, docs/DECISIONS.md, docs/BACKLOG.md
review: security
stability: stable
spec: BACKLOG.md#chore-021--each-nightly-leg-runs-to-its-end
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-021--each-nightly-leg-runs-to-its-end)

## Class (E8-Q7)

- In the cut (OD-77 E17-Q1), as CHORE-007, CHORE-009 and CHORE-014: the cut needs the nightly and the `full` tier green on its SHA, and a leg cancelled at its limit falsifies that line.

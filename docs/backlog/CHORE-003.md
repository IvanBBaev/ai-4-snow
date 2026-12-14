---
id: CHORE-003
title: "macOS leaves the branch gates until the 0.9-internal cut (OD-71)"
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends: OD-71
protection:
decisions: OD-71
touches: scripts/ci-tier.mjs, test/ci-tier.test.js, .github/workflows/ci.yml, .github/workflows/nightly.yml, test/repo-hygiene.test.js, CONTRIBUTING.md
review: security
stability: stable
spec: BACKLOG.md#chore-003--macos-leaves-the-branch-gates-until-the-09-internal-cut-od-71
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-003--macos-leaves-the-branch-gates-until-the-09-internal-cut-od-71)

## Class (E8-Q7)

- In the cut: it falsifies a line of the cut list otherwise. A branch gate whose macOS leg no runner acquires fails with no failing test, so the platform items could not land with a green gate.

---
id: CHORE-006
title: The review patch-id ignores context lines, so a context-only rebase keeps it
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 2
depends:
protection:
decisions: OD-68
touches: scripts/review-gate.mjs, test/review-gate.test.js, docs/review-records/TEMPLATE.md, docs/review-records/README.md, CONTRIBUTING.md
review: security
stability: stable
spec: BACKLOG.md#chore-006--the-review-patch-id-ignores-context-lines-so-a-context-only-rebase-keeps-it
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-006--the-review-patch-id-ignores-context-lines-so-a-context-only-rebase-keeps-it)

## Class (E8-Q7)

- Not in the cut: the review loop's cost, none of E17-Q1's classes. Every added and removed line stays bound to its review, and until it lands a rebase-only round is the reviewer's mechanical check (OD-68 E8-Q8, by the lead's call); 0.9-preview at priority 2.

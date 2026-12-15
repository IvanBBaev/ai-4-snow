---
id: CHORE-004
title: `backlog.mjs check` refuses a `done <sha>` that HEAD's history lacks, and names the work commit of the same subject
status: todo
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 2
depends:
protection:
decisions: OD-68
touches: scripts/backlog.mjs, test/backlog.test.js, CONTRIBUTING.md
review: standard
stability: stable
spec: BACKLOG.md#chore-004--backlogmjs-check-refuses-a-done-sha-that-heads-history-lacks-and-names-the-work-commit-of-the-same-subject
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-004--backlogmjs-check-refuses-a-done-sha-that-heads-history-lacks-and-names-the-work-commit-of-the-same-subject)

## Class (E8-Q7)

- Not in the cut: B-513's `--final` catches a stale SHA before the cut, so none reaches the cut list; the class was settled on the day the item was filed (OD-68 E8-Q7). By the move rule it goes to 0.9-preview, as no story-v1 item depends on it.

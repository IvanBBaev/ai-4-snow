---
id: CHORE-004
title: `backlog.mjs check` refuses a `done <sha>` that HEAD's history lacks, and names the work commit of the same subject
status: done 8bb7caf1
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

## Outcome

- **Status:** in effect.
- **Decision:** `node scripts/backlog.mjs check`, and with it `npm test` (`test/backlog.test.js`),
  resolves every `done <sha>` against HEAD's history by prefix (`checkDoneCommits`). A SHA that no
  commit of it starts with fails with the item, the SHA and HEAD's `<ID>: …` work commits of the
  item, as `done` picks them (not `mark done`, `review record` or an Outcome commit), newest first;
  when the clone still holds the stale commit, only those of its own subject are named. With no
  such commit, the line says that HEAD has none. A SHA that names more than one commit of HEAD's
  history fails too. A shallow clone (`git rev-parse --is-shallow-repository`) skips the part with
  a note, which `check` prints, and its ok line then leaves out the done SHAs; CI's `check` job
  fetches every commit and runs it. Outside a repository, or before its first commit, the part
  fails instead of passing.
- **`cut`** reads its history through the same helper (`historyOf`); its behaviour is unchanged.
- **Existing tests:** two fixtures held `done abc1234`, a commit no fixture holds, which `check`
  now refuses: B-100 is `todo` in the round-trip test and `blocked-owner` in the `jobs` test,
  whose two listing assertions change with it. The round-trip of a `done` status itself is still
  tested on `serializeItem`.
- **On `main` @ e0d66305** all 354 `done` SHAs are commits of HEAD's history; the check passes.

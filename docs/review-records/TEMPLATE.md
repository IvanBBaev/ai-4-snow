# <ID> — review record

- **Template:** review-record v1
- **Item:** <ID> — <the item's title>
- **Class:** <security | contract | standard | global> (<the item's review class, or the class of
  the listed paths it changes in `review-paths.txt`>)
- **Paths:** <the paths the change touches>
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** <the sha the last round reviewed>
- **Reviewed patch-id:** `<40 hex: node scripts/review-gate.mjs patch-id, on the item's branch>`
- **Verdict:** <approve | changes>

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | <the first 12 hex of the patch-id it reviewed> | <what it found, with severity; "none"> | <how each finding was resolved, or the item it went to> |

<!--
How to fill it (the full rules: README.md here):
- The record goes on the item's branch, `docs/review-records/<ID>.md`, before its last CI run.
- The Reviewer field reads exactly as above, and the record has these eight fields and no other
  (no Implementer, Author or Reviewers): a record names no tool, model, session or person,
  neither as the author nor as the reviewer (the owner's rule). The review is independent of the
  implementation.
- The Reviewed patch-id is `git patch-id --verbatim` of the branch's diff from its merge base with
  main, without the item's status file, this record and the generated docs/ROADMAP.md:
  `node scripts/review-gate.mjs patch-id` prints it. Every byte of the changed lines, their context
  and the file names counts, whitespace included; only line numbers do not. So committing this
  record and `backlog.mjs done` keep it, a clean rebase keeps it unless main changed a line next to
  a change, and any other change to the diff alters it.
- A changed patch-id needs a delta round: a new row whose Patch-id begins the new value, and the
  Reviewed commit, Reviewed patch-id and Verdict fields updated to that round.
- An unfixed bypass is named, never reproduced: no script, call or payload that works.
- Delete this comment.
-->

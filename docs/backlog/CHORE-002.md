---
id: CHORE-002
title: "CI refuses a new commit whose message carries a `Co-authored-by:` line"
status: done 27bf8c80
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends:
protection:
decisions:
touches: .github/workflows/ci.yml, scripts/commit-trailers.mjs, test/commit-trailers.test.js, test/repo-hygiene.test.js, test/identifier-gate.test.js, CONTRIBUTING.md, docs/backlog/CHORE-002.md
review: security
stability: stable
spec: BACKLOG.md#chore-002--ci-refuses-a-new-commit-whose-message-carries-a-co-authored-by-line
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-002--ci-refuses-a-new-commit-whose-message-carries-a-co-authored-by-line)

## Outcome

- **Status:** in effect; the first CI run after it lands runs both steps on GitHub.
- **Decision:** `scripts/commit-trailers.mjs --range <rev-range>` lists the range's commits with
  `git rev-list`, merges included, and reads each commit object raw (`git cat-file --batch`):
  `git log`'s `%B` stops at a NUL byte, which would hide the rest of such a message. Replace refs
  are ignored, so the message read is the commit's own. A message line that matches
  `/^\s*co-authored-by\s*:/i` is a hit, printed on stderr as
  `commit <short sha>, message line <n>: a co-author trailer`, never with its text. The exit is 1
  on a hit, else 0 (an empty range passes), and 64, as the identifier gate's usage errors, for a
  missing range, one that starts with `-`, or one git cannot resolve. The `check` job of
  `ci.yml` runs it on `refs/remotes/origin/main..HEAD`, by its full name, right after the
  identifier gate's history range, on every run. Neither step has an `if:`. The gate's step ran
  on a push of another branch only, though a pull-request or dispatch run on the same commit also
  leaves a green `gate` for the audit to accept, and a test of the ref
  (`github.ref != 'refs/heads/main'`) would still skip a branch named `Main`, as expressions
  compare strings ignoring case. On `main` the range is empty, HEAD being at or behind
  `refs/remotes/origin/main`, so both steps pass there; this agrees with the spec's "on every run
  whose ref is not `main`", as a run on `main` has no commit of its own to check. On a pull
  request HEAD is the test merge, so the range is the pull request's commits and GitHub's merge
  commit; on that detached HEAD the gate's range mode reads the range's messages and has no
  branch name to check, and needed no change. The job fetches every commit (`fetch-depth: 0`).
  Commits already on `main` are outside the range, and no history is rewritten for them.
  CONTRIBUTING's "Authorship", its CI section and its identifier gate section say so.
- **Verification:** `test/commit-trailers.test.js` plants messages with plumbing, so no hook
  runs, in throwaway repositories whose `main` commit carries a trailer itself: a trailer fails,
  naming its commit and line, and the branch passes once that commit is reworded without it; a
  lower-case, a title-case and an indented trailer, one with white space before the colon, one in
  a merge commit and one after a NUL byte fail; on a pull request's test merge, a detached HEAD
  joining `main`'s newer tip and the branch, the range is the branch's commits and the merge,
  while `main`'s newer commit with a trailer stays outside; the words inside a sentence, a
  `Signed-off-by:` trailer and an empty range pass, HEAD at `refs/remotes/origin/main` or
  behind it, as on a run on `main`; an unknown revision, a missing range and `--range=--all`
  exit 64; no run prints the trailer's name or email. Eleven mutants of the script (case folding,
  leading white space, white space before the colon, merges left out, first parents only, a
  message cut at a NUL byte, the line printed, both usage exits, any line counting) each fail it.
  `test/identifier-gate.test.js` adds the range on a detached HEAD, which fails on a gate that
  needs a branch name, and the empty range with HEAD at or behind the base, which fails on a gate
  that refuses an empty range; its pin of the range step's condition, a push of another branch
  before, now asserts there is none, as this item decides. `test/repo-hygiene.test.js` pins both
  steps without an `if:`, and their order. Both pins fail on a `ci.yml` whose steps keep an
  `if:`. Locally, with HEAD at `origin/main`, the script and the gate's `--history --range` pass
  on the empty range `refs/remotes/origin/main..HEAD`, and both pass on this branch's own range.
- **Source:** CHORE-002; the owner's rule of 2026-12-14, CONTRIBUTING.md's "Authorship"; the
  review's findings: pull-request and dispatch runs skipped both history checks (medium), and
  white space before the colon had no case (low); its second round: a test of the ref would skip
  a branch named `Main` (low).

# CHORE-002 — review record

- **Template:** review-record v1
- **Item:** CHORE-002 — CI refuses a new commit whose message carries a `Co-authored-by:` line
- **Class:** security (the item's review class; it changes the listed paths
  `.github/workflows/ci.yml` and `test/repo-hygiene.test.js`)
- **Paths:** `.github/workflows/ci.yml`, `scripts/commit-trailers.mjs`,
  `test/commit-trailers.test.js`, `test/identifier-gate.test.js`, `test/repo-hygiene.test.js`,
  CONTRIBUTING.md
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** dd6524f5
- **Reviewed patch-id:** `6ce23155efeda9a570015f8a0199033e455c58b7`
- **Verdict:** approve

| Round | Patch-id     | Findings | Resolution |
| ----- | ------------ | -------- | ---------- |
| 1     | 0ceeb24144d2 | changes. 1 medium: the step, like the identifier gate's history range beside it, ran only on a push of a branch other than `main`, while a pull-request or dispatch run on the same commit still left a green `gate` that the audit accepts. 1 low: no test planted white space before the colon, which the script catches | both steps run on every ref but `main` (the spec says so, a Plan commit on `main`); tests for a pull request's test merge in both scripts; the white-space row |
| 2     | 9905220aef34 | approve. 2 low: GitHub compares expression strings without case, so a branch named `Main` skipped both checks and still left a green `gate`; the rebase conflicted on the status file's `touches:` line | both `if:` lines dropped (on `main` the range is empty, so both checks pass there), with the pins, the comment and CONTRIBUTING; the branch's `touches:` line kept |
| 3     | edad16febb74 | approve: no findings; the other `github.ref` comparisons only choose which jobs run, and a green `gate` still needs both checks to have passed | none |
| 4     | 6ce23155efed | approve: one review of the train's combined diff (FIX-032, CHORE-002 and FIX-020, with two Plan commits); each item's patch is the one its last round approved, the items do not interact, and the combined tree's tests pass | none |

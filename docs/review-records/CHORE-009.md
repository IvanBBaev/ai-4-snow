# CHORE-009 — review record

- **Template:** review-record v1
- **Item:** CHORE-009 — Node's per-file test limit is 300 s, and the gates' job limits fit the suite until FIX-222 and FIX-248 bring every file under 120 s
- **Class:** security (the item's review class)
- **Paths:** scripts/coverage.mjs, package.json, .github/workflows/ci.yml, .github/workflows/nightly.yml, test/repo-hygiene.test.js
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** dd27435d
- **Reviewed patch-id:** `ddd4c2a12bff535f4ee27287aa10997ed34e5609`
- **Verdict:** approve

| Round | Patch-id     | Findings                                                                                                                                                                                                                                                        | Resolution                                                                                                                                                                                   |
| ----- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | ddd4c2a12bff | None medium or higher. Low: a job that hangs runs about 10 minutes longer before it is cancelled, with the deny-list secret in its environment; the test steps run behind `test/support/no-network.mjs`. Informational: comments in some tests still say 180 s. | Accepted: only limits and their comments changed (no step, permission, action pin, secret or trigger), and the pins match the workflows. The stale comments name the guideline and are left. |

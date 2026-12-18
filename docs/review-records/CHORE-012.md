# CHORE-012 — review record

- **Template:** review-record v1
- **Item:** CHORE-012 — a Linux test leg gets 25 minutes
- **Class:** standard (the listed paths it changes in `review-paths.txt`)
- **Paths:** .github/workflows/ci.yml, test/repo-hygiene.test.js
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 197728118
- **Reviewed patch-id:** `6bcbf49de3be9a292092a39e192dad7cdbe50049`
- **Verdict:** approve

| Round | Patch-id     | Findings                                                                                                                                                                     | Resolution |
| ----- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1     | 6bcbf49de3be | none: the expression gives 25 for Ubuntu, 35 for Windows, 45 for a macOS `check` leg and 15 for a macOS `test:unit` leg; the pin matches the workflow; no other job changed | none       |

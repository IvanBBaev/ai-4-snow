# CHORE-007 — review record

- **Template:** review-record v1
- **Item:** CHORE-007 — The nightly's Linux and Windows check legs get limits that fit the `check` they run: 25 and 40 minutes
- **Class:** security (the item's review class)
- **Paths:** .github/workflows/nightly.yml, test/repo-hygiene.test.js
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** ab9123b6
- **Reviewed patch-id:** `1c05320fb59704e4e4088625f5afce62800fd62c`
- **Verdict:** approve

| Round | Patch-id     | Findings                                                                                                                               | Resolution                                                                                      |
| ----- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 1     | 1c05320fb597 | None medium or higher. Low: a leg has a little more time (Linux 15 to 25, Windows 25 to 40); the job has no write token or secret use. | Accepted: the limits fit the `check` the job runs, and the permissions and steps are unchanged. |

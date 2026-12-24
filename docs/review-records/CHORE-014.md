# CHORE-014 — review record

- **Template:** review-record v1
- **Item:** CHORE-014 — The `check` job and the nightly's Linux legs get 50 minutes
- **Class:** security (the item's review class, and the class of the listed paths it changes in `review-paths.txt`)
- **Paths:** `.github/workflows/ci.yml`, `.github/workflows/nightly.yml`, `test/repo-hygiene.test.js`, `CONTRIBUTING.md`, `docs/BACKLOG.md`, `docs/DECISIONS.md`, `docs/OPEN-QUESTIONS.md`, `docs/ROADMAP.md`, `docs/backlog/**`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 9bf97930
- **Reviewed patch-id:** `bef7810fc7b293fff21b47c820d45f2062f5cf44`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | 0f34ee13232d | changes; the two limits and their pins are right. 1 medium: FIX-319's spec said that `live.json` keeps a `false` the discover read, but discover stores none, so its test could pass without the fix. 5 low: the test job's comment in `ci.yml` still gave the nightly's Linux leg 35; CHORE-016 was said to lower the nightly's limit, which it does not touch; FIX-318 left out the complete build taken in the named one's place, and the analyzer's files; FIX-315, FIX-318 and FIX-320 had no known-issue paragraph; OD-77's marker stood after a sentence OD-79 does not change. 1 note: E19-Q4 narrows OD-51's "first refusal" | FIX-319 names the earlier wrapped `run` and its criterion starts from a stored `false`; the comment corrected; CHORE-016 lowers `ci.yml`'s limits only, and the nightly's 50 stays until its own runs say otherwise; a complete build in the named one's place counts as readable; the paragraphs and files added; the marker moved; OD-79 amends OD-51 (I4-Q3), with its pointer and marker |
| 2     | 8cde940d0f6f | approve (delta: round 1's fixes). 1 note, no change asked: FIX-318's step 1 does not say outright which rule holds where `current.txt` cannot be read and a complete build is there, which the store takes today | left to FIX-318 |
| 3     | bef7810fc7b2 | approve (rebase onto 6c7f4d90, which brought B-966 and OD-78). none: every added line is as in round 2 but the sha that `done` writes; the one removed line that differs is the label line of `docs/backlog/README.md`, which main had moved from E17 to E18 and which names E19 as before; the workflows, their pins and CONTRIBUTING.md have the same diff; OD-78 is as on main and OD-79 as reviewed, and they amend different entries and do not contradict each other | none needed |

This record also covers the plan commit before the item's (OD-79 with the specs and status files of FIX-315 to FIX-320 and CHORE-014 to CHORE-016).
Checked beyond the gate: both workflows parsed and compared with main's, where the two limits are the only values that differ (round 1; round 2
changed only comments there); three other values of the limits, each caught by its pin; the code that the filed specs name, against what they say
of it. Not covered: the run times quoted from CI, the timings of FIX-317 and the shard comparison of CHORE-016, the identifier gate's hashed
deny-list, which CI runs, Windows and Linux, and the full suite, which is the gate's.

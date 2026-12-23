# CHORE-013 — review record

- **Template:** review-record v1
- **Item:** CHORE-013 — Split slow analyzer and query tests across processes
- **Class:** standard (the item's review class; the listed paths need the record)
- **Paths:** `.github/workflows/ci.yml`, `CONTRIBUTING.md`, `docs/backlog/CHORE-013.md`, `test/analyzer/quality-escapes-linear.test.js`, `test/analyzer/quality-typo-linear.test.js`, `test/analyzer/quality.test.js`, `test/analyzer/unmodeled-class-linear-2.test.js`, `test/analyzer/unmodeled-class-linear.test.js`, `test/analyzer/unmodeled.test.js`, `test/repo-hygiene.test.js`, `test/split-parts.test.js`, `test/support/test-titles-recorder.mjs`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 250ece19
- **Reviewed patch-id:** `fc7d3db56f73655e8bbd99d2ec0247bd0c002869`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | fc7d3db56f73 | approve. 1 low: `quality.test.js` keeps the smallest margin under the 300 s limit, about 180 s on a slow runner by estimate. 2 notes: `test/split-parts.test.js` compares titles, not bodies; the item's status names its earlier part | none needed; the bodies were compared apart |

This record is for the item's second part, the splits of `unmodeled.test.js` and `quality.test.js`. Checked beyond the gate:
every moved test against its original, and eight mutants of the split, each caught. Not covered: Windows and Linux, which CI runs.

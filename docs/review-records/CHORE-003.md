# CHORE-003 — review record

- **Template:** review-record v1
- **Item:** CHORE-003 — macOS leaves the branch gates until the 0.9-internal cut (OD-71)
- **Class:** security (the item's review class; it changes the listed paths
  `.github/workflows/ci.yml`, `.github/workflows/nightly.yml`, `scripts/ci-tier.mjs` and
  `test/repo-hygiene.test.js`)
- **Paths:** `scripts/ci-tier.mjs`, `test/ci-tier.test.js`, `.github/workflows/ci.yml`,
  `.github/workflows/nightly.yml`, `test/repo-hygiene.test.js`, CONTRIBUTING.md; on the same
  branch, OD-71's entry (docs/DECISIONS.md) and the filing (docs/BACKLOG.md: CHORE-003 and B-513's
  step 7)
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 9e3764f1
- **Reviewed patch-id:** `73dbb6bc6f62f6cb711e41bfa041aba7210965ea`
- **Verdict:** approve

| Round | Patch-id     | Findings | Resolution |
| ----- | ------------ | -------- | ---------- |
| 1     | c8b62b9be3e3 | changes. 1 high: the 45-minute macOS limits rested on a false premise. GitHub fails a hosted job that no runner acquires at about 15 minutes whatever its `timeout-minutes` (jobs 151875502019 and 151571543019, a 10-minute limit included), so they keep no waiting leg alive, the comments and the Outcome stated the wrong mechanism, and B-513's step 7 would bring the blocked gates back | the comments, the tests' messages and CHORE-003's title, spec, class and Outcome state the measured mechanism; the Outcome's limit records it and its remedy, a re-run; the limits stay as the decision sets them; step 7's question went to the owner (OPEN-QUESTIONS, Q-001) |
| 2     | ba792343f0a9 | approve: no findings; the wording matches GitHub's behaviour, and the code, tests and limits are as in round 1 | none |
| 3     | bfa030900341 | approve. 2 low: the decision's recording commit still stated the old premise in its message; the decision's new bullet "re-run, not treated as a failing test" adds a rule to the owner's entry | the message is reworded; the bullet went to the owner as an open question |
| 4     | 73dbb6bc6f62 | approve: no findings. Renumbering only: the decision is OD-71, epoch E11 (E11-Q1), as OD-70 on main is the unpark; the legend names E10 and E11, and no line of OD-70 is touched | none |

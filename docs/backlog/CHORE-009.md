---
id: CHORE-009
title: Node's per-file test limit is 300 s, and the gates' job limits fit the suite until FIX-222 and FIX-248 bring every file under 120 s
status: done e0df8a0f
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends:
protection:
decisions: OD-73, OD-75, OD-77
touches: scripts/coverage.mjs, package.json, .github/workflows/ci.yml, .github/workflows/nightly.yml, test/repo-hygiene.test.js, docs/DECISIONS.md
review: security
stability: stable
spec: BACKLOG.md#chore-009--nodes-per-file-test-limit-is-300-s-and-the-gates-job-limits-fit-the-suite-until-fix-222-and-fix-248-bring-every-file-under-120-s
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-009--nodes-per-file-test-limit-is-300-s-and-the-gates-job-limits-fit-the-suite-until-fix-222-and-fix-248-bring-every-file-under-120-s)

## Class (E8-Q7)

- In the cut by OD-77 (E17-Q1): it falsifies the cut's CI line, as gates fail at random at Node's 180 s per-file limit and at the job limits.

## Outcome

- **Status:** implemented on `wp/chore-009`, stacked on e24 (`wp/plan-lead-e24`), not yet reviewed.
- **Decision:**
  - Node's per-file test limit is 300 s where it was 180 s: `scripts/coverage.mjs` (`--test-timeout=300000`, its comment and the slowest-files heading) and `package.json` (`test:unit`, `test:perf`). The 120 s guideline (`FILE_SECONDS`) and the slowest-files list stay.
  - `ci.yml`: the check job's `timeout-minutes` is 35 (was 25) and a Windows test leg 35 (was 25); a macOS `check` leg keeps 45, the other legs 15.
  - `nightly.yml`: the check job is `${{ matrix.os == 'windows-latest' && 50 || 35 }}` (was 40 and 25); `check-macos` keeps 45; the pack smoke is unchanged.
  - `test/repo-hygiene.test.js` pins the new values, with messages naming CHORE-009.
  - Data points: B-329's gate failed on `test/mask-merge-comparisons.test.js` at the 180 s limit from a commit that changes no masking; on FIX-248's gate `bypass.test.js` hit it too, the coverage step took 22.5 of 25 minutes and a Windows test leg was cancelled at 25.
  - `docs/DECISIONS.md` is untouched (frozen); OD-77's E17-Q3 line is amended in e24.
- **Checked:** `test/repo-hygiene.test.js`, `test/ci-tier.test.js`, `test/backlog.test.js`, `test/retired-claims.test.js` and `test/register-form.test.js` pass. The change is limits only: no step, permission, action or secret changes.

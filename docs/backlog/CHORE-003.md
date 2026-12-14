---
id: CHORE-003
title: "macOS leaves the branch gates until the 0.9-internal cut (OD-71)"
status: done 9e3764f1
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends: OD-71
protection:
decisions: OD-71
touches: scripts/ci-tier.mjs, test/ci-tier.test.js, .github/workflows/ci.yml, .github/workflows/nightly.yml, test/repo-hygiene.test.js, CONTRIBUTING.md
review: security
stability: stable
spec: BACKLOG.md#chore-003--macos-leaves-the-branch-gates-until-the-09-internal-cut-od-71
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-003--macos-leaves-the-branch-gates-until-the-09-internal-cut-od-71)

## Class (E8-Q7)

- In the cut: it falsifies a line of the cut list otherwise. A branch gate whose macOS leg no runner acquires fails with no failing test, so the platform items could not land with a green gate.

## Outcome

- **Status:** in effect once it lands; OD-71 lapses at the cut (B-513, step 7).
- **Decision:** `BRANCH_MACOS = false` in `scripts/ci-tier.mjs`, citing OD-71. `legs()` takes
  `macos` (default: the constant) and leaves the macOS platform leg out while it is false; the
  full tier is unchanged. `ci.yml`'s test job: `timeout-minutes: ${{ matrix.os == 'macos-latest'
  && 45 || 15 }}`, the limit OD-71 sets. `nightly.yml`: a second schedule, `'17 */4 * * *'`,
  beside `'17 3 * * *'`; the `fresh` job still skips a SHA a nightly run passed. `check-macos` in
  the nightly gets the same 45 minutes. CONTRIBUTING's CI section has the temporary rule.
- **Tests:** `test/ci-tier.test.js`: with the constant off a platform path adds Windows 22.13.0
  and no macOS leg; with it on, the leg returns; the full tier runs macOS on every Node version;
  the platform cases follow the constant. `test/repo-hygiene.test.js`: the 4-hourly schedule
  exists exactly while the constant is off; the test job's limit; `check-macos`'s 45 minutes.
- **Limit:** until the cut no branch runs macOS, so a macOS-only failure first shows in the
  nightly on `main`, where OD-71 makes it a P1 FIX. The 45-minute limits keep no waiting leg
  alive: the review found on GitHub's records that a hosted job no runner acquires fails at about
  15 minutes ("not acquired … after multiple attempts") whatever its `timeout-minutes` (jobs
  151875502019 and 151571543019, a 10-minute limit included). Such a failure is not a test's: the
  next 4-hourly nightly runs the SHA again, and a branch leg needs a re-run. Taking macOS off the
  branch gates is what lets the platform items land; restoring it at the cut (B-513, step 7) brings
  the waits back unless the owner decides otherwise.

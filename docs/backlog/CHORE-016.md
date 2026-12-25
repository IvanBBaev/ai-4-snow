---
id: CHORE-016
title: The coverage run in three shards and each test leg in two, one job that holds every threshold
status: done 424ca38c
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 1
depends: CHORE-014, CHORE-015, FIX-160
protection:
decisions: OD-77, OD-79
touches: .github/workflows/ci.yml, scripts/ci-shards.mjs, scripts/coverage.mjs, scripts/coverage-ratchet.mjs, scripts/coverage-replay.mjs, scripts/test-file-times.mjs, scripts/ci-tier.mjs, scripts/ci-paths.json, scripts/backlog.mjs, package.json, docs/review-records/review-paths.txt, test/ci-shards.test.js, test/ci-tier.test.js, test/repo-hygiene.test.js, test/identifier-gate.test.js, test/review-gate.test.js, test/coverage.test.js, test/backlog.test.js, CONTRIBUTING.md
review: security
stability: stable
spec: BACKLOG.md#chore-016--the-coverage-run-in-three-shards-and-each-test-leg-in-two-one-job-that-holds-every-threshold
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-016--the-coverage-run-in-three-shards-and-each-test-leg-in-two-one-job-that-holds-every-threshold)

## Class (E8-Q7)

- Not in the cut: the pace of landing, not what a gate checks.

## Outcome

- **Status:** built and shown on a developer's machine; the times over 20 gates, and with them the limits, are CHORE-018's.
- **The jobs:** `plan` → `check` (typecheck, lint, format, build, the perf tests on the full tier, both history checks, the
  signature audit), `coverage` ×3 → `coverage-merge`, `test` (each Windows and Linux leg ×2), `review`; `check` → `pack-smoke`;
  `gate` needs them all. `coverage` and `coverage-merge` run on every tier, as the coverage run did in `check`.
- **One place for the numbers:** `scripts/ci-shards.mjs` holds 3 and 2. The plan makes the matrices from them and the merge
  asks for as many reports.
- **How the shards join, with the ratchet (B-130):** each shard keeps the V8 coverage of all its processes, cut to the compiled
  code. In the merge Node's own test runner gets all of it and writes one report, and that goes through the same `gate()` of
  `scripts/coverage.mjs` as a whole run's: the thresholds, "loaded by no test" and the ratchet. The floors file is unchanged.
  - Joining the shards' lcov reports was tried first and does not hold the ratchet, as Node numbers
    the branches of each report on its own. On Node 22.13.0 the overall branches fell from 94.23 % to 91.94 %, and 44 files failed
    the ratchet where the whole run had one.
  - A shard's coverage is up to 291 MB, 39 MB compressed, so its artifact is kept for one day. The merge itself took 13 s.
  - The ratchet passes over every leg but Linux with the floor's Node, so in CI the merge fails on another leg. It has every commit,
    for the list of the files the branch changes.
  - The line that `coverage-ratchet.mjs --update` takes is now in the `coverage-merge` job's log.
- **What could make a sharded gate green on less, and what stops it:**

  | Case | What stops it |
  | --- | --- |
  | A shard failed, cancelled, timed out or skipped | the merge runs only after `coverage` succeeded, and `gateVerdict` fails on any result but success |
  | A job that the gate's `needs` no longer names | `gateVerdict` has its own list of jobs (`GATED`); a pin |
  | A report missing, empty, cut short or without its record | the upload fails on no file; the merge compares the coverage's bytes and hash with its record, written last |
  | A report of another commit, workflow run, Node version or build | the record holds them, and the merge compares them with its own |
  | A failed shard run again alone, or every job run again | one artifact name per shard, overwritten; an earlier attempt's report of the same run is of the same commit |
  | One number given twice, or a matrix of two shards | the merge finds a report missing, or one of another number |
  | A test file in no shard, in two, or not run | each shard compares the files the runner reported with its share; the merge counts them over all shards |
  | A shard with no file, which the runner itself passes | the same comparison |
  | `--test-shard` after the glob, which Node takes for a file and then runs everything | the order in the scripts; the same comparison |
  | A shard started outside npm, where `test/pack.test.js` skips itself | the shard refuses to run |
  | PowerShell, which takes npm's `--` | the number goes through `TEST_SHARD`; without it a shard ends with 2 |
  | `TEST_SHARD` left in a developer's shell | only the two shard scripts read it; `npm run check` is whole, by a test |
  | A source loaded, or a line or branch hit, in one shard only | Node reads the coverage of every process, as after one run |
  | The ratchet left out: a shard judged alone, or a merge on another leg | no shard judges; in CI the merge refuses another leg; pins of the runner, the Node version and the history |
  | The docs tier | `coverage` and the merge are not among the jobs that the plan may leave out |
  | A push to `main` of a checked commit, a claim | the plan is skipped, and each new job asks for its result, as the others do |
  | A fork's pull request | no new secret, token or permission: the artifacts are the run's own. It fails for want of the deny-list, as before |

- **Not compared in the merge:** the shards of a test leg. Each compares its own files, and that the plan gives each leg every
  number once is a test of the plan, not a check of the run.
- **Whole on purpose:** the full tier's `test` legs, as the nightly's: they run `npm run check`, whose thresholds need every
  file of the leg. A macOS `test:unit` leg too (OD-71 keeps it off the branch gates).
- **Changed on the way:**
  - `pack-smoke` still waits for `check`, which no longer holds the tests, so it may run beside a failing test. The gate needs both.
  - `check` builds, since the perf tests and the identifier gate's range read `build/`, which `test:coverage` left before.
  - The test legs keep their shallow clone: the history tests skip there, as before, and run in a coverage shard.
- **Assertions changed:** the pins of the `check` job's steps, of the legs' script and of the gate's jobs now state the new graph, the
  verdict's table holds the new jobs, and the shallow clone's note names the coverage shards.
- **The comparison:** macOS, at most three test processes, a loaded machine, this item's code before this text was finished.

  | Node 22.13.0 | Whole run | Three shards, merged |
  | --- | --- | --- |
  | Lines hit of 124,454 | 122,223 (98.21 %) | 122,215 (98.20 %) |
  | Branches hit | 67,184 of 71,293 (94.23 %) | 67,179 of 71,291 (94.23 %) |
  | Processes with coverage of the build | 1,228 | 544 + 443 + 241 = 1,228 |
  | Sources loaded by no test | 0 | 0 |
  | Ratchet, judged as on its leg, no file changed | `src/fs/append.ts` | `src/fs/append.ts` |
  | Time | 1,070 s | 384, 412 and 518 s, then 13 s |

  - The ratchet's one failure is this machine's: the records are of Linux, and the ratchet does not run here.
  - The two reports are not the same line for line: 17 of 258 files differ, most by under one branch point and
    `src/knowledge/pages/overview.ts` by three. Node's result depends on the order in which it reads the processes. The whole run's
    own coverage in six other orders gave 122,212 to 122,225 lines hit, the shards' gave 122,202 to 122,224, and the ratchet
    found the same one file in all twelve.
  - **A limit that was there before:** by that order alone one file's branches move by up to 3.1 points, whole or in shards. The ratchet
    allows 2 below a record, so it can now and then fail a file that did not get worse. The spread was as wide in shards as whole;
    this item does not mend it.
  - Lines 247 to 250 of `build/analyzer/helper-runs.js` are hit in the whole run's report and not in the merged one, on both versions.
    No process of either ran them, by their own coverage: the hit is an artefact of Node's joining, not a line the merge lost.
  - Node 24.15.0, the same way: lines 122,569 (98.49 %) whole and 122,557 (98.48 %) merged, branches 94.28 % and 94.30 %, 17 files
    that differ, no source unloaded, the same one ratchet failure; 845 s whole, 320, 308 and 315 s in shards, 14 s for the merge.
- **Tests:** `test/ci-shards.test.js` runs the scripts in small projects: the shares against the runner's own, the merge against a
  whole run, a replay that breaks off, the ratchet on the merged result, and 21 ways to damage a report. The hygiene test pins the
  whole `strategy:` of each job with a matrix. 42 mutations of the scripts, the plan and the workflow each failed a test, and so
  did the two that the review found: an `exclude` of one shard, and a merge that ignores its replay's exit code.
- **Only CI can show:**
  - The third criterion, which is open: the median gate over 20 runs against the 20 before. CHORE-018 measures it, and takes the
    shards down to two if it is not shorter.
  - The limits, step 7, also CHORE-018's: `check` and each coverage shard keep 50 minutes, a test shard its leg's 50 or 35, the merge has 15.
  - The two artifact actions, which were pinned from their release tags and not run, a re-run of one shard, and the shards on Windows.

---
id: CHORE-019
title: The coverage gate gives the same figures for the same code: a line or a branch is covered when any process ran it
status: done 9b9200b8
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 1
depends: CHORE-016
protection:
decisions: OD-38
touches: scripts/coverage-join.mjs, scripts/coverage-replay.mjs, scripts/coverage.mjs, scripts/coverage-lines.mjs, docs/review-records/review-paths.txt, test/coverage-join.test.js, test/ci-shards.test.js, test/coverage.test.js, test/review-gate.test.js, test/cli/perf-allow.test.js, test/cli/one-build.test.js, scripts/coverage-floors.json, CONTRIBUTING.md
review: contract
stability: stable
spec: BACKLOG.md#chore-019--the-coverage-gate-gives-the-same-figures-for-the-same-code-a-line-or-a-branch-is-covered-when-any-process-ran-it
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-019--the-coverage-gate-gives-the-same-figures-for-the-same-code-a-line-or-a-branch-is-covered-when-any-process-ran-it)

## Class (E8-Q7)

- Not in the cut: it changes what the gate measures, not the product.

## Outcome

- **Status:** built, and the records corrected and checked against a Linux run. All four acceptance criteria are met.
- **The mechanism**, in `lib/internal/test_runner/coverage.js` of Node 22.13.0. `getCoverageFromDirectory` reads the files as `opendir` lists
  them and joins each to the ones before. `mergeCoverageRanges` keeps an unrun range only when it equals one of the other side, holds it
  or lies in it. Two that overlap are both dropped, with the part that neither process ran, and an unrun range that the other side ran
  as a whole is not compared with the unrun ranges inside it. Code without an unrun range counts as covered, so what one step loses
  no later file brings back. A small unrun range that comes first survives; the same range that comes last finds nothing to compare with.
- **The reproduction:** three processes call one function of 13 lines as `(1, 1, 0)`, `(0, 0, 0)` and `(1, 0, 0)`; none runs lines 7 to 9.
  Node 22.13.0 itself says 100 % of the lines and branches in two of the six orders, and 76.92 % and 66.67 % in the other four. Their
  ranges are the first case of `test/coverage-join.test.js`.
- **It is more than the order:** with two processes whose unrun ranges overlap Node loses the unrun part in every order. So most of
  its figures are too high always, and the order only moves some of them.
- **What explains the four gates:** one whole run of this branch's code on macOS with Node 22.13.0, 1,231 processes, read in 600 orders:

  | File | Record | Node, by the order | Right |
  | --- | --- | --- | --- |
  | `src/analyzer/index.ts`, branches | 97.1 | 97.22 in 587, 95.89 in 13 | 95.89 (70 of 73) |
  | `src/knowledge/row-index.ts`, lines | 95.48 | 95.08 in 413, 94.42 in 187 | 94.42 (288 of 305) |
  | `src/knowledge/row-index.ts`, branches | 76.85 | 76.00 in 413, 75.24 in 187 | 72.38 (76 of 105) |

  - `index.ts`: the order alone. The gate that failed had the right figure.
  - `row-index.ts`: the order and FIX-318 together. FIX-318 took about 28 lines out of the compiled file, most of them covered. By
    calculation from the record, not by a measurement of the older file, neither that nor the worse order alone passes the allowed point.
  - The failing figures are the ones of the gates to the hundredth. The gates' own coverage was not read.
- **The join:** `scripts/coverage-join.mjs`, called by the one replay that writes the report. A whole run now makes that second report too;
  before, it took Node's own. A range that some process ran is a covered branch, as in Node's joining; code that no process ran is an
  uncovered branch for each part that lies in one unrun range of every process. `history.js?process=2` counts with `history.js`.
- **Checked against a count of its own:** over the 1,231 processes, each of the 22,980,322 characters of the 16,511 functions is unrun in the join
  exactly when no process ran it, and each of the 195,724 lines is hit exactly when Node, given one process alone, hits it for some
  process. The report was the same, byte for byte, for three orders of the files with them. It takes 6 s and 300 MB.
- **The figures over `src/`**, the same run, before the tests of step 4: lines 98.24 to 98.26 % by the order before, 97.88 % now; branches 94.43 to 94.45 % before, 91.97 % now.
  Both stay over the 95 and 85 of the ratchet, and the four files of B-102 over their 90.
- **The records: why they changed.** They held Node's figures, which are too high in every order, so 133 of 259 files were below theirs, few of them
  for a real loss. The lead decided, on the owner's instruction of 2026-12-24, that they are corrected here; the owner may overrule it. The allowances (1 and 2 points) and the thresholds stay. A plain `--calibrate` would
  also have accepted every real loss since the records were set, so the older trees were measured again.
- **The records: how.** Four whole runs on macOS with Node 22.13.0, no test failed, all read with this item's join:
  - The records had three sources: the calibration on ab01bbd7, the raise from the run of d750fcba's code (`--update` keeps the higher value, so a loss
    between those two could hide), and FIX-315's one record, `own-values.ts`, of which nothing was removed since. The first two trees ran once each.
  - This branch's code ran twice, to tell a loss from chance. Three figures differed between the two runs, by one branch each, where timing decides what runs:
    `src/history-clean.ts`, `src/lock.ts` and `src/knowledge/row-index.ts`. The last has a test now that does not depend on it.
  - A file lost coverage when its share fell and it has more unrun lines or branches than the older tree. Its record is the older tree's right figure, the higher
    of the two trees. Every other record is the right present figure. Both were macOS figures first; the Linux run below replaced the present ones.
- **Files that really lost coverage since their record**, all within the allowance; "now" is the Linux run, the last column the macOS runs:

  | File | Record: the older tree | Now | What is not run |
  | --- | --- | --- | --- |
  | `src/analyzer/fallback.ts` | lines 98.52, branches 92.11 | 98.46, 92.05 | 6 lines and 4 branches more; the source is unchanged, the tests changed |
  | `src/analyzer/policy/prerun.ts` | branches 99.53 | 98.95 | 2 more, with 69 new branches |
  | `src/analyzer/rules/frame.ts` | branches 84.07 | 83.96 | 1 more |
  | `src/analyzer/rules/perf.ts` | branches 95.03 | 94.93 | 3 more, with 43 new branches |
  | `src/analyzer/rules/write.ts` | branches 93.23 | 93.18 | 1 more, with 13 new branches |
  | `src/kinds/index.ts` | branches 100 | 99.45 | 3 of 551; the older file had 2 branches |
  | `src/never/index.ts` | lines 99.7 | 99.39 | 4 lines more, lost before d750fcba; `--update` hid it |

  - `src/analyzer/index.ts` and `src/analyzer/verdict.ts` had lost some too: the option `perfAllow` ran in the bundle only. A test of the modules runs it now, and
    both are over their older figures.
  - `src/history.ts` ran two lines fewer on macOS than the older tree (97.69 against 97.78). With the source of today it has 97.92 on Linux, over the older
    figure, so it has its present one.
  - In nine files the share fell by up to 0.6 points with no more unrun code than before, as covered code left them. They have their present figures.
  - `src/keys.ts` ran two branches more in one of the four runs only, where another process removes a temporary file first: chance, not a loss.
- **The records: Linux.** The `coverage-measured` line of a `coverage-merge` job on Linux with Node 22.13.0 (run 51843327918, on 9d31980d, whose code and tests are this
  commit's): lines 97.91 %, branches 92.06 % over `src/`. The macOS figures held: 222 of the 260 files had their record to the hundredth. Of the rest:
  - 24 have a higher figure on Linux, 20 of them files that changed since the macOS runs. `--update` raised them, and gave `src/knowledge/regular.ts`, which is
    new, its record.
  - `src/config.ts`, `src/doctor.ts`, `src/keys.ts`, `src/local-file.ts` and `src/lock.ts` had kept their old records until this run, as Node's own joining on macOS did not
    give those. They have the Linux figures now. `keys.ts` rose; the gate had failed on `config.ts` alone. Compared on macOS, none of the five fell (`keys.ts`: chance, as above):

    | File | Older trees, macOS | Measured present, macOS | Linux |
    | --- | --- | --- | --- |
    | `src/config.ts` | 99.52 / 92.22 | 99.54 / 92.5 | 99.39 / 91.3 |
    | `src/doctor.ts` | 98.55 / 93.42 | 98.55 / 93.44 | 98.36 / 93.28 |
    | `src/keys.ts` | 94.56 / 88.58 | 94.2 / 87.67 | 95.86 / 92.46 |
    | `src/local-file.ts` | 98.61 / 93.81 | 98.61 / 93.81 | 98.61 / 93.35 |
    | `src/lock.ts` | 94.85 / 89.83 | 94.85 / 90.23 | 95.44 / 90.78 |

  - No macOS figure was carried over to Linux, as only a fallen file would need that. In `config.ts`, `doctor.ts` and `local-file.ts` the unrun lines and branches are as many
    in the older trees as in the present one, and their source is the same in the Linux run. What Linux has less, up to two lines and three branches a file, is
    taken for the difference between the systems; which code it is was not looked up.
  - `keys.ts` and `lock.ts` changed after the macOS runs (FIX-322). `lock.ts` has 30 unrun lines and 28 unrun branches on Linux, no more than the older trees on macOS (32 and 30).
    The older trees did not run on Linux, so a loss of a line or two there would not show.
  - Two records were a hair over Linux for no loss, and have its figure. `src/analyzer/params-trust.ts`, lines 98.83 → 98.78: 4 unrun lines as before, in a file that is 15 lines
    shorter. `src/analyzer/rules/kb.ts`, branches 94.9 → 94.86: the older tree's figure too; one branch ran in the present macOS runs only.
  - So 253 records are the figures of that line, and the seven files of the table above are over it, by 0.05 to 0.58 points, as step 4 asks. With these records the
    ratchet passes on that run, also when every file counts as changed.
- **The records of B-123's files.** B-123 split the command modules and the checks of doctor while this item was in review. It gave its 50 files (48 new ones,
  `src/cli.ts` and `src/doctor.ts`) their records with `--update`, by Node's own joining, and calibrated nothing. They were measured again with the join, on Linux with Node
  22.13.0 (run 51853900930, on 3253f64a: B-972's main with this item's code, and the records of B-123 as they were): lines 97.92 %, branches 92.08 % over `src/`.
  - 32 of the 50 have the same figure, and the other 18 have the measured one now. No loss can hide in that: B-123's figures and these are of the same source.
  - Of the 258 older files 245 have their record to the hundredth. Seven are those of the table above. `src/config.ts`, `src/history.ts`, `src/http.ts`,
    `src/lock.ts` and `src/story/capture-names.ts` are over theirs and were raised, as `--update` does. `src/stores.ts` has 91.91 % of its branches against
    91.93 and keeps its record: 33 branches are unrun as before, and one that ran is no longer listed.
  - The gate passed on that run also with B-123's records, as no file of the branch counted as changed; with these it passes when every file does.
- **A later `--calibrate`** must run with this join, and rewrites every record: the seven files above are compared by hand first.
- **What reopens the decision:** a file that a branch did not change and whose figure in a later
  `coverage-measured` line differs from its record by more than chance (a branch or two); a file whose
  figures differ between two runs of one commit by more than its allowance; another floor version of Node, whose V8 may list other ranges.
- **Cost:** a whole run keeps the coverage files of its processes in the system's temporary folder until its end, as a shard did already.
  They are 4.3 GB here, twice that while Node copies them.
- **Tests:** 24 mutations of the join, the replay, the whole run and the review path each failed a test. Five passed at first and have a
  case now, among them a whole run that ignores a failed test or a replay that broke off.
  Six more came from the review and have one too: a whole run that judges Node's own report, functions of one name joined into one, a range that
  starts or ends with the unrun range around it, and a collection or a replay that passes over what it cannot read.
- **Tests of the records:** the report of each of six orders gives `--update` the same figures (`test/ci-shards.test.js`); it fails without the join. No test pinned a
  record or the number of files.
- **Assertions changed:** none. The projects of `test/coverage.test.js` damage the report from the gate's own process now, since a
  whole run writes two.
- **Every record that changed**, that of `main` at 6b458df0 → new; "now" is the present Linux figure of a file that lost coverage:

  | File | Lines | Branches |
  | --- | --- | --- |
  | `src/agent-install.ts` | 95.27 → 94.76 | 89.7 → 88.4 |
  | `src/analyzer/api.ts` | 99.87 | 98.82 → 97.94 |
  | `src/analyzer/ast.ts` | 99.66 | 97.94 → 97.27 |
  | `src/analyzer/attempts.ts` | 100 | 97.61 → 95.34 |
  | `src/analyzer/encoded-query.ts` | 98.53 | 98.69 → 97.42 |
  | `src/analyzer/fallback.ts` | 98.98 → 98.52 (now 98.46) | 95.66 → 92.11 (now 92.05) |
  | `src/analyzer/helper-alias.ts` | 99.46 | 97.04 → 96.33 |
  | `src/analyzer/helper-runs.ts` | 99.39 → 98.17 | 97.54 → 92.99 |
  | `src/analyzer/index.ts` | 100 | 97.1 → 97.29 |
  | `src/analyzer/invocations.ts` | 95.87 → 95.69 | 91.88 → 90.19 |
  | `src/analyzer/never-text.ts` | 98.51 | 92.63 → 90.46 |
  | `src/analyzer/params-trust.ts` | 98.54 → 98.78 | 93.75 → 92.16 |
  | `src/analyzer/parse.ts` | 100 | 100 → 87.5 |
  | `src/analyzer/query-body.ts` | 99.26 → 99.04 | 95.95 → 94.88 |
  | `src/analyzer/reach.ts` | 98.77 → 98.1 | 97.53 → 94.38 |
  | `src/analyzer/record-escapes.ts` | 97.95 → 97.44 | 94.47 → 91.59 |
  | `src/analyzer/rules/assigned.ts` | 99.43 | 96.52 → 91.73 |
  | `src/analyzer/rules/condition-names.ts` | 98.89 → 98.5 | 90.83 → 87.98 |
  | `src/analyzer/rules/conditions.ts` | 97.62 → 97.5 | 92.85 → 90.65 |
  | `src/analyzer/rules/correctness.ts` | 99.43 | 96.56 → 94.81 |
  | `src/analyzer/rules/dangerous.ts` | 100 → 99.82 | 97.68 → 95.39 |
  | `src/analyzer/rules/data.ts` | 100 | 97.1 → 96.63 |
  | `src/analyzer/rules/es.ts` | 99.05 → 97.69 | 95.36 → 93.9 |
  | `src/analyzer/rules/frame.ts` | 93.52 → 93.33 | 88.52 → 84.07 (now 83.96) |
  | `src/analyzer/rules/handed-values.ts` | 94.27 → 97.79 | 84.07 → 83.33 |
  | `src/analyzer/rules/held-lists.ts` | 94.02 → 92.03 | 93.58 → 87.42 |
  | `src/analyzer/rules/hidden.ts` | 98.33 → 98 | 96.37 → 94.46 |
  | `src/analyzer/rules/kb.ts` | 99.89 | 96.75 → 94.86 |
  | `src/analyzer/rules/key-management.ts` | 100 | 97.88 → 94.87 |
  | `src/analyzer/rules/multiple-class.ts` | 95.15 | 91.95 → 91 |
  | `src/analyzer/rules/namespaces.ts` | 97.39 | 87.47 → 85.94 |
  | `src/analyzer/rules/negated-text.ts` | 96.72 → 95.4 | 74.03 → 68.02 |
  | `src/analyzer/rules/never.ts` | 99.25 → 98.85 | 96.03 → 93.5 |
  | `src/analyzer/rules/own-calls.ts` | 100 | 98.06 → 97.15 |
  | `src/analyzer/rules/perf.ts` | 99.41 → 98.9 | 96.75 → 95.03 (now 94.93) |
  | `src/analyzer/rules/points-to.ts` | 95.98 → 94.52 | 87.36 → 84.83 |
  | `src/analyzer/rules/property-rows.ts` | 99.08 → 98.75 | 91.94 → 89.63 |
  | `src/analyzer/rules/query-script.ts` | 98.52 → 97.77 | 93.35 → 89.87 |
  | `src/analyzer/rules/record-flow.ts` | 94.92 | 91.02 → 89.87 |
  | `src/analyzer/rules/records.ts` | 99.71 | 97.83 → 97.37 |
  | `src/analyzer/rules/runs.ts` | 100 | 97.53 → 97.51 |
  | `src/analyzer/rules/script-writes.ts` | 100 | 94.47 → 92.43 |
  | `src/analyzer/rules/targets.ts` | 100 | 97.05 → 94.32 |
  | `src/analyzer/rules/trailer.ts` | 100 | 97.7 → 95.5 |
  | `src/analyzer/rules/unmodeled.ts` | 96.85 → 95.9 | 91.53 → 87.8 |
  | `src/analyzer/rules/unresolved-table.ts` | 97.98 → 97.26 | 96.56 → 94.75 |
  | `src/analyzer/rules/write.ts` | 100 → 99.47 | 97.61 → 93.23 (now 93.18) |
  | `src/analyzer/scan-class-object.ts` | 99.64 | 98.46 → 98.45 |
  | `src/analyzer/scan-key-management.ts` | 98.96 | 96.29 → 94.54 |
  | `src/analyzer/scan-loads.ts` | 100 | 100 → 97.54 |
  | `src/analyzer/scan-names.ts` | 100 → 99.8 | 99.16 → 97.01 |
  | `src/analyzer/scan-reference-writes.ts` | 97.97 | 97.64 → 95.4 |
  | `src/analyzer/scan-text.ts` | 100 | 99.38 → 96.98 |
  | `src/analyzer/scan-unmodeled.ts` | 98.54 → 97.86 | 94.98 → 91.06 |
  | `src/analyzer/scan-windows.ts` | 100 | 97.7 → 95.7 |
  | `src/analyzer/scope.ts` | 99.32 → 99.44 | 98.07 → 98.5 |
  | `src/analyzer/spelled.ts` | 100 → 98.69 | 98.25 → 96.57 |
  | `src/analyzer/suppress.ts` | 100 | 100 → 96.55 |
  | `src/analyzer/text-fold.ts` | 95.43 | 83.33 → 76.02 |
  | `src/analyzer/value-growth.ts` | 98.83 → 98.4 | 93.4 → 91.83 |
  | `src/analyzer/values.ts` | 99.87 | 98.09 → 97.78 |
  | `src/analyzer/verdict.ts` | 100 | 98.27 → 96.96 |
  | `src/analyzer/walk.ts` | 98.53 | 92.7 → 90.34 |
  | `src/approval/cli.ts` | 100 | 90 → 90.24 |
  | `src/approval/key-file.ts` | 96.55 → 97.12 | 78.14 → 76.58 |
  | `src/bin.ts` | 93.78 | 71.79 → 70 |
  | `src/class-record.ts` | 99.56 | 94.94 → 94 |
  | `src/cli.ts` | 99.22 → 98.52 | 96.68 → 96.05 |
  | `src/cli/context.ts` | 100 | 100 → 83.33 |
  | `src/cli/exit.ts` | 100 | 96.72 → 95.16 |
  | `src/cli/journal.ts` | 96.71 → 96.72 | 92.18 → 86.76 |
  | `src/cli/judge.ts` | 99.19 → 99.2 | 97.56 → 96.21 |
  | `src/cli/knowledge.ts` | 98 → 97.72 | 93.02 → 92.68 |
  | `src/cli/target.ts` | 100 | 98.96 → 96.96 |
  | `src/commands/doctor.ts` | 100 → 97.56 | 97.82 → 93.75 |
  | `src/commands/history.ts` | 98.66 | 85.33 → 84.21 |
  | `src/commands/kb.ts` | 100 → 99.42 | 97.56 → 94.33 |
  | `src/commands/probe.ts` | 100 | 97.91 → 92.15 |
  | `src/commands/run.ts` | 99.59 | 96.94 → 94.45 |
  | `src/config.ts` | 99.69 → 99.54 | 94.46 → 91.69 |
  | `src/doctor/ca.ts` | 100 | 98.38 → 96.82 |
  | `src/doctor/check.ts` | 100 | 93.87 → 92 |
  | `src/doctor/knowledge.ts` | 95.69 → 95.74 | 87.27 → 85.71 |
  | `src/doctor/profile.ts` | 100 | 95.83 → 92 |
  | `src/doctor/proxy.ts` | 100 | 100 → 95.83 |
  | `src/doctor/skill.ts` | 99.06 → 97.67 | 94.11 → 92.3 |
  | `src/errors.ts` | 100 | 96.87 → 93.93 |
  | `src/flags/add.ts` | 99.67 | 97.79 → 95.38 |
  | `src/flags/approve.ts` | 100 → 99.26 | 94.95 → 94.16 |
  | `src/flags/build.ts` | 100 | 98.46 → 99.39 |
  | `src/flags/out.ts` | 98.71 → 98.07 | 95.58 → 91.54 |
  | `src/flags/timeout.ts` | 97.93 → 97.29 | 89.59 → 87.63 |
  | `src/flags/write-ahead.ts` | 98.22 | 97.22 → 93.33 |
  | `src/fs/append.ts` | 100 → 96.82 | 100 → 88.88 |
  | `src/fs/atomic.ts` | 97.12 → 92.8 | 95.12 → 88.88 |
  | `src/fs/dirs.ts` | 100 → 97.1 | 89.28 → 86.2 |
  | `src/history-view.ts` | 97.22 | 96.15 → 93.75 |
  | `src/history.ts` | 97.96 → 97.92 | 94.64 → 94.42 |
  | `src/http.ts` | 98.76 → 98.35 | 92.1 → 90.51 |
  | `src/identity.ts` | 100 → 94.11 | 95.65 → 88 |
  | `src/invocation.ts` | 100 | 100 → 97.43 |
  | `src/keys.ts` | 94.92 → 95.86 | 91.07 → 92.46 |
  | `src/knowledge/capabilities.ts` | 98.03 → 98.05 | 91.22 |
  | `src/knowledge/content.ts` | 99.33 → 99.34 | 93.44 → 91.93 |
  | `src/knowledge/discover.ts` | 98.62 → 98.65 | 94.21 → 92.15 |
  | `src/knowledge/extract.ts` | 99.89 | 97.5 → 97.4 |
  | `src/knowledge/find.ts` | 95.06 | 80.58 → 76.85 |
  | `src/knowledge/grep.ts` | 100 | 83.33 → 79.54 |
  | `src/knowledge/identity.ts` | 99.22 → 99.68 | 96.1 → 98.16 |
  | `src/knowledge/index-db.ts` | 28.45 → 28.62 | 53.84 |
  | `src/knowledge/pages/cache.ts` | 94.57 → 93.23 | 84.61 → 82.93 |
  | `src/knowledge/pages/core.ts` | 98.54 → 99.42 | 84.76 → 85.57 |
  | `src/knowledge/pages/diagram-views.ts` | 97 | 76.53 → 75 |
  | `src/knowledge/pages/entry-model.ts` | 98.61 | 84.4 → 80.1 |
  | `src/knowledge/pages/entry.ts` | 96.42 → 95.72 | 90.26 → 89.47 |
  | `src/knowledge/pages/flow.ts` | 100 | 50 → 48.57 |
  | `src/knowledge/pages/glossary.ts` | 100 | 74.46 → 72.91 |
  | `src/knowledge/pages/integration.ts` | 96.8 | 64.28 → 63.15 |
  | `src/knowledge/pages/logic.ts` | 98.41 → 97.35 | 80 → 74.41 |
  | `src/knowledge/pages/mermaid-erd.ts` | 95.98 | 83.53 → 81.52 |
  | `src/knowledge/pages/mermaid-tree.ts` | 96.66 | 93.1 → 90 |
  | `src/knowledge/pages/object-cache.ts` | 96.72 | 84.44 → 81.72 |
  | `src/knowledge/pages/objects.ts` | 100 | 84.72 → 80.26 |
  | `src/knowledge/pages/overview.ts` | 100 | 89.65 → 86.66 |
  | `src/knowledge/pages/policies.ts` | 100 | 79.41 → 78.03 |
  | `src/knowledge/pages/process.ts` | 100 | 76 → 73.78 |
  | `src/knowledge/pages/scope.ts` | 99.13 | 76.47 → 75.83 |
  | `src/knowledge/pages/table.ts` | 100 | 86.44 → 83.33 |
  | `src/knowledge/regular.ts` | new: 100 | new: 88.88 |
  | `src/knowledge/replaced.ts` | 97.5 | 95.45 → 93.33 |
  | `src/knowledge/row-index.ts` | 95.48 → 96.07 | 76.85 → 73.83 |
  | `src/knowledge/schema.ts` | 100 | 75.33 → 74.02 |
  | `src/knowledge/staging.ts` | 99.19 → 98.84 | 94.35 → 94.03 |
  | `src/knowledge/store.ts` | 96.7 → 96.51 | 84.26 → 81.48 |
  | `src/knowledge/view.ts` | 99.24 | 86.48 → 85.17 |
  | `src/local-file.ts` | 98.61 | 94.05 → 93.35 |
  | `src/lock.ts` | 95.49 → 95.44 | 91.72 → 90.81 |
  | `src/mandate.ts` | 100 | 94.82 → 94.01 |
  | `src/mask/broken.ts` | 100 | 99.61 → 98.47 |
  | `src/mask/code.ts` | 96.51 | 90.27 → 90.02 |
  | `src/mask/connection.ts` | 100 → 99.11 | 100 → 96.42 |
  | `src/mask/text.ts` | 99.65 → 99.48 | 98.9 → 98.24 |
  | `src/never/index.ts` | 99.7 (now 99.39) | 97.78 → 97.61 |
  | `src/output.ts` | 94.84 | 91.53 → 90.83 |
  | `src/policy.ts` | 100 | 99.43 → 98.32 |
  | `src/protocol.ts` | 99.5 | 93.98 → 92.23 |
  | `src/redact.ts` | 97.92 | 95.65 → 90.58 |
  | `src/runner.ts` | 99.5 | 97.89 → 96.54 |
  | `src/script-input.ts` | 96.63 | 89.89 → 83.96 |
  | `src/store/cas.ts` | 96.96 → 95.45 | 88.67 → 85.45 |
  | `src/store/spill.ts` | 100 → 96.19 | 84.21 → 82.05 |
  | `src/stores.ts` | 98.21 → 97.93 | 93.76 → 91.93 |
  | `src/story/capture-names.ts` | 100 | 93.78 → 95.4 |
  | `src/story/card.ts` | 100 | 92.62 → 92.2 |
  | `src/story/frame.ts` | 100 | 99.73 → 98.93 |
  | `src/untrusted.ts` | 100 | 97.29 → 94.8 |

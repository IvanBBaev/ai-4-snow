# CHORE-019 — review record

- **Template:** review-record v1
- **Item:** CHORE-019 — The coverage gate gives the same figures for the same code: a line or a branch is covered when any process ran it
- **Class:** security (the highest class of the listed paths it changes in `review-paths.txt`; the item's own review class is contract)
- **Paths:** `CONTRIBUTING.md`, `docs/BACKLOG.md`, `docs/ROADMAP.md`, `docs/backlog/CHORE-019.md`, `docs/review-records/review-paths.txt`, `scripts/coverage-floors.json`, `scripts/coverage-join.mjs`, `scripts/coverage-lines.mjs`, `scripts/coverage-replay.mjs`, `scripts/coverage.mjs`, `test/ci-shards.test.js`, `test/cli/one-build.test.js`, `test/cli/perf-allow.test.js`, `test/coverage-join.test.js`, `test/coverage.test.js`, `test/review-gate.test.js`, `test/support/stopped-children.mjs`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 6e2ca554
- **Reviewed patch-id:** `436277e939a21785ec738e8d4b596355832c4a35`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | f35cf4cb38a9 | approve; the lowered records are explained by the measurement, and no loss was found behind them. 2 low, both gaps in the tests over code that is right: no test fails when a whole run judges Node's own report instead of the joined one, as the tests compare the report's file and not the figures that were judged; none fails when functions of one name at different places are joined into one, when a range that ends or starts with the unrun range around it is taken for no part of it, or when the replay or the collection skips a file it cannot read. 2 notes: which code of `src/config.ts`, `src/doctor.ts` and `src/local-file.ts` runs on macOS and not on Linux (up to two lines and about four branches a file) is not known; `test/support/stopped-children.mjs` says that the runner has no coverage variable when it loads, which holds for no shard and now for no whole run, without harm | each gap in the tests has a test, and the comment is corrected; the difference between the systems stays open in the Outcome |
| 2     | b3797fa390dc | approve (delta: a rebase over B-123, B-965 and B-972, the tests for round 1's gaps, and the records of B-123's 50 files corrected). 1 note: the Outcome counts 244 older files at their record and names `src/knowledge/regular.ts` apart, which is at its record too, so they are 245 | the Outcome says 245, and why `src/stores.ts` differs |
| 3     | 436277e939a2 | approve (delta: a rebase over B-159, B-260, FIX-083 and FIX-238, and those two lines of the Outcome). 1 note: B-260 changed 13 safety modules that have records here, and their figures with the join are not measured yet | the `coverage-merge` job of this commit measures them |

The records are lowered in 145 files against `main` at 6b458df0 (129 in round 1, 97 of them safety modules; none of B-123's files is one), and this record is the approval that the
ratchet's header asks for. The allowances (2 points and 1), the
thresholds and `coverage-ratchet.mjs` are unchanged.
Round 1, what was measured. The source of Node 22.13.0 joins as the Outcome says. A count of its own, by segments between offsets and without the join's code, over the coverage
of both older trees, of the implementation's present run and of one whole run made for this review (14,110 tests, none failed, 1,235 processes): no character is
covered that no process ran, none uncovered that one ran, and every function has the same number of run and unrun branches. The same holds for 120,000 random cases of up
to five processes, in two orders each. Node's report of the joined coverage has these counts for every file of all four runs, and the same bytes in the reverse order.
The records. All 260 were computed again. 253 are the Linux figures; seven are the right figure of the older tree, which is higher. Twelve values lie under the older trees'
right figure: seven by at most 0.04 points with as many unrun branches or lines as before, and five in `config.ts`, `doctor.ts` and `local-file.ts`, which have as many as before on
macOS. The Linux figures are a copy from the log, which was not read here. Each is possible for the number of lines of its file, they give the overall figure of the
log, and this review's run on macOS differs from them in 8 of 520 values, by a branch or two outside those three files. Node's own joining, in its real order and 40 random ones, gives 252
of the 259 old Linux records to the hundredth on macOS; the others are the five files named in the Outcome, `own-values.ts`, measured later, and `never.ts`, which lies among the orders' figures.
`src/lock.ts` needs no more: on macOS it has the lines of Linux, 30 unrun against 34 and 32 in the older trees, and no line is unrun now that ran in the later one.
The gate on small projects: a copy of the files that breaks off, a join that throws, a replay that is killed, ends early, writes nothing or writes broken data, and a collection of
nothing each fail it; a module under two URLs, a project entered through a link, wide characters and a preload that runs compiled code change nothing. With the
final records the ratchet passes on the Linux figures with every file changed, and `--update` changes none. 25 changes of the scripts: 17 caught; of the other eight, two
change no figure that could be told and six are the gaps above.
The cost: the join and the report take 11 to 13 s and 300 MB on a loaded machine. A whole run left 4.4 GB, so about 9 GB while Node copies it, which a runner with 14 GB free
holds; only `npm run check` does this, not the gate of a branch.
Round 2. The two patches compared: beside the records and the Outcome only the tests and the comment changed. All 308 built files have a record, and none that `main` or round 1 had is
gone. Each record is the figure of the second Linux run, for an older file the higher of that and round 1's; the eight that are over it are the seven of round 1 and `src/stores.ts`.
Those figures are a copy from the log too: each is possible for its file's lines, and they give the log's 97.92 %. The table of the Outcome agrees with both sets of records in all 156 rows.
B-123's lowered records hide no loss of lines: on Linux `src/cli.ts` and `src/doctor.ts` had 49 unrun lines before the split, and the 50 files have 49. Of their
branches there is only an estimate from the shares, about 152 unrun before and about 155 after. `src/stores.ts` lost nothing: its figure is 375 of 408 branches after 376 of 409, 33 unrun both times, in unchanged source.
The six test files of the change pass on Node 22.13.0 and 24.15.0, and the six changes that no test caught in round 1 each fail one now.
Round 3. The two patches compared: the added and removed lines are the same but for those two of the Outcome. No record of `main` is gone, every source has one, and the only one
that round 2 did not see is `src/analyzer/policy/allow.ts`, as B-260 wrote it. Its 100 and 100 hold with the join too: its own test file alone runs all 39 lines and 20 branches.
Not covered: anything on Linux or Windows runners, the time and disk there, the second present run of the Outcome, and in rounds 2 and 3 a whole run.

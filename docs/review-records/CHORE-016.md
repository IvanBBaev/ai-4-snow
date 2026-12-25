# CHORE-016 — review record

- **Template:** review-record v1
- **Item:** CHORE-016 — The coverage run in three shards and each test leg in two, one job that holds every threshold
- **Class:** security (the item's review class, and the highest class of the listed paths it changes in `review-paths.txt`)
- **Paths:** `.github/workflows/ci.yml`, `CONTRIBUTING.md`, `docs/BACKLOG.md`, `docs/ROADMAP.md`, `docs/backlog/CHORE-016.md`, `docs/backlog/CHORE-018.md`, `docs/review-records/review-paths.txt`, `package.json`, `scripts/backlog.mjs`, `scripts/ci-paths.json`, `scripts/ci-shards.mjs`, `scripts/ci-tier.mjs`, `scripts/coverage-ratchet.mjs`, `scripts/coverage-replay.mjs`, `scripts/coverage.mjs`, `scripts/test-file-times.mjs`, `test/backlog.test.js`, `test/ci-shards.test.js`, `test/ci-tier.test.js`, `test/coverage.test.js`, `test/identifier-gate.test.js`, `test/repo-hygiene.test.js`, `test/review-gate.test.js`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** da2ac495
- **Reviewed patch-id:** `a94283385810457126e901dc2c5989f0bee1cb04`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | a9b680d29fc0 | approve; no way found in which the gate is green on less than the plan asks for. 4 low: the `test` job's matrix is not pinned, so an `exclude` there would drop half a leg with a green gate (a whole leg could be dropped so before); no test fails when the merge ignores the exit code of its replay; once the item is done, nothing open holds the 20 runs that its third criterion and step 7 wait for; the commit has no `AC:` line, which would say that the third criterion is open. 3 notes: were the repository private, three artifacts of up to about 39 MB a gate would count against its storage, and a refused upload fails the gate; CONTRIBUTING.md still says that the `test` legs run `test:unit`; on Node 24 a line separator in a function's name breaks the merge, which then fails | the whole `strategy:` block of the three jobs with a matrix is pinned; a test has the replay break off after it wrote its data; CHORE-018 filed for the 20 runs and the limits; the `AC:` line added, with the third criterion open; the row in CONTRIBUTING.md corrected; the other two notes need no change |
| 2     | 1e34db99019e | approve (delta: round 1's fixes, CHORE-018 filed, and the rebase onto CHORE-015 on c1d8acb7). 2 low, both in the specification of CHORE-018: `check` also runs the perf tests on the full tier, but its limit would come from runs of the branch tier; and if the shards go down to two, the limit of a coverage shard needs times of two shards. 1 note: its section stands before CHORE-016's in BACKLOG.md, not in number order | the specification of CHORE-018 changed: the limit of `check` comes from the longest time of either tier, with at least three `full` runs; that of two shards from 20 gates with two; the section stands after CHORE-017's |
| 3     | a94283385810 | approve (delta: those three changes, and the rebase onto 56503a76); no findings | — |

The patch-ids of rounds 1 and 2 are of the whole commit, status files included; that of round 3 is the one the gate computes.
Round 2 found both changes of round 1's first two findings caught, and an `exclude` in each of the three jobs. Round 3: the specification of CHORE-018 is the only
text of this item that changed. The plan has all 290 test files of the rebased tree, the two new ones among them, and the runner's own shares are the same in two and in
three shards; the six `*.perf.js` files are outside it, as before, and run whole in `test:perf`.
Checked beyond the gate, in round 1: the verdict with every job failed, cancelled, skipped, timed out, without a result and absent, on three plans; 15 changes
of the workflow and 13 of the scripts, of which the pins and tests missed seven: those of the first two findings, and five that let nothing through;
the runner's share against the scripts' for the names of all 288 test files on Node 22.13.0, 24 and 26; files in hidden, linked and oddly named
places, each a failure; both artifact actions against their release tags. On Node 22.13.0, 15 real test files whole and in three shards, each
report in six orders: the same sources loaded, the same spread by order (at most 1.8 points of a file's branches), and the loss of any one shard's
coverage seen in the totals every time. The order can hide a loss in one file no larger than about that spread, as it could before this item. The coverage in an artifact
holds paths, function names and counts of the compiled code, and no source text or environment. Not covered: anything on GitHub's runners (the
artifact actions, a re-run of one shard, Windows, the ratchet on its own leg, the times and limits), the Outcome's whole-run figures, and the full suite.

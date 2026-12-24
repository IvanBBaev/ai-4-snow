# CHORE-015 — review record

- **Template:** review-record v1
- **Item:** CHORE-015 — An unfinished coverage file of a stopped child no longer drops the whole coverage report
- **Class:** standard (the item's review class; none of its paths is listed in `review-paths.txt`)
- **Paths:** `eval/drivers/process.mjs`, `eval/lib/launch.mjs`, `eval/lib/person.mjs`, `eval/README.md`, `test/support/**`, `test/coverage.test.js`, `test/stopped-children.test.js`, `test/bin.test.js`, `test/cli/one-build.test.js`, `test/cli/signals.test.js`, `test/cli/single-flight.test.js`, `test/eval/**`, `test/fs/fs.test.js`, `test/history.test.js`, `test/knowledge.test.js`, `test/lock.test.js`, `test/policy.test.js`, `CONTRIBUTING.md`, `docs/BACKLOG.md`, `docs/backlog/CHORE-008.md`, `docs/backlog/CHORE-015.md`
- **Reviewer:** independent review (not the implementer)
- **Reviewed commit:** 8f403fe2
- **Reviewed patch-id:** `859bc9451347dcaebc4d0dbd32a175571a152443`
- **Verdict:** approve

| Round | Patch-id | Findings | Resolution |
| ----- | -------- | -------- | ---------- |
| 1     | f63d861bc150 | approve. 3 low: seven conditions of the guard and its helper were pinned by no test (`execSync`, signal 9 as a number, `process.kill` on an ended or a signal-handling child, an ended child beside an unknown program, a signal to itself, the environment given to `uninstrumentedEnv`); two lines of `src/lock.ts` (`parseClaim`'s unreadable claim) were hit by none of the other files run, while the Outcome said that others hit each such line; FIX-176's step 4 and its known issue in `docs/BACKLOG.md` still described the helper as not working. 1 note: a stop by `exec`'s own time limit was named without its place | each of the seven has a test; `test/lock.test.js` tests an unreadable claim, fresh and old, and the Outcome says so; FIX-176's texts say that this item did it; such a stop names the line that started the child |
| 2     | a4bb8fc21203 | approve (delta: round 1's fixes, on a newer `main`). 1 note, no change asked: on Windows the new `exec` case stops `cmd.exe` alone, so the program under it, which waits without end, may stay behind | the program ends by itself after 5 s, and a comment says why |
| 3     | db265996799b | approve (delta: round 2's note, two lines of `test/coverage-report.test.js`). none | none needed |
| 4     | ca57d616281b | approve (delta: a rebase over FIX-255, whose test in `test/cli/one-build.test.js` gives the CLI a time limit; the guard named it, and its child now starts with `uninstrumentedEnv`). none | none needed |
| 5     | 7560c47ac43c | approve (delta: line breaks of one call in `test/cli/one-build.test.js`, by the formatter). none | none needed |
| 6     | e3be4b9802ee | approve (one mechanism with CHORE-008, now on `main`: its handling of a run without coverage data stays and this item's own goes; its imports of `test/support/no-child-coverage.mjs` in the eval's tests and support files, and the test that asked for them, give way to the drivers' own rule and the check at run time). none | none needed |
| 7     | cd35abe96386 | changes (delta: a rebase over B-130; the conflict in `test/coverage.test.js` is resolved rightly and nothing else moved). 1 high: the refusal of what is no regular file in `src/fs/append.ts` was run only by the child of `test/fs/fs.test.js`'s FIFO test, which now writes no coverage; the file, a safety module, falls from its record of 100 % of branches to 93.75 %, more than the 2 points that B-130's ratchet allows, so the `check` job on the floor leg would fail | `test/fs/fs.test.js` tests that refusal in its own process; the records are untouched, and the Outcome names the branch |
| 8     | 96f1b0202993 | approve (delta: round 7's fix, on a newer `main` with FIX-320). none | none needed |
| 9     | 69256e01393b | approve (delta: a rebase over B-949 and CHORE-017, and one case of `test/stopped-children.test.js` whose child could end before it was asked for on Windows; it now ends with its stdin). none | none needed |
| 10    | 859bc9451347 | approve (delta: a rebase over B-273 and B-947, and the same case asks with `child.kill(0)` only off Windows). Round 9 took a wrong cause for right: Node 22.13.0 on Windows turns `child.kill(0)` into SIGKILL, so the case stopped its own child. none open | none needed |

Checked in round 1: the lost report reproduced on the code before the change (2 of 6 coverage runs of `test/eval/drivers-calls.test.js` under load) and absent after it (0 of 24);
the guard in real test files on Node 22.13.0, 24.15.0 and 26.15.0; the gate's one line and exit 1 with an unfinished file, also beside a failing test;
line coverage of 15 affected test files before and after, against 60 other files. In round 2: the difference of the two patches; both changed test files on the same
three versions; the seven mutants that round 1 left alive and five of the new code, each caught now; eleven affected test files under coverage, with no false alarm
and the two lines of `src/lock.ts` hit. In round 3: `test/coverage-report.test.js` on Node 22.13.0 and 26.15.0.
In round 4: `test/cli/one-build.test.js` under coverage, which passes with the fix and is named without it; with an open that waits for the pipe's writer its
two pipe tests still fail; each line of `src/` that only its child reached is reached by other tests.
In round 6: `scripts/coverage.mjs` and `scripts/coverage-lines.mjs` equal `main`'s; both causes that CHORE-008 names start their programs without the variable, and
either of them given it again fails a test; the raw coverage files of three of the eval's test files, none damaged; 24 coverage runs of
`test/eval/drivers-calls.test.js` under load, no report lost; all of `test/eval/` under coverage before and after, no line lost and 9,780 more hit;
`test/stopped-children.test.js`, `test/coverage.test.js` and `test/lock.test.js` on the three versions.
In round 7: the two patches compared; `test/coverage.test.js`, `test/coverage-ratchet.test.js`, `test/stopped-children.test.js` and `test/lock.test.js` on the three versions; five
test files that `main` added or changed, under coverage, with no stop named; lines and branches per file of 16 test files on Node 22.13.0, `main` against this change;
the ratchet's own judgement of `src/fs/append.ts` over eight test files that reach it, which fails, and with such a test in place passes.
In round 8: the two patches compared; `src/fs/append.ts` on Node 22.13.0 over the same eight files, at its record again; FIX-320's test file under coverage, with no stop
named; all 148 safety modules, lines and branches, compared with `main` over the test files whose children this change leaves without coverage: no branch lost,
and two lines of `src/history.ts` that depend on timing. Left out of that comparison: the two analyzer test files whose children run a packed copy, which the
report does not count, and the eval tests, whose children wrote no coverage on `main` either.
In round 9: the two patches compared; `test/stopped-children.test.js` on the three versions; the changed case with the guard broken three ways, each caught by it;
the old case asked after its child's end, which gives the same ESRCH, and the new one asked late, which passes; the file's other cases read for the same race.
In round 10: the two patches compared; Node's own sources of `child.kill` and `process.kill` at 22.13.0, and of `child.kill` at 24.15.0 and 26.15.0; every use of signal 0 in
the sources and tests, of which this case's is the only `child.kill(0)`; the test file on the three versions; the case with the guard broken three ways, and two of them
again without `child.kill(0)`, as on Windows, each caught; the case with its child stopped first, which gives the same ESRCH.
Not covered: Windows and Linux, and the whole coverage run, which is the gate's.

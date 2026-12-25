---
id: CHORE-015
title: An unfinished coverage file of a stopped child no longer drops the whole coverage report
status: done 8f403fe2
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 1
depends:
protection:
decisions: OD-77, OD-79
touches: docs/BACKLOG.md, docs/backlog/CHORE-008.md, test/lock.test.js, test/coverage.test.js, eval/drivers/process.mjs, eval/lib/launch.mjs, eval/lib/person.mjs, eval/README.md, test/support/**, test/stopped-children.test.js, test/bin.test.js, test/cli/one-build.test.js, test/cli/signals.test.js, test/cli/single-flight.test.js, test/eval/**, test/fs/fs.test.js, test/history.test.js, test/knowledge.test.js, test/policy.test.js, CONTRIBUTING.md
review: standard
stability: stable
spec: BACKLOG.md#chore-015--an-unfinished-coverage-file-of-a-stopped-child-no-longer-drops-the-whole-coverage-report
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-015--an-unfinished-coverage-file-of-a-stopped-child-no-longer-drops-the-whole-coverage-report)

## Class (E8-Q7)

- Not in the cut: a gate red only on this is run again once until it lands.

## Outcome

- **Status:** in effect.
- **Cause:** the eval's runner, not a test, stops the child. When a harness has exited, `runAgent`
  (`eval/drivers/process.mjs`) waits until each `ai-4-snow` call is logged and then kills the harness's group with
  SIGKILL. The shim logs its call first and writes its coverage file as it exits after that, so the kill can fall between
  the creation of the file and its first byte. The file stays empty, and Node's reader, which opens every file of the
  folder in one `try`, drops the report of the whole run. A turn that ends at its limit or by the user's stop does the
  same to a shim or a CLI that is ending.
- **Evidence** (Node 24.15.0, macOS):
  - `test/eval/drivers-calls.test.js` alone, 48 coverage runs at a load of about 12, code as before: 4 gave "Could not
    report code coverage. SyntaxError: Unexpected end of JSON input" with all 10 tests passing, and each left one coverage
    file of 0 bytes. After the change: 0 of 48.
  - A copy of Node that waits 0.4 s between the creation of a coverage file and its first byte, over the 52 test files
    that start processes: of 827 coverage files 4 were never written, all by programs in a harness's group (three
    shims and one CLI; in `drivers-calls.test.js` and `user.test.js`). None came from the tests named in the
    specification, which stop children that wait and so write nothing. After the
    change all 423 files of the same run were written.
  - `uninstrumentedEnv()` did not work: Node copies the variable into an environment that lacks the name, so the 45
    children of the lock stress that end by themselves did write coverage files.
  - That the two failed gates of 2026-12-23 and 2026-12-24 had this cause is inferred from the same message; their folders are gone.
- **Decision:**
  - `uninstrumentedEnv()` gives the variable as `undefined`, which Node respects (this is item 4 of FIX-176).
    `runAgent` and the person's processes (`personEnv`) start their programs without it too, and `harnessEnv` no longer
    lets it through.
  - The check is at run time and not a search of the sources, since no test's text shows a kill that `runAgent` sends.
    `test/support/stopped-children.mjs`, preloaded with `no-network.mjs`, fails a test file under coverage and names each
    place that signals a child, or a child's group, that carries the variable, gives one a time limit, or leaves one
    running. Before the fixes it named 14 files; the tests that stop children now use `uninstrumentedEnv()`.
  - `handlesSignals(child)` is the one exception, used by `test/cli/signals.test.js`: the CLI ends itself on SIGTERM, the
    test waits for that, and nothing else runs that code of `src/bin.ts`. It never allows SIGKILL, nor anything on Windows.
  - What the gate says without coverage data is CHORE-008's, which landed first and also covers a report with the
    bundle's lines alone, so step 3 of the specification adds nothing: `scripts/coverage.mjs` is unchanged.
  - One rule for what is stopped: CHORE-008 had each test file that runs the eval's drivers import
    `test/support/no-child-coverage.mjs`, which left all its children without coverage. Those six imports are gone, since
    the drivers now do it for what they stop, and the check names any other stop, so the test that asked for the imports
    is gone too. `test/eval/*.test.js` under coverage with and without the imports: all pass, the check names nothing,
    no line of `build/` is lost and 9,750 more are hit, for 369 s of processor time instead of 291 s.
    `test/coverage.test.js` keeps the import: the gate it runs is a coverage run of its own, whose damaged files must not
    reach the run around it.
- **Not done:** the gate does not skip or repair an unfinished file. Node reads and removes the folder itself, and a file cut
  short does not say which lines it would have covered, so a report without it could hide a source's coverage.
- **Coverage:** no threshold changed. Over the 52 files, 61 lines (of `cli.ts`, `flags/timeout.ts`, `flags/write-ahead.ts`,
  `lock.ts` and `scratch.ts`) were hit only by children that now write no file. Other test files hit each of them; `lock.ts`'s two, a claim that
  cannot be read, only in one of two such runs, so `test/lock.test.js` now has a test of it.
  One branch was lost with no line: the refusal of `appendLine` (`src/fs/append.ts`, a safety module at 100 %) for what is not
  a regular file, which only the FIFO test's child reached. `test/fs/fs.test.js` now has a test of it in its own process, since
  B-130's ratchet would have failed the gate.
  Another 4 to 39 lines come and go between runs of the same code; other test files hit those too.
- **Tests:** `test/stopped-children.test.js`: the guard names each way to stop a child, and the drivers' and the person's
  programs do not get the variable. A planted empty file and one cut short, each with exit 1, are in CHORE-008's
  `test/coverage.test.js`. Of the mutants of the guard, the helper and the eval's launches all fail a test but one, which
  is equivalent (the guard loaded without coverage finds no child with the variable).
- **Ten runs**, before the rebase onto CHORE-008: the 17 files that stop children, two runs at a time at a load of 13 to 27: ten of ten gave a report of the
  same 197 compiled files, and no coverage file was unfinished. Five more runs, five at a time, gave a report too, but in four of
  them `test/history.test.js`'s scrub test failed on its lock's wait: that load, not coverage.
- **Limits:**
  - The guard sees the test file's own process. A child that itself stops an instrumented grandchild is not seen; the eval's
    programs are covered because what they start inherits their environment. A program known only by its number is
    named only while an instrumented child of the test file runs.
  - It works only under coverage, so `npm test` does not show it; `npm run check` and CI's check job do.
  - The whole coverage run was not taken here; the item's gate is the first.

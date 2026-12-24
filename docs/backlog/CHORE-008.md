---
id: CHORE-008
title: A coverage gate whose tests all passed fails only on coverage that was measured, not on data lost
status: done 4ce10102
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 2
depends:
protection:
decisions: OD-68
touches: scripts/coverage.mjs, test/**, CONTRIBUTING.md
review: security
stability: stable
spec: BACKLOG.md#chore-008--a-coverage-gate-whose-tests-all-passed-fails-only-on-coverage-that-was-measured-not-on-data-lost
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-008--a-coverage-gate-whose-tests-all-passed-fails-only-on-coverage-that-was-measured-not-on-data-lost)

## Class (E8-Q7)

- Not in the cut: class none (OD-77 E17-Q1): a gate's false failure, re-run once until fixed.

## Outcome

`scripts/coverage.mjs` fails a run whose report has no line of a compiled source with a reason of its own ("the coverage data is
missing", no threshold checked, exit 1); before, it printed `ok 100.00 %` for 0 files and listed every source as loaded by no
test. A source with a floor of its own and no line in the report fails too, where it counted as 100 %. The floors and the time
limits are unchanged. `test/coverage.test.js` runs the script in a small project: lost data, a removed report, both thresholds.
The analyzer's bundle (FIX-160) is not a compiled source here: its lines alone are missing data, and a source that only the
bundle loads keeps its own lines and floor.

**Cause.** Node's test runner parses the coverage file of every process a run started, and one that does not parse loses the
whole report. In five check jobs (runs 50053219576, 51211410480, 51306620935, 51318676672 twice) one file was empty, or cut at a
multiple of 1 MiB. A process killed while it writes its file leaves that: signalling a process as its file appeared left empty
files, and Node then gave the message of the CI logs. The eval's drivers kill processes that are exiting:

- `eval/lib/person.mjs` signals the person's process when its answer comes, as that process ends by itself. Whether the file is
  whole or absent then depends on the load: in one local series it was absent in 143 of 150 runs, in another whole in all 100. The
  code came with B-437, on whose branch the first failure was.
- `eval/drivers/process.mjs` stops what a harness left in its group when it exits, and a call still running once it is logged,
  just before it exits (the latter with FIX-277, later than the first failure).

**Fix.** The test files that run the drivers start their processes without coverage (`test/support/no-child-coverage.mjs`; a test
keeps new ones to it). Four of them left 4 coverage files, each test process's own.

CHORE-015 later replaced that import with one rule: the drivers start their processes without coverage themselves, and a check
at run time names a test file that stops a process which writes it. Only `test/coverage.test.js` still imports the module.

**Not proven.** No CI log names the process that left the file, and no local run of the drivers left a damaged one; that the drivers
were the source is an inference. So CONTRIBUTING.md keeps the re-run rule, once and on a fresh SHA, for the missing-data failure.

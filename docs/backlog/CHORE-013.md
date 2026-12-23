---
id: CHORE-013
title: Split slow analyzer and query tests across processes
status: done 9c60a523
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends:
protection:
decisions: OD-68, OD-77
touches: test/analyzer/fallback-linear*.test.js, test/never-list-body*.test.js, test/support/fallback-shapes.mjs, test/support/never-body.mjs, test/split-parts.test.js, test/analyzer/unmodeled*.test.js, test/analyzer/quality*.test.js, test/support/test-titles-recorder.mjs, .github/workflows/ci.yml, CONTRIBUTING.md, test/repo-hygiene.test.js
review: standard
stability: stable
spec: BACKLOG.md#chore-013--split-slow-analyzer-and-query-tests-across-processes
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-013--split-slow-analyzer-and-query-tests-across-processes)

## Outcome

Two more test files met the 300 s limit of a test file on Node 22 in the gates and the nightly, so their linear-time
tests run in processes of their own, with the same sizes, assertions and ratio limits:

- `test/analyzer/unmodeled.test.js`: "the class's rule is linear in the script" is
  `test/analyzer/unmodeled-class-linear.test.js`, and the forms that the rule's one reader reads, most of that test's
  time, are a test of their own in `test/analyzer/unmodeled-class-linear-2.test.js`.
- `test/analyzer/quality.test.js`: nine tests are in `test/analyzer/quality-escapes-linear.test.js`, two in
  `test/analyzer/quality-typo-linear.test.js`.
- Both files held 1,063 and 57 tests before; their parts hold 1,064 (the one test that is now two) and 57.
  `test/split-parts.test.js` lists the parts, and its recorder takes a file that registers a `before` hook.

`ci.yml`'s `test` job has the nightly's limits, 50 minutes for a Windows leg and 35 for a Linux leg (were 35 and 25);
the macOS limits, the `check` job's 35 minutes and the 300 s limit of a test file are unchanged. The numbers in OD-77's
text and in CHORE-009's and CHORE-012's records are those of their time.

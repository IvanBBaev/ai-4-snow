// Imported by test/coverage.test.js (CHORE-008): the gate it runs is a coverage run of its own, whose damaged files must not reach
// the run around it, so no process this file starts knows that run's folder. A test that stops a process starts that one with
// uninstrumentedEnv() (timing.mjs, CHORE-015) instead. The test process's own coverage is written all the same: Node read the
// variable when it started.
delete process.env.NODE_V8_COVERAGE;

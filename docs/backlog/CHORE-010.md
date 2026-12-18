---
id: CHORE-010
title: The gates' known timing flakes become deterministic
status: done c376a243e
wave: CHORE
lane: INFRA
milestone: 0.9-preview
priority: 2
depends:
protection:
decisions: OD-68
touches: test/support/mask-scans.mjs, test/support/timing.mjs, test/story/invariants.test.js, test/cli/single-flight.test.js, test/eval/user.test.js
review: standard
stability: stable
spec: BACKLOG.md#chore-010--the-gates-known-timing-flakes-become-deterministic
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-010--the-gates-known-timing-flakes-become-deterministic)

## Class (E8-Q7)

- Not in the cut: class none (OD-77 E17-Q1): a test's timing on a slow runner, never a pass of anything unsafe; a gate red only on one of these tests is re-run once until it lands.

## Outcome

- **Status:** in effect. The four tests that went red on a slow runner, and passed on every other gate, no longer
  depend on the runner's speed or on a random value. Every assertion stays, and each test still fails its mutation.
- **Decision**, item by item:
  1. *FIX-002's linear-scan case* (`test/support/mask-scans.mjs`): the sizes are 4 KB and 128 KB, not 2 KB and
     64 KB. The factor is still 32 and the limit still 320 (10 per character), and neither size is 64 KB.
     - **The cause:** at 64 KB, the heap's growth costs a character of some shapes about five times what it costs at
       32 KB or at 128 KB, on every run. A traced run of one shape collects the young generation seven times at
       64 KB, none at 32 KB and twice at 128 KB.
     - **Why best-of-several was not used:** the bump comes on every run, so taking the best of several runs could
       not clear it.
     - **The result:** at 4 KB, 128 KB, 512 KB and 2 MB a character costs the same. The highest ratio measured under
       load is about 90, against 320.
     - **Under coverage**, where no ratio is asserted (FIX-151), the sizes stay main's 2 KB and 64 KB, and so does the
       files' time: 70 s and 76 s, against main's 71 s and 76 s, side by side. The review found that twice the sizes there
       would have left the Windows Node 22 coverage leg only about 1.3 times under its per-file limit.
  2. *Story invariants rule 2* (`test/story/invariants.test.js`): the test strips the target in each card format
     explicitly, each on a card of its own (insert, update `{ref}`, remove `{ref}`, update `{sysId}`), and asserts
     that rule 2 flags exactly that card.
     - **A new assertion** fails if the runs ever produce a format the list lacks.
     - **The old flake:** the old mutation reached the insert format only, so the assertion rested on one card. That
       card still showed its target whenever the run's random approval key held its name, about 1 run in 100.
     - **Why it can't recur:** the strip now removes every occurrence of the exact names rule 2 searches for, so no
       random value decides it.
  3. *Single-flight, the tests at lines 212 and 353* (`test/cli/single-flight.test.js`): the two tests of a dozen
     runs or more wait on events only: each run's end and the held request's arrival. They take no time limit of
     their own, only the runner's.
     - **Why the limit went:** their 30 s ran out on shared Windows runners at 44 s and 37 s. A scaled 45 s failed 5
       of 10 runs on a loaded machine.
     - **A hang still fails:** at the run's own `--timeout` and the 300 s per-file limit (CHORE-009), or when Node
       fails a test whose promise nothing can settle once the event loop is empty.
     - **The other tests** keep their 30 s.
  4. *The eval's stop* (`test/eval/user.test.js`, B-437): the harness sleeps 90 s against a 60 s bound, where it
     slept 10 s against 9 s. A stopped turn still ends in seconds, and a turn that isn't stopped still fails the
     bound.
- **Departures from the spec's text, both within its "or" and its "about":**
  - (3) the limit is removed, not scaled. The tests already wait on events, so "wait on events, not on time" holds,
    and the scaled limit failed under load.
  - (4) 90 s against 60 s, not about 60 against 45. At 60/45, 3 of 20 runs failed at load 124–163.
  - (1) the test legs take the new sizes, and the coverage legs keep main's sizes.
- **AC evidence:**
  - *20 of 20 on a loaded machine*, each run beside the other lanes' work, at load averages between 41 and 198 on 10
    cores:

    | Test | Result | Slowest run |
    | --- | --- | --- |
    | Linear scans: a text | 20/20 | 110.2 s |
    | Linear scans: a log line | 20/20 | 119.2 s |
    | Linear scans: a URL | 20/20 | 34.9 s |
    | Linear scans: an encoded query | 20/20 | 33.3 s |
    | Rule 2 | 20/20, twice, 6 of 6 tests each | 97 s (9 s unloaded) |
    | Single-flight: the lock released on every outcome | 20/20 | 26.7 s |
    | Single-flight: a write's marker | 20/20 | 21.8 s |
    | The stop, 4 at once | 20/20 | 12.3 s |

  - *Each test fails its mutation:*
    - **Linear scans:** a scan without its limit (`SCAN_MAX` unbounded) fails every shape, at 475 to 1,075 times.
      An unbounded `FOLLOW_MAX` fails the text, URL and log-line shapes, at 400 to 1,344 times. The encoded query's
      reading skips the scan that `FOLLOW_MAX` bounds, so no pair of sizes catches that mutation there; the old sizes
      did not either (the review).
    - **Rule 2:** a rule that skips the target check for any one format fails. The old test missed three of the four
      formats.
    - **Single-flight:** a lock never released, or two runs both proceeding, fails on the tests' assertions.
    - **The stop:** a harness that isn't stopped fails the bound ("did not wait out its sleep").
  - *The guard tests keep their counts:*
    - single-flight: 16 tests and 154 assertions;
    - the eval's user tests: 11 tests and 58 assertions;
    - the invariants: 6 tests;
    - the two scan files: 2 and 3 tests;
    - `test/split-parts.test.js` passes.
- **Tests:** no new test files; the four changed tests carry the change, as the spec asks.
- **Review:** the class is standard and no listed path changes, so the review gate needs no record. An independent review
  approved patch-id 9633fa72 with one Medium: twice the scan sizes under coverage would have left the Windows Node 22
  coverage leg only about 1.3 times under its per-file limit. The coverage legs now keep main's sizes, and the same
  reviewer approved that delta at patch-id ee6b98d1.
- **Limits:**
  - A hang in the two single-flight tests now fails at the run's own deadline or the per-file limit, later than the
    old 30 s.
  - No story yet writes a remove of a `{sysId}` card. If one ever does, rule 2's coverage assertion fails until the
    test strips its target too.

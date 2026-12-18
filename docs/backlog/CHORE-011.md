---
id: CHORE-011
title: The discover's peak-RSS test holds on every Node version the CI runs, and README states the bound as the test checks it
status: done e155df2b4
wave: CHORE
lane: INFRA
milestone: 0.9-internal
priority: 1
depends:
protection:
decisions: OD-68, OD-77
touches: test/knowledge-rss.perf.js, test/support/discover-rss.mjs, README.md
review: standard
stability: stable
spec: BACKLOG.md#chore-011--the-discovers-peak-rss-test-holds-on-every-node-version-the-ci-runs-and-readme-states-the-bound-as-the-test-checks-it
---

Specification: [BACKLOG.md](../BACKLOG.md#chore-011--the-discovers-peak-rss-test-holds-on-every-node-version-the-ci-runs-and-readme-states-the-bound-as-the-test-checks-it)

## Class (E8-Q7)

- In the cut by the lead's call of 04:15, 2026-12-18 (OD-77 E17-Q1): it falsifies the cut's CI line, as the nightly and the full tier run the perf tests and fail on macOS with Node 26; no change of the cut raised the peak.

## Outcome

- **Status:** implemented on `wp/chore-011`.
- **Decision:**
  - `test/support/discover-rss.mjs` also prints `baselineRssMb`: the process's peak RSS before the discover, with Node, the modules and the fake's pools loaded (same flags). `test/knowledge-rss.perf.js` bounds the growth above it, `maxRssMb - baselineRssMb`, at 90 MB instead of the total at 150 MB. The 64 MB heap cap and the 4 MB semi-space stay.
  - README states the bound as the test checks it.
  - Measured growth, three runs each on the reference machine: Node 22.13.0 53 to 56 MB, Node 24.15.0 56 to 57, Node 26.15.0 58 to 70; the baseline is 64 to 66, 72 and 80 to 81 MB. The old total peak on the same runs was 117 to 151 MB. The bound leaves 20 MB over the widest growth, more than the 7 MB a runner's total exceeded the reference by in nightly #13.
  - A discover that keeps its rows fails: checked once by retaining every page's rows in the fake, which dies with an out-of-memory abort (exit 134) under the 64 MB cap, so the test's `execFileSync` throws. The change was reverted.
- **Checked:** `test/knowledge-rss.perf.js` passes alone on Node 22.13.0, 24.15.0 and 26.15.0. Prettier and ESLint are clean. No source, schema or workflow file changed.

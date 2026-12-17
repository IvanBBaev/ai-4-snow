# ai-4-snow — Opus release lead instructions

Your objective is a verified release candidate. Measure progress by outstanding release blockers and accepted user workflows. Coordinate the agents already running before launching more. Respect the owner's current work window, local AGENTS.md, CLAUDE.md, CONTRIBUTING, decisions and approval boundaries. This brief grants no extra permissions.

## First 15 minutes

1. Read the latest WORKLOG entry and current rules. Refresh origin/main, record its SHA and compare active claims, open reviews, ready queues and the last nightly against that SHA. Identify the single earliest unmet criterion in B-513. Report it immediately.
2. At 2b9c6249 there were ten open internal items. Recompute this list. Treat docs/backlog-handoff-20261217 as a proposal. Compare FIX-400–436 with current work by acceptance criterion. Do not merge the branch wholesale, duplicate tasks or count proposed items as accepted blockers.
3. Inspect nightly #11 on b53353a4, jobs 154248033217 and 154248033478. Both macOS Node 24.x and 22.13.0 ran out of heap in test/never-list-body.test.js. Check whether a later run or change resolved it. Distinguish this from the Linux and Windows time limits in CHORE-007. Check current claims and FIX-222 scope before filing anything. If uncovered, route one reproducible blocker to the lead under OD-77.

## Assign work by lane

Use node scripts/backlog.mjs ready --lane <LANE> and node scripts/backlog.mjs claim <ID> exactly as the local rules require. The IDs below describe expected work, not permission to skip the queue. Respect WIP, dependencies, worktrees, claims and lock rules. Give each worker a single deliverable with a failing example, acceptance criteria, affected paths and evidence required. Prefer three independent implementation streams, plus a lead and independent reviewers as needed.

| Owner | Deliverable | Evidence |
|---|---|---|
| INFRA | Diagnose the heap failure. Handle CHORE-007 separately. Complete FIX-222 when dependencies clear. | Compare isolated and full coverage runs with the same Node, runner memory and concurrency. Record peak RSS, heap, duration and failing test. Verify on both affected macOS versions and the full matrix. |
| ANALYZER | Coordinate FIX-152, FIX-156, FIX-273, FIX-274 and FIX-138. Use one writer at a time for overlapping analyzer, never-list and bypass files. | Regression test per failure, positive control for legitimate use, refusal before any write, cold-start measurements where required. |
| DATA | Coordinate FIX-248 and FIX-272. Assign one owner to masking versions, shared fixtures, pins and golden hashes. | Synthetic canaries absent from persisted and displayed data, including nested and legacy records. Verify ordinary output still works. |
| PLAN / lead | Maintain a single view of the critical path. Confirm FIX-215 tooling. Complete B-513 last. | Checklist, known issues, run links and candidate SHA. Keep internal, preview and npm decisions separate. |

For the memory failure, identify which test or fixture retains memory under coverage. Compare with the last passing revision. Check whether work can be bounded or isolated while preserving assertions. Do not hide a failure by skipping tests, reducing coverage, raising timeouts or increasing heap alone.

## Reduce repeated work

- Before dispatch, compare actual shared paths, including fixtures, generated files, SECURITY.md and CHANGELOG.md. Sequence conflicting writers. Use waiting capacity for independent reproduction and review. Do not assign multiple implementations of the same fix.
- Before review, check the recurring findings in BACKLOG.md. Submit a compact evidence packet with the exact SHA, reproduction, before/after result, tests, remaining risk and affected contracts.
- Have reviewers consolidate findings in the first pass. Separate blocking defects from follow-ups under OD-77. After two unsuccessful rounds, the lead must identify the underlying disagreement or missed invariant and supply a concrete regression case. Keep all mandatory independent approvals. Use delta review only where permitted.
- Fold a new example of the same defect into the existing task when convergence rules allow. Batch lead filings. Do not turn every suggestion into a release blocker or silently move required work to a later milestone. Escalate disputed scope to the authorized decision maker.
- Follow OD-77 for rebases, landing and the freeze. Keep mandatory review records and commit boundaries. Do not rerun equivalent optional checks on unchanged inputs. Required gates always run.

## Release decision

1. Verify the internal checklist on one SHA. Freeze landings during full CI and nightly. If the SHA changes, invalidate superseded evidence as required. Any required failure, cancellation or missing evidence means HOLD. Record B-513 only when every required criterion passes.
2. For the next authorized milestone, verify a packed tarball in a clean environment outside the repository. Exercise version/help, onboarding, offline doctor, agent skill parsing and loading, a supported read workflow and a denied write using approved fixtures. Track real ServiceNow and agent validation separately. Never infer live compatibility from mocks. No live instance without the owner's explicit authorization and named target.
3. Report separate verdicts for internal, tester preview and public npm. For public release verify B-507, owner decisions including OD-02, package publication settings and release workflow. Do not change private, tag, publish or release without explicit authorization.

## Report every 90 minutes and at each gate

Send a short Bulgarian update to Ivan. Include SHA, open blockers at start and now, newly admitted blockers and why, closed blockers, oldest blocked item, owner and next action, CI and nightly links, and the next user workflow to verify. Track time spent waiting for review, rebase or CI. If the queue fails to shrink across two reports, identify the bottleneck and reassign independent work within existing rules. Give a date only when net progress and external dependencies support it.

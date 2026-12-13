# RETRO-dcef842 — retroactive review record

- **Commit:** `dcef842fc74156b975bee502ba34811856847455` — OD-16: Age alone never makes knowledge stale
- **Reviewed patch-id:** `494c2669bc7d63d87696cac979ec05e28117cd99` (`git patch-id --stable`)
- **Paths:** `src/knowledge/identity.ts`, `src/knowledge/schema.ts`, `src/analyzer/verdict.ts` (by effect), `src/cli.ts`, `src/doctor.ts`, `src/output.ts`, four schemas, SKILL, README
- **Why:** OD-38 (C16) lists this commit among the changes that reached `main` without an
  independent review; the owner's commits are no exception.
- **Reviewer:** an independent code-review agent (its own context, not the session that wrote
  the commit), 2026-12-13; the commit's diff and the code it left on today's `main` (`e15bd74`)
- **Verdict:** changes, round 1: findings that are still live are filed below; nothing needs
  the commit itself to change

| # | Severity | Finding | Today and where it is handled |
|---|---|---|---|
| 1 | medium | Removing `age` removed the only trigger of the live name check for knowledge older than 30 days: a misspelled field in a query on 45-day-old knowledge ran and returned every row with exit 0, and a rewritten test pinned that. | fixed by c798b7d (B-253: every name the knowledge flags is checked before line 1, stale or not) |
| 2 | low | The `kb.stale` description in `schemas/kb-status`, `kb-path`, `kb-pages-build` and `run` still promises the 30-day age limit and describes `age`. | still live: B-512 (amended) |
| A | low | Against OD-33, not from this commit: `run --kb` with a replaced build of the same instance says it is another instance's build. | B-330 (NOOP-BUILD-LINEAGE, OD-33; filed with the iteration-2 batch) |
| B | low | Against OD-33, not from this commit: one row with a future `sys_updated_on` moves the watermark ahead, and `--incremental` silently misses later edits. | B-318 and B-319 as re-specified for OD-33 (the instance clock, the 5-minute clock guard) |

**Checked and fine:** the identity comparison (instance name and id, build tag), its order and the `stale=identity` exits are unchanged; one instance's knowledge cannot serve another; no `age` is left in the enums or callers; `ageDays` matches its schema; `AI4SNOW_KB_MAX_AGE_DAYS` now only sets the full re-read of `--incremental`; four of the five changed test files fail against the parent.

## Second review

The implementation session reviewed the same commit independently (2026-12-13), each finding
reproduced in a throwaway clone of `main`. Its findings, and where each is handled:

| # | Finding | Handled by |
|---|---|---|
| R5 | A run against another host overwrites `live.json` and deletes STALE.md; pointing back hides a recorded clone (`stale: false`). | FIX-020 |
| R6 | `discover --resume` continues across a clone signal (the checkpoint has no identity) and publishes rows of two instances under the second one. | FIX-021 |

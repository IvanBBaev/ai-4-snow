# RETRO-7ba8d03 — retroactive review record

- **Commit:** `7ba8d031d85829f7c80de4fe13a4c73586eb2750` — B-612: Correctness and performance rules
- **Reviewed patch-id:** `cf1a0f7b77add9ca3af245eda6e2f65322c24201` (`git patch-id --stable`)
- **Paths:** `src/analyzer/rules/{correctness,perf,records}.ts`, `src/analyzer/{suppress,verdict,index,types}.ts`, `src/analyzer/policy/prerun.ts`, `src/analyzer/data/{hot-tables,server-globals}.json`, `src/knowledge/schema.ts`, `src/cli.ts`, rule fixtures, SKILL, README
- **Why:** OD-38 (C16) lists this commit among the changes that reached `main` without an
  independent review.
- **Reviewer:** an independent code-review agent (its own context, not the session that wrote
  the commit), 2026-12-13; the commit's diff and the code it left on today's `main` (`e15bd74`)
- **Verdict:** changes, round 1: findings that are still live are filed below; nothing needs
  the commit itself to change

| # | Severity | Finding | Today and where it is handled |
|---|---|---|---|
| 1 | medium | PERF-HUGE-TABLE accepts conditions that do not limit the query: a reused variable (the window of an earlier query counts), a condition added after `query()`, a condition inside an `if`, an ORDERBY on the window field in a concatenated encoded query; on protected, `--force` then sends the scan. | still live: FIX-006 |
| 2 | medium | CORR-UNDEFINED-VAR blocks `var changeRequest = new ChangeRequest(gr)` (and `CIUtils`, `Helper`) as a typo of its own variable, on every profile, with a fix that would throw. | still live: FIX-007 |
| 3 | medium | An empty encoded query switched off every table rule. | fixed by c798b7d (B-253) |
| 4 | low | PERF-HUGE-TABLE is silent when the table is not one literal on one variable: an array of tables in a loop, a helper's argument, a reassigned GlideQuery, `GlideQuery.parse`, `get(field, value)`. | still live: FIX-006 |
| 5 | low | A script with Rhino-only syntax gets only the fallback scan, which has no PERF rules, so `--force` sends a huge-table scan. | still live: FIX-006 |
| 6 | low | `--allow-heavy` lifts PERF-HUGE-TABLE on a protected profile. | superseded by OD-11: B-227 (item 4) |
| 7 | low | On protected, escalated PERF blocks are removed by `--force` or a suppression comment. | superseded by OD-30 (C2): B-273, after B-272 |
| — | low | Suppression reasons are printed and journalled as written, unmasked. | B-251 masks them in printed findings; B-276 (amended) masks them in the journal |

**Checked and fine:** PERF-HUGE-TABLE cannot be suppressed or forced and `--allow PERF-HUGE-TABLE` does not lift it; a block exits 3 with `failure: "blocked"`, `ran: "no"` and no request; aggregates, GlideQuery chains, `A4S.table`, GlideRecordSecure, aliases and `^OR`/`^NQ` without the window still block; no W or X rule became suppressible or forceable; the `huge` list and sys_audit's key set match the analysis; no false blocks found in the other CORR and PERF rules; every CORR and PERF rule has a positive and a negative fixture that fails without the rule.

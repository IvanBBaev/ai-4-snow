# RETRO-939dc41 — retroactive review record

- **Commit:** `939dc415445a186813627d387c641d13b9e9bdee` — B-613: Target resolution, ES capability probe and wrapper hooks
- **Reviewed patch-id:** `91c6c3902a5afcb789caa8b31b65c00f16aba558` (`git patch-id --stable`)
- **Paths:** `src/analyzer/{target,index,types}.ts`, `src/analyzer/policy/prerun.ts`, `src/analyzer/rules/{es,kb}.ts`, `src/protocol.ts` (the posted wrapper: schema assertion, result cap), `src/runner.ts`, `src/knowledge/capabilities.ts`, `src/cli.ts`, `eval/fake-glide/runtime.mjs`, five schemas, SKILL, README
- **Why:** OD-38 (C16) lists this commit among the changes that reached `main` without an
  independent review.
- **Reviewer:** an independent code-review agent (its own context, not the session that wrote
  the commit), 2026-12-13; the commit's diff and the code it left on today's `main` (`e15bd74`)
- **Verdict:** changes, round 1: findings that are still live are filed below; nothing needs
  the commit itself to change

| # | Severity | Finding | Today and where it is handled |
|---|---|---|---|
| 1 | medium | A capped result's `shape` carries instance text (keys), but the output does not list `resultCapped` in `untrusted` and the prompt-injection tripwire never scans it: a planted instruction in a key reaches the agent without the warning. | still live: FIX-004 |
| 2 | low | The capped shape keeps up to 930 keys at full length, so a capped result can still send most of its data inside the T marker. | still live: FIX-004 |
| 3 | low | With no knowledge build, a run that reports another build never voids the recorded es2021 capability, so `check` keeps passing syntax the instance now refuses. | still live: FIX-005 |
| 4 | low | No test pins `probe --capabilities` on a protected profile, and it accepts `--no-history` there. | covered by B-227 (its protected matrix refuses `--no-history`) |
| 5 | medium | SKILL said every `A4S_SCHEMA … does not exist` error means none of the script ran, while a script's own `A4S.assertSchema` throws the same text after earlier lines ran (a rerun duplicates a write). | fixed by c798b7d and e3c261b (B-253) |
| 6 | low | `probe --capabilities` posted its script without the attribution trailer. | fixed by 88ba36d (B-257) |
| — | high | Outside this commit (B-315's `FIELD_PATH`): a filter field written as its label or with capitals (`addQuery("Assignment group", …)`) is never checked, so a write loop over it updated every row with exit 0. | still live: FIX-008 now (a static refusal on a write); B-235 (amended) asserts it live |

**Checked and fine:** the probe posts only the ES5 wrapper around its compile test, reads and writes nothing; es2021 is recorded only for a returned "1" bound to a build tag; probe exit codes follow R-01 and OD-32; on protected it needs `--allow-protected` and `--reason` and is refused in CI; `capabilities.json` is written atomically with 0600/0700 and bound to the host; the target order (flag, scope, probe, es5) holds and no target silences a write, data, dangerous, KB or perf rule; the result cap rewrites only the R marker and its T marker needs the nonce; the schema assertion filters names and runs inside the try before line 1; the five schemas match the output.

## Second review

The implementation session reviewed the same commit independently (2026-12-13), each finding
reproduced in a throwaway clone of `main`. Its findings, and where each is handled:

| # | Finding | Handled by |
|---|---|---|
| R1 | `__a4s.api.mustInsert` and the A4S aliases write unseen by the write rules. | B-227 (folded into its current round, every profile) |
| R2 | Without knowledge, the capability record survives a build change. | FIX-005 (finding 3 above) |
| R3 | `--scope ""` posts to global but is judged as a non-global scope. | FIX-019 |

# RETRO-7cc37a4 — retroactive review record

- **Commit:** `7cc37a484805bb65ab0118d45e1250fcda2a5bf3` — OD-15: The history keeps every entry; no automatic pruning
- **Reviewed patch-id:** `1cebaefb68494a3fa623e2eaa4bbb477ac433099` (`git patch-id --stable`)
- **Paths:** `src/history.ts`, `test/history.test.js`, README, SECURITY.md, `docs/threat-model.md`, CHANGELOG
- **Why:** OD-38 (C16) lists this commit among the changes that reached `main` without an
  independent review; the owner's commits are no exception.
- **Reviewer:** an independent code-review agent (its own context, not the session that wrote
  the commit), 2026-12-13; the commit's diff and the code it left on today's `main` (`e15bd74`)
- **Verdict:** changes, round 1: findings that are still live are filed below; nothing needs
  the commit itself to change

| # | Severity | Finding | Today and where it is handled |
|---|---|---|---|
| 1 | medium | Without the 50 MB cap, `history list`, `show` and `purge` read the whole file into one string and fail past V8's 512 MiB limit; a full purge, the only removal left, failed with them (exit 70). | fixed by 9e2513f (B-252: no stored values, reads in 64 KiB chunks, a purge counts bytes); the remaining cost of reading the whole file for `list`/`show` is B-294 (HISTORY-SEGMENTS, OD-31; filed with the iteration-2 batch) |
| 2 | low | The threat model's SEC-R-17 still counts the removed retention as a mitigation of unbounded history. | SECURITY.md fixed by 9e2513f; `docs/threat-model.md` still live: B-512 (amended) |
| 3 | low | `--help`, `history --help`, docs/agents.md and the threat model's asset A7 still call the history "the local audit trail". | still live: B-512 (amended); AGENT-HELP and B-502 keep the wording |

**Checked and fine:** the commit matches OD-15 (nothing expires by age or size; R-12 superseded); removing the prune also removed an unlocked rewrite that could drop a concurrent line and a crash on an unparseable first line; only `history list`, `show` and `purge` read the file; the OD-15 test fails on a revert.

## Second review

The implementation session reviewed the same commit independently (2026-12-13), each finding
reproduced in a throwaway clone of `main`. Its findings, and where each is handled:

| # | Finding | Handled by |
|---|---|---|
| H1 | An entry appended to a line without a final newline is hidden, then deleted by `purge --before` or the sweep. | FIX-022 |
| H2 | "audit trail" wording. | B-512 (finding 3 above) |

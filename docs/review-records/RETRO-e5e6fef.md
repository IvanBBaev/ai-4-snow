# RETRO-e5e6fef — retroactive review record

- **Commit:** `e5e6fef1fdce898e5bdb0c4a572e5ef1bfef80d0` — B-403: Agent install and uninstall with hash-marked skill files and AGENTS.md block
- **Reviewed patch-id:** `982348123b2e493e39afe9a7fe7fb68d26710c17` (`git patch-id --stable`)
- **Paths:** `src/agent-install.ts`, `src/cli.ts`, `src/output.ts`, `eval/drivers/*.mjs`, `eval/run.mjs`, two schemas, `package.json`, README, CONTRIBUTING
- **Why:** OD-38 (C16) lists this commit among the changes that reached `main` without an
  independent review; `agent-install.ts` is on its review paths.
- **Reviewer:** an independent code-review agent (its own context, not the session that wrote
  the commit), 2026-12-13; the commit's diff and the code it left on today's `main` (`e15bd74`)
- **Verdict:** changes, round 1: findings that are still live are filed below; nothing needs
  the commit itself to change

| # | Severity | Finding | Today and where it is handled |
|---|---|---|---|
| 1 | high | Install and uninstall read, write and delete through symbolic links: a committed `AGENTS.md -> ../../.aws/credentials` is printed by `--dry-run` and copied whole into a regular file by install; linked folders send writes or folder removals outside the project. | fixed by 70ef99b (B-254: every path component below the named folder is checked with `lstat`, links refused) |
| 2 | medium | A non-UTF-8 AGENTS.md (cp1252 or UTF-16 as Windows PowerShell 5.1 saves it) is silently corrupted outside the markers, and the `--dry-run` diff shows those lines as unchanged; uninstall cannot restore them. | still live: FIX-013 |
| 3 | low | Local file-system errors (EACCES, ENOTDIR) exit 70 `internal`, and a failure part-way through hides what was already written. | still live: B-288 (amended: `agent install` and `uninstall` report `io` and the changes already applied) |
| 4 | low | `uninstall` does not restore AGENTS.md byte for byte: a missing final newline is added, and a file that held only blank lines is deleted. | still live: FIX-013 |
| 5 | low | No test pins the uninstall of an edited block, a start marker without its end, or the removal of a marked file the package no longer ships. | still live: FIX-013 |
| 6 | low | On Windows a CRLF checkout counted as changed, and a failed rename left a stray temp file. | fixed by 70ef99b (B-254) |
| 7 | low | The eval drivers' blanket approval also covers `agent install` and `uninstall`, which write to the evaluator's real home. | still live: B-418 (amended: every driver mode denies `ai-4-snow agent`) |

**Checked and fine:** targets come from a fixed list with fixed names, and no crafted path escapes the named folder; a foreign file at an install path stops the install before anything is written; uninstall removes only marked files whose hash matches and lists the others; install is idempotent across line endings; an unfinished block exits 64 and writes nothing; the installed skill adds only `metadata.ai4snow-version` and edits no agent settings; the eval install writes no block and nothing to HOME; exit codes and both schemas match the output.

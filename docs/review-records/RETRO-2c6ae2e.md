# RETRO-2c6ae2e — retroactive review record

- **Commit:** `2c6ae2e4fcb0b656f729a3e8bf54f1ebb233f689` — B-405: Add doctor: offline setup checks with an opt-in probe
- **Reviewed patch-id:** `33a036f4924206e8492cced690dd42c343cfe2e2` (`git patch-id --stable`)
- **Paths:** `src/doctor.ts`, `src/agent-install.ts`, `src/cli.ts`, `src/output.ts`, `schemas/doctor.v1.json`, SKILL, README, SECURITY.md, `docs/threat-model.md`
- **Why:** OD-38 (C16) lists this commit among the changes that reached `main` without an
  independent review; `doctor.ts` is on its review paths.
- **Reviewer:** an independent code-review agent (its own context, not the session that wrote
  the commit), 2026-12-13; the commit's diff and the code it left on today's `main` (`e15bd74`)
- **Verdict:** changes, round 1: findings that are still live are filed below; nothing needs
  the commit itself to change

| # | Severity | Finding | Today and where it is handled |
|---|---|---|---|
| 1 | medium | A password written into `SN_INSTANCE` (`https://admin:<password>@<host>`) is printed by `doctor --offline`'s `profile` check (auto-approved under R-09); every `normalizeBaseUrl` message repeats the raw value, and so do `instances` and the errors of `run` and `probe`. | still live: FIX-014 |
| 2 | medium | A forged marker with an older version turns a tampered skill copy or AGENTS.md block into an "outdated" warning with exit 0: the marker's hash is written by whoever writes the file, so it proves nothing for a version that was never published. | still live: FIX-015 |
| 3 | medium | On Windows, `permissions` says "private to you" for a profile every user can read: the broad-principal pattern is English only, and an explicit entry on a path with a space is missed. | still live: FIX-016 |
| 4 | medium | `ca` and `node-options` rate an environment-chosen CA store (`--use-openssl-ca` with `SSL_CERT_FILE`) and `--tls-keylog` (TLS secrets written to a file) as ok. | still live: FIX-017 (B-227 refuses only `--require`, `--import`, loaders and `--inspect*`, and only on protected instances) |
| 5 | low | Moving the folders into the working folder through `XDG_*` or `LOCALAPPDATA` passes `folders`, while the same move through `AI4SNOW_HOME` warns. | still live: FIX-018 |
| 6 | low | The `proxy` check prints the user name and the start of the password as the proxy's host when the password holds an unencoded `/`, `?` or `#`. | still live: FIX-001 (amended) |
| 7 | low | The `knowledge` check can still move a flat layout, which writes files, when a failed migration left an empty `builds/`. | still live: FIX-018 |
| 8 | low | A failed check exits 64 with no `failure` field, against R-01, the README and the SKILL exit table. | superseded by OD-32 (exit 2, `failure: "setup"`): B-280 |
| 9 | low | `--use-system-ca` is reported as unsupported on Node versions that support it. | still live: FIX-018 |
| 10 | low | `shadowing` fails on a folder named `ai-4-snow` in the working folder, which no shell runs. | still live: FIX-018 |

**Checked and fine:** no request without `--online`, which needs an explicit `-i`; protected profiles need the confirmation and `--reason` before any request and are refused in CI; the probe posts no script, so it leaves no execution-history row; `SN_PASSWORD` is only checked for presence and `NODE_OPTIONS` values are never shown; offline `doctor` writes no profile, history, permission or skill file (apart from finding 7); POSIX permissions are checked on the folder and every `.env` file; every check has a pass case and a fail or warn case, and every document validates against its schema.

## Second review

The implementation session reviewed the same commit independently (2026-12-13), each finding
reproduced in a throwaway clone of `main`. Its findings, and where each is handled:

| # | Finding | Handled by |
|---|---|---|
| D1 | A password in `SN_INSTANCE` is printed. | FIX-014 (finding 1 above; it also strips a query) |
| D2 | `doctor --offline` writes files, and `-i` is not validated: `-i ../../../x` moved files outside the data folder. | FIX-023 (with finding 7 above) |
| D3 | `doctor` follows links in the working folder, walks them and prints their file names. | FIX-024 |
| D4 | Folders moved into the repository through `XDG_*` or `LOCALAPPDATA` pass. | FIX-018 (finding 5 above) |
| D5 | The Windows permission check knows only English account names and skips the first entry on a path with a space. | FIX-016 (finding 3 above) |
| D6 | An unreadable profile, folder or skill file ends `doctor` with exit 70. | FIX-018 |
| D7 | `doctor --online` skips the proxy guard. | FIX-001 |
| D8 | `--tls-keylog` and `--openssl-config` pass the node-options check. | FIX-017 (finding 4 above) |

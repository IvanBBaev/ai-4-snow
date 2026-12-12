# ai-4-snow — productization roadmap (npm package, Windows, every AI coding agent)

Status: draft 2026-12-12 · owner decisions in Phase 0 are open.
Baseline: v0.1.0 on `main` (85f0e6f) — CLI `run`/`probe`/`instances`/`add`/`use`/`guide`,
multi-instance profiles, instance knowledge (`discover`, `kb`), 36 tests, macOS only so far.

Hard constraints (owner):
- **No MCP** in any form. Plain CLI + direct HTTP (login.do → sys.scripts.do).
- **Agent-neutral**: GitHub Copilot is a first-class consumer; the same package must
  work with Claude Code, Codex, Cursor, Windsurf, Gemini CLI, Cline, Roo, Continue, …
- **Windows** must work as well as macOS/Linux (tested on the owner's Windows machine).

Release gate for every item: `npm run check` green on macOS + Windows + Linux (CI matrix).

Design documents (`docs/`):
- [DESIGN-REVIEW.md](DESIGN-REVIEW.md) — review of v0.1.0: correctness, performance/token,
  security, DX findings with priorities.
- [DESIGN-CORE-IMPROVEMENTS.md](DESIGN-CORE-IMPROVEMENTS.md) — detailed designs for the
  accepted review items and phases 1–4 (wrapper v2, read-only mode, keyring, session reuse,
  output v2, `--file`/`--update-set`, login classification, `agent install`, `doctor`).
- [DESIGN-INSTANCE-ANALYSIS.md](DESIGN-INSTANCE-ANALYSIS.md) + `analysis/01…06` — instance
  analysis and documentation (Phase 6).

---

## Phase 0 — Owner decisions (blocking publish, not development)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | Distribution | public npm `ai-4-snow` · scoped `@ivanbbaev/ai-4-snow` · private (GitHub Packages) | Develop + test from `npm pack` tarball first; decide public/private before 1.0 |
| D2 | Ownership / IP | personal project vs. Nuvolo work product | Clarify before any public release (it was exercised on a Nuvolo instance) |
| D3 | License | MIT · Apache-2.0 · proprietary | MIT if public |
| D4 | Trademark | "snow" in name, no ServiceNow logo | Keep name; add "not affiliated with ServiceNow" disclaimer |
| D5 | Node support | 22 LTS + 24 | `engines: >=22.12` |
| D6 | GitHub repo | create private `IvanBBaev/ai-4-snow` now | Yes — needed for CI matrix (Windows runners) |

---

## Phase 1 — Cross-platform core (Windows-ready tarball)  ← milestone M1

1. **Config location per OS** — Windows `%APPDATA%\ai-4-snow`, macOS/Linux
   `$XDG_CONFIG_HOME/ai-4-snow` or `~/.config/ai-4-snow`; `AI4SNOW_HOME` still overrides.
2. **stdin** — replace `readFileSync(0)` (EOF/EAGAIN problems on Windows pipes) with an
   async stream read. Guide: always pass a script *file* (PowerShell has no `<` redirect).
3. **Credentials in the OS store** — `@napi-rs/keyring` as an *optional* dependency
   (prebuilt for win/mac/linux x64+arm64, no node-gyp): Windows Credential Manager,
   macOS Keychain, libsecret. New `ai-4-snow login -i <name>` (hidden prompt, human-only).
   Fallbacks: `AI4SNOW_PASSWORD_<NAME>` env var (CI), then the `.env` file with a warning
   on Windows (POSIX 0600 is not enforced there). `instances` shows the password source.
4. **Console encoding** — verify Cyrillic/UTF-8 output in PowerShell 5.1, PowerShell 7,
   cmd, Git Bash and inside agent terminals; if any mangles it, emit ASCII-safe JSON
   (`\uXXXX`) by default.
5. **Line endings** — `.gitattributes` (`* text=auto eol=lf`); accept CRLF script files and
   keep reported line numbers correct (test).
6. **Proxy / corporate TLS** — document `NODE_USE_ENV_PROXY=1` + `HTTPS_PROXY`/`NO_PROXY`
   and `NODE_OPTIONS=--use-system-ca`; detect and report in `doctor` (no new deps).
7. **Portable tests** — skip POSIX-mode assertions on win32; no shell-specific test globs.
8. **Recorded fixtures** — sanitized real `sys.scripts.do` / `login.do` responses captured
   from ven03019 as parser fixtures (guards against UI changes; note Australia already
   ships `sys.scripts.modern`).
9. **CI** — GitHub Actions matrix `{ubuntu, macos, windows} × {Node 22, 24}`:
   lint, typecheck, tests, then **pack smoke test** (`npm pack` → install tarball into a
   temp prefix → `ai-4-snow --version`, `guide`, `instances` with a temp `AI4SNOW_HOME`).
10. **Lint/format** — eslint + prettier (workspace standard), c8 coverage.

**M1 exit:** CI green on all three OSes; owner installs the tarball on the Windows machine
and passes the Windows acceptance checklist (end of this file) up to "Copilot".

---

## Phase 2 — Safety model (must land before any publish)  ← milestone M2

1. **Read-only by default** — static write detector (insert/update/deleteRecord/
   deleteMultiple/updateMultiple/setWorkflow/savePreference/RESTMessageV2/GlideEncrypter/
   `eval`…) refuses without `--write`. Documented as an accident guard, not a boundary.
2. **Sandbox** — verify on a dev instance (owner-approved test) whether the form's
   `sandbox` option blocks DB writes; if it does, read-only runs execute in sandbox.
3. **Protected instances** — writes need `--allow-protected --write`; `discover` needs
   `--allow-protected`; history stores no results for protected instances.
4. **History** — retention (`AI4SNOW_HISTORY_DAYS`, default 30), `AI4SNOW_HISTORY=off`.
5. **SECURITY.md** — threat model: the channel is an admin "root shell" above ACLs
   (GlideRecord ignores ACLs; verified on ven03019), prompt injection via instance data,
   data leaving to the model provider, MFA/SSO impossibility; recommended setup
   (dedicated account, sub-prod only, auto-approve only read-only commands).

---

## Phase 3 — Every AI coding agent  ← milestone M3

1. **Single source of truth** — `agent/SKILL.md` ships in the package; `ai-4-snow guide`
   prints the version matching the installed CLI. Guide becomes shell-neutral (no bash-isms:
   no heredocs, `<`, `2>/dev/null`; "write the script with your file tool, pass the path").
2. **`ai-4-snow agent install <target> [--project | --user]`** (+ `agent list`,
   `agent uninstall`), idempotent, marker-delimited blocks, version-stamped files:

   | Target | Project | User | Mechanism |
   |---|---|---|---|
   | Shared Agent Skills | `.agents/skills/ai-4-snow/SKILL.md` | `~/.agents/skills/…` | Agent Skills (Copilot, Codex, Cursor, Gemini CLI, …) |
   | GitHub Copilot | `.github/skills/ai-4-snow/SKILL.md` | `~/.copilot/skills/…` | Agent Skills |
   | Claude Code | `.claude/skills/ai-4-snow/SKILL.md` | `~/.claude/skills/…` | Agent Skills |
   | AGENTS.md agents | block in `AGENTS.md` | — | Codex, Cursor, Windsurf, Roo, Zed, Copilot coding agent |
   | Gemini CLI | block in `GEMINI.md` | — | context file |
   | Cline | `.clinerules/ai-4-snow.md` | — | rules |
   | Continue | `.continue/rules/ai-4-snow.md` | — | rules |
   | Amazon Q | `.amazonq/rules/ai-4-snow.md` | — | rules |
   | JetBrains Junie | block in `.junie/guidelines.md` | — | guidelines |

   Paths differ by product surface and version — each row is **verified against the
   vendor's current docs and tested** (3.4) before it ships; unverified rows stay out.
3. **Auto-approve recipes (docs only — never edit the user's settings)**: VS Code
   `chat.tools.terminal.autoApprove` regexes approving `ai-4-snow (kb|instances|guide|probe)`
   and `run` *without* `--write`/`--allow-protected`; Claude Code permission rules; Cursor
   and Zed allowlists.
4. **Compatibility matrix** (`docs/agents.md`): each target × {Windows, macOS}: install →
   ask a natural question ("how many active incidents on <instance>?") → the agent does
   `kb` lookup → writes script → runs → answers. Record result + version tested.
5. **Machine-readable output contract** — JSON Schema for `run`/`probe`/`discover`/`kb status`
   output in the package (`schemas/`), referenced from the guide.

---

## Phase 4 — Product features (from the 2026-12-12 sessions)  ← milestone M4

1. **Token economy** — compact JSON by default (`--pretty` for humans); compile errors
   return only the error line + nearby source lines (no full echo); `--out <file>` for
   large results.
2. **Code deployment helpers** — `--file NAME=path` (file contents injected as `FILES.NAME`,
   no escaping), `--update-set <sys_id|name>` (selects it for the run, then restores the
   user's current application — `GlideUpdateSet.set` switches it, seen on ven03019).
3. **Knowledge freshness** — the run wrapper prints the build tag in a marker line (zero
   extra round trip); mismatch with the knowledge → `knowledge.stale` in the output.
   Incremental refresh via `sys_updated_on` since the last build. Add ACL summary
   (per table/operation, roles, admin_overrides), dictionary overrides, `kb code <sys_id>`
   (fetch one script body on demand).
4. **Analysis packs** — `ai-4-snow analyze <health|customizations|code-scan|security>`
   shipped as tested scripts (`analyses/*.js`), results via `--out`.
5. **`ai-4-snow doctor`** — Node version, PATH/shim, PowerShell execution policy, config
   location + credential source, proxy/CA, `probe` per instance, knowledge status,
   installed agent integrations and whether they match the CLI version.
6. **CLI polish** — `--version`, per-command `--help`, consistent exit codes documented.

---

## Phase 5 — Packaging & release  ← milestone M5 (1.0)

1. `package.json`: name/version/description/keywords/repository/license; `files`:
   `build`, `agent`, `analyses`, `schemas`, `README.md`, `LICENSE`, `CHANGELOG.md`;
   `engines`, `bin`; zero runtime deps except optional `@napi-rs/keyring`.
2. Docs: README quick start per OS, `docs/windows.md`, `docs/agents.md`,
   `docs/security.md`, CHANGELOG, CONTRIBUTING, disclaimer.
3. Pre-release for wider testing: `0.9.0-rc.N` under the `next` dist-tag (or tarball only,
   per D1).
4. Publishing: npm 2FA, trusted publishing (GitHub OIDC) with provenance, release on tag.
   **Every publish/tag needs the owner's explicit go.**

---

## Design review items (from DESIGN-REVIEW.md)

| Item | Where it lands | Pri |
|---|---|---|
| C1 scoped printer (`gs.print` vs `gs.info`) — verify live first | Phase 2 (wrapper v2, CORE §1) | P1 |
| C2 Java/Glide-safe JSON replacer | Phase 2 (CORE §1) | P1 |
| P4 compact output, P5 trimmed compile errors, P6 `--out` | Phase 4.1 (CORE §5) — pulled before publish | P1 |
| S1 read-only + `--write`, S2 keyring, S3 history retention | Phases 1.3, 2.1–2.4 (CORE §2, §3) | P1 |
| C3 login classification, C4 per-request timeouts | Phase 1 (CORE §7) | P2 |
| C6 dictionary overrides, C7 reference qualifiers / m2m | Phase 6 A1.2 (analysis/01) | P2 |
| P1 session reuse + S4 its safeguards | Phase 4 (CORE §4) | P2 |
| P7 knowledge staleness via meta marker | Phase 4.3 (CORE §1) | P2 |
| S5 aggregates-not-records rule, `--redact` | Phase 2.5 + guide | P2 |
| X1 `A4S` helpers, X2 `--scope <name>` | Phase 4 (CORE §1) | P2 |
| X5 `kb diff` | Phase 6 X1 (analysis/05) | P2 |
| P2 parallel discover sessions, P3 SQLite index, P8 incremental refresh | Phase 6 A1.3, A1.5, A1.6 | P3 |
| C5 cookie deletion, C8 protected flag hardening, X4 nightly PDI test, X6 slimmer package | Phases 1/5 | P3 |

## Phase 6 — Instance analysis and documentation  ← milestone M6

Design: [DESIGN-INSTANCE-ANALYSIS.md](DESIGN-INSTANCE-ANALYSIS.md) (overview) and
`analysis/01…06` (details). Delivery steps, sizes, dependencies and exit criteria:
[analysis/06-operations-and-quality.md §7](analysis/06-operations-and-quality.md).

| Step | Content | Size |
|---|---|---|
| A1.1–A1.6 | Snapshot v2: streaming + checkpoints, dataset catalogue v2 + redaction, SQLite index, code export + secret scan, incremental, parallel sessions | M/L/M/M/M/S |
| A2.1–A2.4 | Check engine + offline packs (structure, code regex, AST) | L/M/M/M |
| A3.1–A3.3 | Live checks (needs Phase 2 read-only mode) | M/M/S |
| A4 | Findings report with trends | S |
| D1–D4 | `document`: generated pages, ERD/state diagrams, AI work packets + cache, skill workflows | L/M/M/S |
| X1 | `kb diff` snapshot↔snapshot and instance↔instance | M |

Order: A1.1 → A1.2 → A1.3 → D1 → A2.1 → A2.2 → A4 → A1.4 → A2.3 → D2 → D3 → D4 → X1 →
A3.* → A1.5 → A1.6 → A2.4. Open owner questions: DESIGN-INSTANCE-ANALYSIS.md §11.

---

## Windows acceptance checklist (owner's Windows machine)

1. Node 22 LTS installed (`node -v`), fresh PowerShell 7 **and** Windows PowerShell 5.1 and cmd.
2. `npm i -g <path-to>\ai-4-snow-x.y.z.tgz`; `ai-4-snow --version` works in all three shells.
   If PowerShell blocks the `.ps1` shim ("running scripts is disabled"): use
   `ai-4-snow.cmd` or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` — `doctor` reports it.
3. `ai-4-snow add dev --host <host> --user <user>` → config lands in `%APPDATA%\ai-4-snow`.
4. `ai-4-snow login -i dev` → password in Credential Manager (`instances` shows `keyring`).
5. `ai-4-snow probe -i dev` → ok, knowledge auto-built (paths, ~40 MB, no long-path errors).
6. `ai-4-snow run query.js -i dev` with a CRLF file and Cyrillic output → correct JSON,
   correct line numbers on a thrown error.
7. `ai-4-snow kb table incident -i dev`, `kb search "work order"` → readable output.
8. Behind the corporate network/VPN: proxy + CA settings per `doctor`.
9. **Copilot** (VS Code agent mode): `ai-4-snow agent install copilot --user`, new chat,
   natural question → agent runs `kb` + `run` and answers; auto-approve recipe works for
   read-only commands and still prompts for `--write`.
10. Repeat 9 for the other agents installed on that machine (Claude Code, Cursor, …).

## Risks

- ServiceNow may change or retire the classic `sys.scripts.do` (Australia already has
  `sys.scripts.modern`) → parser isolated, recorded fixtures, smoke test per family release.
- SSO/MFA-only instances cannot use the channel (future: reuse a browser session cookie).
- Corporate policy may forbid automated background scripts on customer instances → protected
  flag + documentation; the owner decides per instance.
- Agent instruction locations churn quickly → `agent install` paths verified per release.

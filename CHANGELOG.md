# Changelog

All notable changes to ai-4-snow are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html): while on 0.x, a breaking change to
the CLI or its output contract bumps the minor version. The output contract carries its own
version (`"v": 1`). Backlog IDs refer to [docs/BACKLOG.md](docs/BACKLOG.md).

No version has been published or tagged yet; see [docs/RELEASING.md](docs/RELEASING.md).

## [Unreleased]

### Added

- Exit-code contract keyed to the agent's next action (0, 1, 2, 3, 4, 64, 70) and a JSON error
  envelope on every failure (B-002).
- Output contract v1: one compact JSON document per invocation, starting with
  `"v": 1, "command": …`, with JSON schemas under `schemas/` (B-003).
- `--version`, per-command options and help (B-009).
- Phase-aware outcome: `ran: yes | no | unknown`, and "outcome unknown" after the POST (B-005).
- Network errors report their cause code with a hint (B-006).
- Session cleanup: logout deadlines, signal handling and a server-side cancel on timeout (B-007).
- Script input from stdin or a file, with BOM, UTF-16 and CRLF decoding and a 5 MB cap (B-008).
- Stdout cap with a spill file, `--out`, and trimmed compile errors (B-014).
- Config and data folders per OS, a `migrate` command and permission checks (B-104).
- Own HTTPS transport: per-request timeouts, `HTTPS_PROXY`/`NO_PROXY`, extra CA certificates,
  and a guard against disabled TLS verification (B-105).
- Pure-ASCII JSON with `--ascii`, agent-facing stderr, and progress on a TTY only (B-106).
- Knowledge generations with an atomic pointer and a per-instance discover lock (B-107), and an
  `instance.json` identity in every knowledge build (B-301).
- Login and form classification, with a backoff after authentication failures (B-108).
- History v2: write-ahead entries, attribution fields, results only by policy, retention and
  `history purge` (B-211).
- Script analyzer (vendored acorn): parse, walk, scopes and abstract values, an effect catalogue,
  a pre-run policy engine with tiers, write-safety rules with an update-set guard, a fallback
  scanner and a fail-closed path (B-201–B-205, B-207, B-209), and an encoded-query parser
  (B-314).
- Wrapper v2 for the global scope: result replacer, chunked results and a meta marker (B-217).
- Live identity and staleness: every run's meta marker reports `instance_name`, `instance_id`
  and the session domain (property and session reads only); `run` and `kb status` carry
  `kb.stale`, the kb tag shows `stale=no|identity|build|schema|age`, and `live.json` /
  `STALE.md` sit in the instance's knowledge folder. A suspected clone makes `kb` exit 64
  until a rebuild (B-312).
- Snapshot datasets v2: reference qualifiers and `document_id` fields, more code metadata
  (no script bodies), flow triggers, REST resources and messages (hosts only), database views
  and remote-table markers; `kb table` shows a view's joined tables (B-606).
- Development: CI matrix on Linux, macOS and Windows (B-101), pack smoke in every supported shell
  (B-103), replay fixtures with a sanitizer and a guard (B-109), static and contract guards
  (B-110), the opt-in live test tier (B-111), a synthetic snapshot and a knowledge benchmark
  (B-309), a fake Glide runtime for tests and agent evals (B-407), and a committed decisions
  log (B-113).

- Data-exposure rules `DATA-SECRET-FIELD` (secret-named fields, `getDecryptedValue()`),
  `DATA-SECRET-PROPERTY` and `DATA-CREDENTIAL-TABLE` (tier X), and secret redaction of `result`
  and `logs` on stdout, spill files and history, reported as `redactions: n`; only
  `--allow DATA-SECRET-FIELD` turns it off for one run, never on a protected instance or in
  history (B-216).
- `skills/ai-4-snow/glide-reference.md`, a compact ES5 Glide reference (GlideRecord,
  GlideAggregate, encoded queries, GlideDateTime, getValue vs getDisplayValue, ES5 traps) that
  SKILL.md links to and `ai-4-snow guide glide` prints (B-402).
- `agent install` / `agent uninstall`: puts the skill into the user-level skill folders of the
  detected agents (or, with `--project <dir>`, a repository skill folder and a marked
  `AGENTS.md` block); every written file and block carries a version and sha256 marker;
  idempotent, `--dry-run` shows the diff, and uninstall removes exactly what was written (B-403).
- `docs/agents.md` (supported environments, per-agent install and auto-approve recipes) and
  `agent recipe <agent>`, which prints an agent's recipe as JSON with the snippet in its native
  format; recipes approve only `kb`, `instances`, `guide` and (where write flags can be
  excluded) `check`, never `run`, and are marked untested (B-404).
- `doctor [-i <name>] [--online]`: checks Node, the folders and profile permissions, the old
  layout, TLS, CA and proxy settings, `NODE_OPTIONS`, cwd shadowing, installed skill copies
  (tampered, outdated or foreign), the default instance, each profile, the auth backoff and the
  knowledge's staleness; exit 64 when a check fails. Offline by default; `--online -i <name>`
  adds a probe through the usual protected confirmation (B-405).

### Changed

- `kb table` prints the table card (≤ 4k tokens): every field in a dense signature with the
  dictionary overrides applied, choices, references and logic, with long lists in parts read with
  `kb table <table> --part <part>` (fields, choices, refs-in, children, logic) (B-603).
- `run` and `probe` no longer build instance knowledge on first use; only an explicit
  `discover` does (B-010).
- New profiles are protected by default; protected gating is fail-closed and steers to the
  human (B-011).
- Non-global `--scope` runs are refused for now, and scripts are ES5 everywhere (B-016).
- The default timeout is 110 s instead of 300 s (B-005).
- `agent/SKILL.md` rewritten for the current CLI: hard rules first, knowledge lookups and
  staleness, the analyzer gate, approved writes, an `.ai4snow/` scratch folder; a test keeps its
  size, front matter, exit table and read-only examples in check (B-401).
- The agent guide moved to `skills/ai-4-snow/SKILL.md`, the Agent Skills layout whose folder
  matches the skill name; the package ships `skills/ai-4-snow/` instead of `agent/` (B-403).

### Fixed

- Result parsing accepts only one result, marked with a per-run nonce, and keeps a
  non-breaking space as U+00A0 (B-013).
- A local failure after the script ran no longer changes the reported outcome (B-004).
- Discovery validates every page, enforces knowledge invariants and guards the pager (B-015).

### Security

- Instance hosts and profile names are validated (B-012).
- Installs never run package scripts (`.npmrc`), and CI actions are pinned to commit SHAs
  (B-101).

## [0.1.0] - 2026-12-12

First working version. Never published to npm and never tagged.

### Added

- `run`: signs in through `login.do`, posts the script to Scripts - Background
  (`sys.scripts.do`) and prints one JSON document with the returned value, logs and errors.
  Nothing is installed on the instance.
- Several instances, one profile file each, with a protected flag and explicit selection.
- A local run history.
- Instance knowledge: `discover` pages through the scope, table, dictionary, choice and code
  tables and stores them locally; `kb table` and `kb search` read them.
- The agent guide `agent/SKILL.md`, printed by `ai-4-snow guide`.

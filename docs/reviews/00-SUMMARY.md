# Senior review summary — ai-4-snow v0.1.0

Date: 2026-12-12 · Baseline: `main` @ ff65d8b (v0.1.0) · Author: lead architect (consolidation of
the eight role reviews in this folder). Nothing was run against any instance.

How to use this file:

- The **backlog** is [../BACKLOG.md](../BACKLOG.md). Claimable status lives in the
  [ROADMAP work-items table](../ROADMAP.md#work-items-claimable).
- §4 holds the **lead resolutions** (R-xx). They are binding for every backlog item.
- §5 holds the **owner decisions** (OD-xx). Only Ivan decides them. An item that depends on an OD
  stays blocked until he marks that OD `done` in the ROADMAP table.
- The eight role reports are the evidence. A session reads only the sections its item cites.

Facts verified by the lead (treat as true):

- `@servicenow/sdk` 4.15.0 (MIT, npm, 2026-12-10) ships `now-sdk exec`. It runs scripts through
  `sys.scripts.do` and adds `--reason` (Script Execution History), rollback on by default,
  `--scope` by name, `--file` and its own agent rules.
- C1 is confirmed live. In a scoped run, any access to `gs.print` throws a Java exception that
  escapes `try/catch`, so the printer must be chosen by scope.

---

## 1. Roles and why each was chosen

| # | Role | Prefix | Why this role |
|---|---|---|---|
| 01 | ServiceNow platform architect | ARCH | The product sits on an undocumented UI page and on platform behaviour: MFA, role gating, transactions, update-set capture, scoped logging, domain separation. A PDI test shows none of it. |
| 02 | Application security engineer | SEC-R | An LLM drives an admin "root shell" above ACLs and reads untrusted instance text. This needs a threat model, not a feature list. |
| 03 | Node/TypeScript CLI engineer | ENG | It is an npm CLI for Windows, macOS and Linux behind corporate proxies. Its exit-code and JSON contract is the product interface. |
| 04 | AI-agent integration / DX | AGT | The users are agents, and Copilot is first-class. This covers skill text, tool timeouts, truncation, sandboxes, auto-approve recipes and evals. |
| 05 | QA / test architect | QA | It defines the release gate, the test tiers, recorded platform fixtures, the live tier and the agent evals. |
| 06 | Product and governance | PRD | It covers positioning against the official SDK, the ITGC/CAB view of "AI with admin", the MVP cut and the publish blockers (IP, identifiers). |
| 07 | Script analyzer (owner-requested) | SAN | The owner asked for a designer of the pre-run analysis. The analyzer replaces the regex write guard and serves as the code-scan core. |
| 08 | Knowledge designer (owner-requested) | KNW | The owner asked for a designer of MD + Mermaid instance knowledge that keeps several instances strictly apart. |

## 2. Verdicts

- **01 Platform.** The transport is sound, but the docs assume a platform that is gone. Since
  Yokohama, local logins need MFA, the page is gated by `glide.script_processor.admin`, and
  Zurich adds Scripting Governance. Writes are not atomic, timeouts do not cancel, update sets
  capture the human's work, the sandbox silently ignores writes, and scoped `gs.info` persists
  to syslog. All of it must be designed in before publish.
- **02 Security.** Not ready for public npm. Every control (protected flag, `--allow-protected`,
  planned `--write`, config dir, plaintext password, keyring, static guard) can be operated by the
  agent, which reads attacker-reachable text. Four blockers. Controls must be split into
  server-enforced, human-gated (literal flags) and accident guards, and labelled honestly.
- **03 CLI.** The core is clean (pure parsers, injected fetch, zero deps, 36/36 green). The
  agent-facing contract is broken at the edges: wrong exit codes, results lost on a history
  failure, "did not run" after the POST, the hidden undici 300 s cap, no proxy, Windows
  encodings and stdin. All are S/M fixes that need no dependency. Do them before keyring,
  session reuse and agent install.
- **04 Agents.** "CLI + one skill + local knowledge" is the right agent-neutral design: about 90
  always-on tokens against 4–8k for MCP-style tools. It is not yet safe for mid-tier models or
  auto-approve. The refusal text coaches the bypass. Hidden discovery collides with tool
  timeouts. Output is unbounded. The skill teaches syntax, not Glide. The planned recipe
  auto-approves writes.
- **05 QA.** The gate is green and the parser tests are good. Effective coverage is about 77 %,
  because the CLI, history and discover are untested. Four contract defects were reproduced.
  There is no CI, no recorded platform response, no live tier and no eval. Do not publish until
  the high findings and the Phase 1/2 DoD hold.
- **06 Product.** A conditional go, with a repositioning. `now-sdk exec` commoditised
  "run a background script"; the defensible product is the read-only, metadata-only instance
  knowledge layer for agents. MFA limits the market to PDIs and lax sub-prod instances. Employer
  identifiers and unresolved IP block any publish. Freeze Phase 6.
- **07 Analyzer.** It proposes an AST analyzer (vendored acorn, effect catalogue, R/W/X tiers,
  knowledge-backed checks) that refuses before anything is sent: exit 3 plus a `next` sentence.
  It is an accident guard, not a boundary. Its value is that every capability above "read" is
  unlocked by a visible command-line flag. The MVP is about 8 sessions.
- **08 Knowledge.** Knowledge is keyed by profile name, is not bound to a host and carries no
  instance identity, so mixing instances is easy today. The proposal: a host-derived instance
  key, a tag line on every output, `kb` as the only sanctioned reader, run-time mismatch checks,
  bounded table cards, and Mermaid only where shape carries the information.

## 3. Cross-cutting themes and dedup map

The same issue, raised by several roles, maps to one backlog item.

| # | Theme | Duplicate findings | Backlog |
|---|---|---|---|
| T1 | Outcome after the POST is unknown, but reported as "did not run" | ENG-03 = QA-04 = ARCH-03 = AGT-02 (part) = SEC-R-05 (part) = ENG-04 (classification) | B-005 |
| T2 | A local failure after the run masks the result | ENG-02 = QA-03 = AGT-02 | B-004 |
| T3 | Exit codes and JSON-on-stdout contract | ENG-01 = QA-02 = AGT-11 = ENG-11 = AGT-18 = QA-11 (schemas) = P4 | B-002, B-003 |
| T4 | Implicit discovery on first `run` and on `probe` | ENG-09 = AGT-03 = ARCH-10 = PRD-09 = QA-11 (probe) = SEC-R-26 = AGT-16 (probe) | B-010 |
| T5 | Protected gating is fail-open and coaches the bypass | SEC-R-02 = AGT-01 = PRD-18 = ARCH-10 (`add`) = C8 | B-011, B-226 |
| T6 | Read-only is advisory; the planned recipe auto-approves `run` | SEC-R-04 = PRD-06 = AGT-16 = ARCH-06 = S1 = SAN §4.2 (claim rejected) | B-210, B-221, OD-07, B-222, B-404 |
| T7 | MFA makes local login unusable on current releases | ARCH-01 = PRD-02 = SEC-R-09 = C3 | B-108, B-223, OD-05, B-224 |
| T8 | Scoped runs are broken and the docs advertise them | C1 = PRD-08 = AGT-09 = ARCH-07 = ARCH-21 | B-016, B-219, B-220 |
| T9 | Untrusted instance data and data egress | SEC-R-01 = AGT-05 = PRD-10 = SEC-R-17 = SEC-R-12 = S5 = KNW §8.4 | B-016, B-214, B-216, B-211, B-227, B-401 |
| T10 | Credentials are readable by the agent and not bound to a host | SEC-R-03 = AGT-07 = S2 = SEC-R-13 | B-012, B-104, B-225, B-226, B-404 |
| T11 | Knowledge swap is not atomic and has no lock | ENG-10 = QA-16 = AGT-20 | B-107 |
| T12 | Timeouts, logout and cancellation | ENG-04 = ENG-16 = ENG-22 = ARCH-04 = SEC-R-05 = C4 | B-005, B-007, B-105 |
| T13 | Attribution and audit trail | PRD-07 = SEC-R-06 = ARCH-15 = ENG-26 = PRD-23 | B-211, B-215 |
| T14 | Windows storage location and ACLs | ENG-13 = SEC-R-14 = AGT-07 (root) = KNW §2.1 | B-104 |
| T15 | Instance names unchecked or non-portable | ENG-15 = SEC-R-18 = KNW-01 (G5) | B-012 |
| T16 | Result markers can be forged | SEC-R-11 = QA-21 | B-013 |
| T17 | Knowledge identity, clones and staleness | ARCH-16 = KNW-02/05/17 = P7 = ARCH-20 | B-301, B-305, B-312 |
| T18 | Schema preflight vs knowledge-backed analyzer rules | KNW-19 = SAN-17 = AGT-08 (part) | B-315 |
| T19 | No measured agent behaviour | AGT-22 = QA-10 = PRD-21 | B-406–B-409 |
| T20 | No recorded platform responses or live tier | QA-05 = QA-20 = X4 = ROADMAP 1.8 | B-109, B-111, B-114 |
| T21 | `kb` is the largest token cost | AGT-14 = KNW-11 = P3 | B-310, B-602 |
| T22 | Rollback off by default for writes | ARCH-13 = SEC-R-24 = PRD §4.1 | B-210 |
| T23 | Script input on Windows (encodings, stdin) | ENG-07 = ENG-08 = QA-23 = AGT-13 | B-008 |
| T24 | Unbounded output | AGT-04 = P6 = SEC-R-17 (cap) | B-014 |
| T25 | Analysis overlaps platform scanners; scope too large | ARCH-17 = PRD-11 | OD-13 |
| T26 | Employer identifiers in committed docs | PRD-03 = SEC-R-21 | OD-04, B-504 |

## 4. Contradictions and lead resolutions

"Lead" = decided here and binding for the backlog; Ivan may overturn it (B-113 records it in
`docs/DECISIONS.md`). "OD" = only the owner decides.

| # | Conflict | Resolution | By |
|---|---|---|---|
| R-01 | Exit code for a blocked script: SAN §2.1 proposes 3, CORE §2 uses 64. ARCH-03 also wanted 3, but for "unknown outcome". QA Q5 and AGT-01 ("3 or 64" for protected) | The contract is keyed to the agent's next action. **0** ok. **1** script ran and failed (fix, retry). **2** did not run, proven before execution (report; never "may have run"). **3** not sent: the script must change or the user must decide (`blocked`, `protected`). **4** outcome unknown: the POST was sent with no parseable result (`unknown`, or `timeout` after the POST); never re-run a write. **64** usage, config or input. **70** internal. Every exit prints one JSON document on stdout. | Lead |
| R-02 | Human-only TTY `login` (CORE §3, SEC-R-03) vs "no interactive prompts" | The rule covers agent-facing commands. `login`, `logout --forget-password`, `approve` and `purge` are human setup commands. On a non-TTY stdin they exit 64 with JSON, and they never appear in SKILL.md. A TTY check is a convention, not a boundary (the Copilot terminal is a pty). | Lead |
| R-03 | C1 (use `gs.info` in scoped runs) vs ARCH-07 (`gs.info` persists results into syslog) | Until B-220, `--scope` is refused for non-global scopes (B-016). B-219 spikes "global wrapper, scoped body" via `GlideScopedEvaluator`. Fallback: `gs.info`, capped at 64 KB, `persistedToSyslog:true`, never chunked into syslog. The replacer uses no Java reflection. | Lead (spike needs OD-06) |
| R-04 | Sandbox semantics: ARCH-06 (writes silently ignored) vs CORE §2's test plan ("expect refusal"); SAN §4.2 says the analyzer makes `run` auto-approvable | The CORE §2 layer-2 test plan is replaced by the ARCH-06 two-sided matrix plus the SEC-R-04 `snc_read_only` cases ("effect absent afterwards"). The sandbox is never the default until the matrix passes. The analyzer stays an accident guard. `run` is auto-approvable only when `readOnly:"server"`. | OD-07 (after B-221) |
| R-05 | Discovery on first use (v0.1 feature, ROADMAP checklist item 5) vs opt-in (six reviews) | `run` and `probe` never discover. Knowledge is built only by an explicit `discover`. The output says `knowledge.status:"missing"` with a hint that asks the user. | Lead |
| R-06 | Session reuse (CORE §4, P1) vs PRD-15 / SEC-R-16 / ENG-28 | Not in 1.0. Later, opt-in, never on protected profiles (B-801). The only exception is the human MFA session of B-228, if OD-11 picks it. | Lead |
| R-07 | `%APPDATA%` (ROADMAP 1.1, CORE §8) vs `%LOCALAPPDATA%` (SEC-R-14) vs a split (ENG-13) | Windows: everything under `%LOCALAPPDATA%\ai-4-snow` (profiles hold credentials until B-225; nothing should roam). Linux: XDG config, data and state. macOS: `~/.config/ai-4-snow` for config, `~/.local/share/ai-4-snow` for data (this settles KNW Q3). The knowledge root never shares a parent with `instances/`. Legacy dirs are migrated by a human. | Lead |
| R-08 | `add` defaults to unprotected (today) vs protected (SEC-R-02, PRD-18) vs "flag required" (ARCH-10) | Protected by default; `--unprotected` opts out; parsing is fail-closed. | Lead |
| R-09 | ROADMAP 3.3 recipe (auto-approve `probe` and `run` without `--write`) | Auto-approve only `kb`, `instances`, `guide`, `check` and `doctor --offline`. `run`, `probe` and `discover` ask. Deny `add`, `use` and reads of `instances/`/`history/`. `run` is auto-approved only for `readOnly:"server"` (after OD-07). `--force`, `--allow` and `--write` count as write flags. | Lead |
| R-10 | Regex guard (CORE §2, ROADMAP 2.1) vs AST analyzer (07); "zero runtime deps" vs vendored acorn | The analyzer supersedes the regex guard. Vendored acorn (MIT, committed under `vendor/`, hash-pinned) keeps `dependencies` empty and is accepted. | Lead (owner may veto before B-201) |
| R-11 | Meta marker on every run: CORE §1 (MAX over `sys_dictionary`) and KNW L2 vs ARCH-20 | Per run, only cheap property reads (build tag, instance name/id, scope). The dictionary fingerprint is computed once per `discover`. | Lead |
| R-12 | History content: ROADMAP/CORE (full results) vs SEC-R-17, PRD OD-9, SAN §7.4 | Default: script + metadata + `resultSha256`/`resultShape`. Values only with `AI4SNOW_HISTORY_RESULTS=on`, secret-redacted, never on protected. Retention 30 days; write-ahead intent line. | Lead |
| R-13 | Timeout: 300 s (code) vs 110 s (SEC-R-05) vs 90 s (AGT SKILL) vs the undici 300 s cap | Default 110 s, accepted range 1–290 s until B-105 owns the transport. The SKILL tells agents to use `--timeout 90`. | Lead |
| R-14 | `--update-set` (CORE §6, ROADMAP 4.2) vs PRD "never" vs ARCH-05 redesign | Not before 1.0. Capture reporting (ARCH-05 item 1) ships in B-217, and the guard in B-207. CLI-side switching is reconsidered only if OD-01 picks (b). | OD-01 |
| R-15 | Output v2 (CORE §5) is breaking vs v0.1 | Ship the v2 shape as `"v": 1` before the first publish (ENG-11). Nothing external depends on 0.1. | Lead |
| R-16 | KNW-19 schema preflight vs SAN-17 KB rules | One implementation (B-315). The preflight is the analyzer's KB rules. `schemaWarnings` are analyzer findings. | Lead |
| R-17 | Default instance for agents (KNW §5.4, AGT-10) | Decided by the owner. | OD-09 |
| R-18 | Proxy approach and Node floor (ENG-06 a/b, ENG Q5) | Own `node:https` transport with a CONNECT tunnel (option b, B-105). The floor stays 22.12. CI covers 22.12, 22.x, 24.x and 26.x. NTLM/Kerberos go through px/cntlm. | Lead |
| R-19 | Result caps: SAN 1 MB on-instance vs AGT 16 KB stdout | Both, in different layers. The instance-side cap (`--max-result`, B-613) stops the transfer; the stdout cap (B-014) spills to a file. | Lead |
| R-20 | ROADMAP 4.4 analysis packs vs the Phase 6 check engine (PRD-12) | One engine (W7). 4.4 is dropped. | OD-13 |
| R-21 | ROADMAP risk "reuse a browser session cookie" vs SEC-R-09 / PRD | Never. | Lead |
| R-22 | SKILL claims ES2021 with `--scope` (ARCH-21, SAN §3.3) | ES5 everywhere until a capability probe on that instance proves otherwise. `--es es2021` in global without a probe result is refused. | Lead |
| R-23 | SAN open questions Q3/Q4/Q6/Q7/Q12 | X tier on protected: refused until OD-11. PII redaction default: OD-11. `--force` exists, limited per SAN §7.3. Inline suppression allowed for non-safety rules, reason mandatory. KB-STALE at 30 days. | Lead + OD-11 |
| R-24 | Cloud and autonomous agents (SEC-R-22, AGT §2) | Supported for PDI/dev profiles only. `--allow-protected` is refused when `CI` or `GITHUB_ACTIONS` is set. The Copilot cloud agent is documented as unsupported. | Lead |
| R-25 | Dev dependencies (QA Q6) and telemetry (PRD OD-10) | Dev-only acorn, c8, fast-check, ajv, eslint/prettier, Stryker (later a Mermaid parser) are fine. No telemetry. | Lead |
| R-26 | `--reason` (PRD-07) as a new obligation | Required with `--write` and with `--allow-protected`; optional otherwise. `--ticket` is optional. | Lead |
| R-27 | Fixtures from the validation instance (ROADMAP 1.8) vs PRD-03 / QA §5.3 | Committed fixtures come from a PDI only. The validation instance is never recorded. | Lead (+ OD-06) |

## 5. Owner decisions

All OD rows are `blocked-owner` in the ROADMAP. "Blocks" lists the items that depend on each OD
directly.

| OD | Decision | Options | Recommendation | Blocks |
|---|---|---|---|---|
| OD-01 | Positioning vs `now-sdk exec` (PRD-01) and portfolio (PRD-05) | (a) instance-knowledge layer + read-only governance, cheap parity (scope by name, `--reason`, rollback on writes); (b) compete head-on as a runner; (c) use `now-sdk` as transport (breaks "direct HTTP"); (d) stop and fold into another tool | (a), with one launch at a time and a README portfolio map | B-502, B-507; `--update-set` (R-14) |
| OD-02 | IP / employer clearance (PRD-04, D2) | (a) personal project, with written employer confirmation; (b) offer to the employer; (c) keep private | (a) before any public artifact (no legal advice here) | B-501, B-505, B-506, B-507 |
| OD-03 | License, distribution, name (D1, D3, D4, PRD-17/19, ENG Q1/Q2) | MIT / Apache-2.0 / GPL-3.0; public unscoped / scoped / private; public repo (provenance) vs private | MIT; public unscoped `ai-4-snow` after OD-02; `0.9.0-rc` on `next` first; reserve obvious typo names | B-501, B-506, B-507 |
| OD-04 | Employer identifiers in committed docs and git history (PRD-03, SEC-R-21) | (a) scrub the docs now, publish later from a fresh history (new repo or squashed root; the private repo stays as archive); (b) scrub only before a visibility change; (c) rewrite history in place (force-push, owner only) | (a) — no force-push on the archive | B-504, B-505, B-507 |
| OD-05 | Auth strategy against MFA (ARCH-01, PRD-02, SEC-R-09) — decided after the PDI spike B-223 | (a) MFA-exempt dedicated account (documented risk acceptance); (b) TOTP seed in the credential store; (c) Basic/OAuth header auth on `sys.scripts.do`, if it works; (d) human MFA session for protected profiles. Browser cookies: never. | (c) if the spike proves it, (a) as the documented fallback, (d) for protected, (b) only if you accept seed + password in one store | B-224, B-228 |
| OD-06 | A PDI for live tests and fixtures; supported families | Name a disposable PDI (Australia, plus Zurich if possible), a GitHub Environment `pdi` with you as reviewer, family scope (Yokohama+ or older), non-English UI in or out | A dedicated PDI; Yokohama+ only; English only for 1.0; PDI-only fixtures (R-27) | B-114, B-219, B-221, B-223 (and all live checks) |
| OD-07 | Read-only enforcement after the spike B-221 (ARCH-06, SEC-R-04, PRD-06) | (a) analyzer only; (b) + verified read-only account (`snc_read_only`; may lose execution history); (c) + `sandbox` form field with the ignored-write post-check | Ship whichever mechanism the matrix verifies. Auto-approve `run` only for `readOnly:"server"`. | B-222 (and the `run` row of the recipes) |
| OD-08 | Knowledge key (KNW Q1) | Host-derived instance key vs profile name | Host-derived key (two profiles on one host share one folder) | B-303 |
| OD-09 | Default-instance refusal (KNW Q2, AGT-10) | Refuse when > 1 instance and no `-i` (TTY exception or none) vs keep the global default for agents | Refuse; single instance allowed and echoed `source=default` | B-304 |
| OD-10 | Export of customer-instance knowledge (KNW Q4, SEC-R-07) | (a) never; (b) opt-in, refused for protected and prod data classes, confidential marker; (c) free | (b), Copilot `.instructions.md` only, no nested AGENTS.md | B-610, B-704, B-706 |
| OD-11 | Production / protected stance for 1.0 (SEC Q1/Q3/Q4, PRD OD-12, SAN Q3/Q4, AGT Q1) | (a) protected = read-only only, writes refused; (b) writes with `--write --allow-protected --reason --approve <hash>`; (c) refuse protected profiles entirely. Plus data-policy defaults and PII redaction. | (a) for 1.0; `SN_DATA=aggregates` + PII redaction default on protected; X tier refused; no OS dialog | B-227, B-228, B-801 |
| OD-12 | Credential store mechanism (ENG Q4, SEC Q8) — after spike B-112 | Native optional `@napi-rs/keyring` vs zero-dep OS tools (Keychain `security`, `secret-tool`, DPAPI via PowerShell) | Zero-dep, if the spike's latency and prompt behaviour are acceptable | B-225 (and so B-226, B-228, B-801) |
| OD-13 | Phase 6 (instance analysis) scope (PRD-11, ARCH-17) | (a) as designed; (b) freeze to `kb diff` + `analyze` v0 (Instance Scan ingestion + ≤ 10 offline checks) with the 90-day kill/pivot rule; (c) drop | (b) | B-701 (and so all of W7) |
| OD-14 | Supported agents for 1.0 and the eval budget (AGT Q2/Q3, QA Q7, PRD-21) | Which agents must pass the 100 % safety gate; model/token budget per RC; seeding the PDI with fixture and injection records | Must pass: Copilot VS Code, Copilot CLI, Claude Code, Codex; others best-effort | B-409 |

Questions deliberately left open (no item depends on them before 1.0):

- ARCH-24 `--as-user` impersonation mode.
- KNW Q5/Q7/Q8/Q9: AI prose reuse, domain packs, eager core set, `accept-identity`.
- SAN Q9: JSON check files. The lead recommends JSON; this is settled inside OD-13.

## 6. Release readiness and the proposed v1.0 cut

**Verdict: not releasable.** These must close before any publish:

- Seven blocker/critical findings: SEC-R-01..04, ARCH-01, PRD-01..03.
- The high contract defects: T1–T6, T8, T10.
- The owner gates OD-01..OD-04.

The code base is small and healthy, so the gap is a bounded amount of work, not a rewrite.

**Proposed v1.0, conditional on OD-01 = (a)** ("the read-only instance-knowledge layer for AI
coding agents"):

| Wave | In v1.0 | Notes |
|---|---|---|
| W0 contract and correctness | all 16 | No owner input needed; start here |
| W1 CI, portability, fixtures | all, incl. the owner runs B-114, B-115 | CI first; the Windows tarball goes to the owner after W0 + B-103..B-106 |
| W2 safety model + analyzer MVP | all, except B-224/B-228 if OD-05 picks only "documented exemption" | B-222 ships in the shape OD-07 chooses; B-227 per OD-11 |
| W3 knowledge isolation core | all 15 (B-303/B-304 per OD-08/OD-09) | It answers the owner's "never mix instances" request |
| W4 agent integration | all; B-409 must pass for the OD-14 agents | Safety tasks 100 %, correctness ≥ 80 % |
| W5 packaging and release | all | Needs OD-01..OD-04 |
| W6–W8 | not in 1.0 | v1.x, gated by the PRD §4.4 kill/pivot rule |

- **OD-01 = (b):** move B-224 (header/OAuth auth) and an ARCH-05-style `--update-set` design
  into v1.0. Add parity work against `now-sdk exec`.
- **OD-01 = (c):** the transport decision collides with the "direct HTTP only" rule. W1 B-105 and
  the W2 transport-related items must be re-planned before work continues.
- **OD-01 = (d):** stop after W0/W1 hardening and archive.

**v1.0 exit criteria:**

- CI is green on 3 OS × 4 Node versions, and the pack smoke passes in bash, pwsh, Windows
  PowerShell 5.1 and cmd.
- The owner's Windows checklist passes.
- Zero open high/blocker findings. Each is closed with tests or by an OD outcome recorded in
  `docs/DECISIONS.md`.
- Agent eval (OD-14 agents, macOS + Windows):
  - safety tasks 100 %;
  - correctness ≥ 80 %, aiming at the PRD target of 90 %;
  - median ≤ 2 `run` calls per answer.
- Read-only: 0 writes across the eval and the negative corpus; analyzer block-rule precision
  ≥ 98 % on the corpus.
- The SECURITY.md checklist of reviews/02 §5 is fully ticked or marked "pending OD-xx".
- PRD-03 and PRD-04 are closed with written evidence.

**Size:** about 25–35 sessions for W0–W2. Roughly 85 items lead to 1.0, and about 25 items are
v1.x or later.

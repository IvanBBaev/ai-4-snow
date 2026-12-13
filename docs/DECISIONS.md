# ai-4-snow — decisions log

Committed record of the decisions that bind the design and the backlog. It replaces the
local-only notes where decisions used to live (PRD-12). Design documents, the ROADMAP phase
lists and the review reports are background; where they disagree with an entry here, this file
wins.

## How to use this log

- **Stable IDs.** An entry keeps its ID for good. IDs are never reused or renumbered:
  - `R-01`…`R-27` — lead resolutions from the 2026-12-12 senior review
    ([00-SUMMARY §4](reviews/00-SUMMARY.md#4-contradictions-and-lead-resolutions)).
  - `D1`…`D6` — the original owner decisions of
    [ROADMAP Phase 0](ROADMAP.md#phase-0--owner-decisions-blocking-publish-not-development).
  - `OD-01`…`OD-27` — owner decisions; they get an entry only when Ivan decides them (until
    then they are listed under [Open owner decisions](#open-owner-decisions)).
  - Decisions made by a backlog item use the item's ID (e.g. `B-105`, `B-112`, `B-221`).
- **Status values:**
  - `accepted (lead)` — binding for the backlog; Ivan may overturn it.
  - `pending OD-xx` — the lead proposal stands until the named owner decision is taken.
  - `open` — not decided.
  - `in effect` / `done` — already true in the repo.
  - `superseded by <ID>` — kept for history; the newer entry applies.
- **Appending.** Later items add their outcome here in the same commit as the change: B-105
  (transport), B-112 (credential-store spike), B-221 (read-only matrix outcome) and every OD
  answer. To change an entry, add a new entry and set the old one to `superseded by <ID>`.
- **Entry shape:** title, status, decision, reason, source.

---

## Lead resolutions (senior review, 2026-12-12)

### R-01 — Exit-code contract keyed to the agent's next action
- **Status:** accepted (lead)
- **Decision:** 0 ok · 1 the script ran and failed (fix, retry) · 2 did not run, proven before
  execution (report; never "may have run") · 3 not sent: the script must change or the user
  must decide (`blocked`, `protected`) · 4 outcome unknown: the POST was sent and no parseable
  result came back (`unknown`, or `timeout` after the POST); never re-run a write · 64 usage,
  config or input · 70 internal. Every exit prints one JSON document on stdout. Full table:
  [BACKLOG → Shared contract](BACKLOG.md#shared-contract-from-r-01-implemented-by-b-002b-003b-005b-011b-210).
- **Reason:** proposals used 3 and 64 for different things; an agent needs one code per next
  action, and "unknown outcome" must never be reported as "did not run".
- **Source:** SAN §2.1, CORE §2, ARCH-03, QA Q5, AGT-01.

### R-02 — Human setup commands may prompt; agent-facing commands never do
- **Status:** accepted (lead)
- **Decision:** `login`, `logout --forget-password`, `approve` and `purge` are human setup
  commands. On a non-TTY stdin they exit 64 with JSON, and they never appear in SKILL.md.
- **Reason:** "no interactive prompts" is a rule for agent-facing commands. A TTY check is a
  convention, not a security boundary (the Copilot terminal is a pty).
- **Source:** CORE §3, SEC-R-03.

### R-03 — Scoped runs refused until the scoped-wrapper design is proven
- **Status:** accepted (lead); the B-219 spike needs OD-06
- **Decision:** until B-220, `--scope` is refused for non-global scopes (B-016). B-219 spikes
  "global wrapper, scoped body" via `GlideScopedEvaluator`. Fallback: `gs.info`, capped at
  64 KB, reported as `persistedToSyslog:true`, never chunked into syslog. The replacer uses no
  Java reflection.
- **Reason:** `gs.print` is not available in scoped apps (C1), but `gs.info` persists results
  into syslog (ARCH-07).
- **Source:** C1, ARCH-07.

### R-04 — Sandbox semantics and when `run` is auto-approvable
- **Status:** accepted (lead) for the test plan and defaults; the enforcement mechanism is
  pending OD-07 (after B-221)
- **Decision:** the CORE §2 layer-2 test plan is replaced by the ARCH-06 two-sided matrix plus
  the SEC-R-04 `snc_read_only` cases ("effect absent afterwards"). The sandbox is never the
  default until the matrix passes. The analyzer stays an accident guard. `run` is
  auto-approvable only when `readOnly:"server"`.
- **Reason:** writes may be silently ignored rather than refused (ARCH-06), so "expect refusal"
  tests prove nothing; a static analyzer cannot make `run` safe to auto-approve.
- **Source:** ARCH-06, CORE §2, SAN §4.2, SEC-R-04.

### R-05 — Discovery is opt-in
- **Status:** accepted (lead)
- **Decision:** `run` and `probe` never discover. Knowledge is built only by an explicit
  `discover`. Their output says `knowledge.status:"missing"` with a hint that asks the user.
- **Reason:** six reviews objected to the v0.1 discover-on-first-use behaviour (a long,
  unasked-for load on the instance).
- **Source:** v0.1 feature, ROADMAP checklist item 5, six role reviews.

### R-06 — No session reuse in 1.0
- **Status:** accepted (lead)
- **Decision:** not in 1.0. Later, opt-in, never on protected profiles (B-801). The only
  exception is the human MFA session of B-228, if OD-11 picks it.
- **Reason:** a stored session is a bearer credential with admin rights until it expires.
- **Source:** CORE §4, P1, S4, PRD-15, SEC-R-16, ENG-28.

### R-07 — Storage locations per OS
- **Status:** accepted (lead)
- **Decision:** Windows: everything under `%LOCALAPPDATA%\ai-4-snow` (profiles hold credentials
  until B-225; nothing should roam). Linux: XDG config, data and state. macOS:
  `~/.config/ai-4-snow` for config, `~/.local/share/ai-4-snow` for data (settles KNW Q3). The
  knowledge root never shares a parent with `instances/`. Legacy dirs are migrated by a human.
- **Reason:** `%APPDATA%` roams, and credentials must not roam; the knowledge root must not
  give readers of knowledge a path into the credential folder.
- **Source:** ROADMAP 1.1, CORE §8, SEC-R-14, ENG-13, KNW Q3.

### R-08 — Profiles are protected by default
- **Status:** accepted (lead)
- **Decision:** `add` creates protected profiles by default; `--unprotected` opts out; parsing
  is fail-closed.
- **Reason:** the safe state must not depend on remembering a flag.
- **Source:** SEC-R-02, PRD-18, ARCH-10.

### R-09 — Auto-approve recipe
- **Status:** accepted (lead); the `run` row depends on OD-07
- **Decision:** auto-approve only `kb`, `instances`, `guide`, `check` and `doctor --offline`.
  `run`, `probe` and `discover` ask. Deny `add`, `use` and reads of `instances/`/`history/`.
  `run` is auto-approved only for `readOnly:"server"` (after OD-07). `--force`, `--allow` and
  `--write` count as write flags.
- **Reason:** the ROADMAP 3.3 recipe auto-approved `probe` and `run` without `--write`, which
  relies on an advisory read-only check.
- **Source:** ROADMAP 3.3, T6.

### R-10 — AST analyzer replaces the regex guard; vendored acorn accepted
- **Status:** accepted (lead); the owner may veto before B-201
- **Decision:** the analyzer supersedes the regex guard. Vendored acorn (MIT, committed under
  `vendor/`, hash-pinned) keeps `dependencies` empty and is accepted.
- **Reason:** a regex guard is easy to bypass and noisy; vendoring keeps the zero-runtime-deps
  promise.
- **Source:** CORE §2, ROADMAP 2.1, reviews/07.

### R-11 — Per-run meta marker stays cheap
- **Status:** accepted (lead)
- **Decision:** per run, only cheap property reads (build tag, instance name/id, scope). The
  dictionary fingerprint is computed once per `discover`.
- **Reason:** a `MAX` over `sys_dictionary` on every run adds load for little gain.
- **Source:** CORE §1, P7, KNW L2, ARCH-20.

### R-12 — History stores metadata, not results, by default
- **Status:** superseded by OD-15
- **Decision:** default: script + metadata + `resultSha256`/`resultShape`. Values only with
  `AI4SNOW_HISTORY_RESULTS=on`, secret-redacted, never on protected profiles. Retention 30 days;
  a write-ahead intent line.
- **Reason:** full results on disk are an unbounded copy of instance data.
- **Source:** ROADMAP/CORE (full results), S3, SEC-R-17, PRD OD-9, SAN §7.4.

### R-13 — Default timeout 110 s
- **Status:** superseded by OD-23
- **Decision:** default 110 s, accepted range 1–290 s until B-105 owns the transport. The SKILL
  tells agents to use `--timeout 90`.
- **Reason:** 300 s in the code collides with the undici 300 s cap and with agent tool limits.
- **Source:** code (300 s), C4, CORE §7, SEC-R-05, AGT SKILL.

### R-14 — No `--update-set` before 1.0
- **Status:** pending OD-01; switching only, see OD-23
- **Decision:** not before 1.0. Capture reporting (ARCH-05 item 1) ships in B-217, and the guard
  in B-207. CLI-side switching is reconsidered only if OD-01 picks (b).
- **Reason:** the reviews disagree (PRD "never", ARCH-05 redesign); the answer depends on the
  product positioning.
- **Source:** CORE §6, ROADMAP 4.2, PRD, ARCH-05.

### R-15 — Output v2 ships as `"v": 1`
- **Status:** accepted (lead)
- **Decision:** ship the v2 output shape as `"v": 1` before the first publish.
- **Reason:** nothing external depends on 0.1, so the break costs nothing now.
- **Source:** CORE §5, ENG-11.

### R-16 — One schema preflight: the analyzer's KB rules
- **Status:** accepted (lead)
- **Decision:** one implementation (B-315). The preflight is the analyzer's KB rules.
  `schemaWarnings` are analyzer findings.
- **Reason:** two overlapping checkers would drift.
- **Source:** KNW-19, SAN-17.

### R-17 — Default instance for agents
- **Status:** open — pending OD-09 (the owner decides)
- **Decision:** none yet.
- **Reason:** it is a product trade-off between safety and convenience.
- **Source:** KNW §5.4, AGT-10.

### R-18 — Own transport and Node floor
- **Status:** accepted (lead)
- **Decision:** own `node:https` transport with a CONNECT tunnel (option b, B-105). The floor
  stays 22.12. CI covers 22.12, 22.x, 24.x and 26.x. NTLM/Kerberos go through px/cntlm.
- **Reason:** corporate proxies must work without raising the Node floor.
- **Source:** ENG-06 a/b, ENG Q5.

### R-19 — Two result caps in two layers
- **Status:** accepted (lead)
- **Decision:** the instance-side cap (`--max-result`, B-613) stops the transfer; the stdout cap
  (B-014) spills to a file.
- **Reason:** they solve different problems (load on the instance vs the agent's context).
- **Source:** SAN (1 MB on-instance), AGT (16 KB stdout).

### R-20 — One analysis engine
- **Status:** pending OD-13
- **Decision:** one engine (W7). ROADMAP 4.4 analysis packs are dropped.
- **Reason:** 4.4 packs duplicated the Phase 6 check engine.
- **Source:** ROADMAP 4.4, Phase 6, PRD-12.

### R-21 — Never reuse a browser session cookie
- **Status:** accepted (lead)
- **Decision:** never.
- **Reason:** importing browser cookies would make the tool look and behave like
  session-hijacking tooling (SEC-R-09).
- **Source:** ROADMAP risks, SEC-R-09, PRD.

### R-22 — ES5 until a capability probe proves otherwise
- **Status:** accepted (lead)
- **Decision:** ES5 everywhere until a capability probe on that instance proves otherwise.
  `--es es2021` in global without a probe result is refused.
- **Reason:** the SKILL's ES2021 claim with `--scope` is not proven per instance.
- **Source:** ARCH-21, SAN §3.3.

### R-23 — Analyzer open questions
- **Status:** accepted (lead), except the protected-profile parts, which are pending OD-11;
  KB-STALE at 30 days superseded by OD-16
- **Decision:** X tier on protected profiles: refused until OD-11. PII redaction default:
  OD-11. `--force` exists, limited per SAN §7.3. Inline suppression is allowed for non-safety
  rules, with a mandatory reason. KB-STALE at 30 days.
- **Reason:** settles the SAN questions that block the analyzer without deciding the
  production stance.
- **Source:** SAN Q3, Q4, Q6, Q7, Q12.

### R-24 — Cloud and autonomous agents
- **Status:** accepted (lead)
- **Decision:** supported for PDI/dev profiles only. `--allow-protected` is refused when `CI` or
  `GITHUB_ACTIONS` is set. The Copilot cloud agent is documented as unsupported.
- **Reason:** no human can confirm a protected run in an unattended environment.
- **Source:** SEC-R-22, AGT §2.

### R-25 — Dev dependencies allowed; no telemetry
- **Status:** accepted (lead)
- **Decision:** dev-only acorn, c8, fast-check, ajv, eslint/prettier and Stryker (later a
  Mermaid parser) are fine. No telemetry.
- **Reason:** dev dependencies do not ship; telemetry would contradict the data-egress stance.
- **Source:** QA Q6, PRD OD-10.

### R-26 — `--reason` with writes and protected runs
- **Status:** accepted (lead)
- **Decision:** `--reason` is required with `--write` and with `--allow-protected`; optional
  otherwise. `--ticket` is optional.
- **Reason:** an audit trail where it matters, without taxing read-only work.
- **Source:** PRD-07.

### R-27 — Committed fixtures come from a PDI only
- **Status:** accepted (lead); the PDI itself is OD-06
- **Decision:** committed fixtures come from a PDI only. The validation instance is never
  recorded.
- **Reason:** recordings from a customer or employer instance must not enter the repo.
- **Source:** ROADMAP 1.8, PRD-03, QA §5.3.

---

## Original owner decisions (ROADMAP Phase 0)

The Phase 0 table keeps the original options and recommendations; this section holds their
status. D1–D4 continue as owner decisions in the review's OD list.

### D1 — Distribution
- **Status:** open — continued as OD-03
- **Decision:** none yet. Interim practice from the ROADMAP: develop and test from the
  `npm pack` tarball; decide public or private before 1.0.
- **Reason:** depends on IP clearance (OD-02) and the license (OD-03).
- **Source:** ROADMAP Phase 0 D1; ENG Q1/Q2, PRD-17/19.

### D2 — Ownership / IP
- **Status:** open — continued as OD-02
- **Decision:** none yet (personal project vs employer work product). Clear before any public
  release.
- **Reason:** the tool was exercised on an employer instance.
- **Source:** ROADMAP Phase 0 D2; PRD-04.

### D3 — License
- **Status:** open — continued as OD-03
- **Decision:** none yet.
- **Reason:** depends on D1/D2.
- **Source:** ROADMAP Phase 0 D3; PRD-17.

### D4 — Trademark and name
- **Status:** open — continued as OD-03 (name)
- **Decision:** none yet. ROADMAP recommendation: keep the name, no ServiceNow logo, add a
  "not affiliated with ServiceNow" disclaimer.
- **Reason:** "snow" in the name invites a trademark question.
- **Source:** ROADMAP Phase 0 D4; PRD-19.

### D5 — Node support
- **Status:** in effect — `engines: >=22.12` in `package.json`; confirmed by R-18
- **Decision:** Node floor 22.12. CI covers 22.12, 22.x, 24.x and 26.x (R-18).
- **Reason:** the ROADMAP recommendation; R-18 keeps the floor because the own transport
  (B-105) does not need the later 22.x proxy flags (ENG-06, ENG-21).
- **Source:** ROADMAP Phase 0 D5; R-18.

### D6 — GitHub repository
- **Status:** done — the private GitHub repo exists and is `origin`
- **Decision:** create the private repo (ROADMAP recommendation: yes, needed for the CI matrix
  with Windows runners).
- **Reason:** CI on Windows runners.
- **Source:** ROADMAP Phase 0 D6; PRD-12 (D6 was still listed as open).

---

## Backlog item outcomes

### B-105 — Own HTTPS transport on node:https
- **Status:** in effect
- **Decision:** the CLI talks to instances through `src/http.ts`, a fetch-compatible transport on
  `node:https` (option b of ENG-06), not through the built-in fetch. Header and body timeouts are
  per request (`--timeout` + 15 s), so `--timeout` now accepts 1–3600 s (lifting R-13's 290 s
  cap). `HTTPS_PROXY`/`NO_PROXY` use a CONNECT tunnel with Basic proxy auth; NTLM/Kerberos
  proxies go through px or cntlm (R-18). `NODE_EXTRA_CA_CERTS` works process-wide and
  `--use-system-ca` (Node ≥ 23.8) adds the OS store. `NODE_TLS_REJECT_UNAUTHORIZED=0` is refused
  (exit 64) unless `AI4SNOW_ALLOW_INSECURE_TLS=1`. `AI4SNOW_TRANSPORT=fetch` keeps the built-in
  fetch (tests).
- **Reason:** undici's built-in fetch caps headers and body at 300 s and takes no per-request
  dispatcher without the undici package; the proxy support of `NODE_USE_ENV_PROXY` needs later
  Node 22 releases than the 22.12 floor. `node:https` gives both with no runtime dependency.
- **Source:** B-105; ENG-04 step 2, ENG-06, SEC-R-10, C4, C5.

### B-112 — Credential-store spike outcome
- **Status:** pending OD-12 (spike done; the owner decides)
- **Decision:** none. The spike recommends zero-dependency OS tools: macOS `security -i` with a
  base64-wrapped `-X` payload, a Windows DPAPI blob via `powershell.exe -Command -` (spawned
  without the inherited `PSModulePath`), Linux
  `secret-tool`, and the `.env` profile as the explicit, reported fallback. `@napi-rs/keyring`
  as an optional dependency is the fallback option if Windows latency or PowerShell lockdown
  turns out unacceptable.
- **Reason:** measured per read:
  - macOS (local and CI): 17–40 ms, no prompt across Node upgrades, because the ACL trusts
    `/usr/bin/security`.
  - Linux (CI): about 10 ms.
  - Windows (CI): about 0.38 s with pwsh 7.
  The option's same-user exposure equals the native module's. CI also showed that the native
  module fails on headless Linux exactly as `secret-tool` does, and refuses secrets of 2560
  bytes or more on Windows. The option keeps zero runtime deps and installs from any mirror.
  Still to verify: Windows PowerShell 5.1 DPAPI (it failed in CI under a pwsh 7 parent), the
  owner's Windows machine, and WSL.
- **Source:** [spikes/credential-store.md](spikes/credential-store.md); ENG-28, SEC-R-15,
  SEC-R-16.

### B-210 — The analyzer gate in the CLI
- **Status:** in effect
- **Decision:** `run` judges every script before anything is sent. `block` exits 3 with
  `failure: "blocked"`, `ran: "no"`, `next` and `analysis` (grouped findings, blocks first, at
  most 10); `protected` keeps its own envelope. `next` is built deterministically: "Fix the N
  finding(s) with resolve=fix and run again." for fixable blocks, and for approvals one sentence
  naming the exact unlock flags, with every `--allow` rule in one comma-separated list (a
  repeated `--allow` keeps only the last) and `--reason "<why>"` whenever `--write` or `--allow`
  is named. `check` runs without credentials and prints its own `check` document even when it
  blocks (exit 0 pass/warn, 3 block, 64 usage). `--write` implies `record_for_rollback` unless
  `--no-rollback`. A dry run needs no protected confirmation, since it sends nothing.
- **Reason:** the agent needs one machine-readable next step per outcome and must never be told
  to add a flag on its own; the flags it may be told to add are the ones the user sees and
  approves.
- **Source:** B-210; SAN-10, reviews/07 §2.1, §2.2, §8.2, ARCH-13, SEC-R-24, PRD-20, R-01, R-26.

### B-212 — Attempt key and suppression comments
- **Status:** in effect
- **Decision:** the attempt counter is keyed by (instance, resolved script path or `stdin`),
  kept in `<data>/state/attempts.json` (so it works with `--no-history`), windowed at 15
  minutes, reset by a script that passes; a state-file failure only drops the guard. The third
  blocked attempt replaces `next` with the `STOP` sentence. Suppression comments need a reason
  after ` -- `; `-file` applies only in the first 10 lines; tier W/X, `DATA-SECRET-*` and
  `ES-SYNTAX` are never lowered by a comment (`META-SUPPRESS-IGNORED` names the flag instead).
- **Reason:** a comment in the file is consent the user never sees; a flag on the command line
  is visible consent.
- **Source:** B-212; SAN-11, SAN-12, reviews/07 §7.2, §8.2.

### B-215 — Attribution trailer and User-Agent
- **Status:** in effect; what else the trailer may carry is pending OD-04; extended to every
  posted script by B-257
- **Decision:** every posted script ends with one comment line after the script:
  `// ai-4-snow <version> run <historyId> reason: <reason> ticket: <ticket>`. Reason and ticket
  are flattened to one line of at most 120 characters with `*/` broken up. The trailer carries
  no machine user name and no host. The User-Agent is `ai-4-snow/<version> (node/<v>;
  <platform>)`. `--allow-protected` without `--reason` exits 64 on `run`, `probe` and
  `discover` before any request; the message names only `--reason`.
- **Reason:** links a `sys_script_execution_history` row to the local history without leaking
  local identity; appended at the end so line numbers stay.
- **Source:** B-215; PRD-07, PRD-23, SEC-R-06, ARCH-15, R-26.

### B-257 — Every posted script carries the attribution trailer
- **Status:** in effect; `--ticket` on `probe` is pending OD-11 (B-227)
- **Decision:**
  - One trailer for every script the CLI posts, on its own line after the script (B-215):
    `// ai-4-snow <version> <command> <id> [<detail>…] reason: <reason> ticket: <ticket>`, with
    reason and ticket only when given. `<command>` is `run`, `discover` or `probe`; `<id>` is
    that command's local history id (with `--no-history`, an id no history line holds).
    `<detail>` names the script: `info` for a discover's instance info script, `<dataset> p<n>`
    for a discover page (counted per dataset from 1; `--resume` continues the count; an
    incremental refresh that falls back to a full read starts again at 1) and `capabilities`
    for `probe --capabilities`; a run has none. Every part, not only reason and ticket, is
    flattened by the B-215 rule. A discover's `--reason` and `--ticket` go on every page;
    `probe` takes `--reason` but no `--ticket`.
  - `ExecOptions.trailer` is a required string, and `postScript` is the only POST of Scripts -
    Background. A type-checked static test (`test/cli/attribution.test.js`) fails when a call
    of `ScriptExecutor.exec` or `postScript` passes no trailer, an optional one or a fixed
    string. Later scripts (the OD-20 freshness check, `discover --check|--table|--code`,
    `run --builtin`) carry this trailer with their own command and detail.
  - The golden files show the trailer with the placeholders `<version>` and `<id>`, so a
    version bump changes none of them; the CLI tests check the real values.
- **Reason:** `discover` and `probe --capabilities` posted scripts without the trailer while
  README and SECURITY.md told instance owners that every posted script carries it; OD-11's
  ticket for `discover` and OD-20's attributed freshness check need that carrier on the
  instance.
- **Source:** B-257; I2-GRC-05, I2-OPS-07, I2-OPS-09, I1-OPS-01, B-215, OD-11, OD-20.

### B-216 — Secret redaction scope
- **Status:** accepted (lead); the protected-instance rows are pending OD-11
- **Decision:** secret redaction of `result` and `logs` is always on for stdout, `--out` and
  spill files and history, reported as `redactions: n`; if redaction itself fails, the values
  are withheld (fail closed). Only `--allow DATA-SECRET-FIELD` turns it off, for that run's
  stdout and spill file only. Proposed for OD-11: it can never be turned off on a protected
  instance, and history always stays redacted. The secret-name pattern matches only when the
  secret word ends the name (so `password_needs_reset` or `token_type` are not secrets).
  `password=…` style pairs inside longer text are redacted in `logs` only. `DATA-RETURN-RECORD`
  and `DATA-BULK-EXPORT` are not implemented and have no item yet.
- **Reason:** static rules cannot see values and runtime redaction cannot see intent; the narrow
  name pattern keeps the zero-false-positive corpus of B-213.
- **Source:** B-216; SAN-19, reviews/07 §4.5, §7.5, SEC-R-17.

### B-312 — Staleness reasons and where the live marker lives
- **Status:** in effect; the `age` reason amended by OD-16
- **Decision:** the stale reasons are the reviews/08 §6.2 names, most severe first: `identity`
  (the backlog's `clone-or-reset`: `instance_name` or `instance_id` changed), `build` (the
  backlog's `build-changed`: `glide.buildtag` changed), `schema` (reserved: the dictionary
  fingerprint is read once per `discover`, never per run, R-11) and `age` (older than
  `AI4SNOW_KB_MAX_AGE_DAYS`, default 30, R-23). The kb tag shows `stale=no|<reason>`; JSON
  carries `kb.stale: false | {reason, detail}` in `run` and `kb status`. The per-run meta marker
  adds only property and session reads (`instance_name`, `instance_id`, the session domain);
  the golden wrapper test asserts that it adds no query. `live.json` (the last marker) and
  `STALE.md` sit next to `current.txt` in `knowledge/<instance>/`; the build, including its
  `INDEX.md`, stays immutable, so the INDEX "banner" is a fixed pointer to `STALE.md` rather than
  a rewrite. Staleness is computed when read: a marker older than the build or from another
  host is ignored, so a `discover` clears it (and removes `STALE.md`). `identity` makes `kb`
  reads and `run --kb` exit 64 until a rebuild; `kb status` still answers, with the reason
  (`kb accept-identity` of reviews/08 §6.2 is not built).
- **Reason:** the §6.2 names are the ones the tag line (§5.2) and the KNW-17 criteria use; one
  vocabulary across tag, JSON and `STALE.md`. Reading staleness instead of storing it keeps
  every build immutable and makes a rebuild clear it without extra state.
- **Source:** B-312; KNW-17, reviews/08 §5.5 and §6.2, ARCH-16, ARCH-20, R-11.

### B-403 — Agent install targets and markers
- **Status:** accepted (lead); the target set is pending OD-14 (supported agents)
- **Decision:** the package ships the skill as `skills/ai-4-snow/` (the folder matches `name`).
  `agent install` defaults to the user level with the AGT-15 minimal set: `~/.agents/skills`,
  plus `~/.claude/skills` when `~/.claude` exists, else `~/.copilot/skills` when `~/.copilot`
  exists and `~/.vscode` does not. `--project <dir>` is explicit only: `.claude/skills` when the
  repository has `.claude/`, else `.github/skills`, plus a two-line `AGENTS.md` block. Named
  targets (`agents`, `claude`, `copilot`, `agents-md`) override the defaults. Every written file
  and block carries `<!-- ai-4-snow vX.Y.Z sha256:<hash> -->` (a block ends with
  `<!-- ai-4-snow end -->`); the hash is over the file without the marker line, or over the
  block's body lines, so `doctor` (B-405) verifies a copy without a manifest. Files get
  `metadata.ai4snow-version` in their front matter instead of the non-standard `version:`. A file
  at an install path without the marker stops the install (exit 64, nothing written); uninstall
  removes only marked content whose hash matches. The home folder is `HOME`/`USERPROFILE` from
  the environment, never `os.homedir()`. Agent settings (auto-approve) are never edited.
- **Reason:** VS Code reads all three user folders, so installing everywhere gives duplicate
  skills (AGT-15). The marker hash detects a tampered copy of the agent instructions, a
  persistence vector (SEC-R-15). PRD-16 limits the 1.0 matrix to `.agents/skills`, Copilot,
  Claude Code and `AGENTS.md`.
- **Source:** B-403; AGT-15, PRD-16, SEC-R-15, DESIGN-CORE-IMPROVEMENTS §9.

### B-405 — `doctor` checks, exit and the online probe
- **Status:** accepted (lead)
- **Decision:** `doctor` prints `checks: [{check, status: ok|warn|fail, detail, hint}]` and exits
  0 without a `fail`, else 64 (no `failure` field: the document is the report). It reads and
  never writes, and never shows a password, proxy credentials or `NODE_OPTIONS` values. It is
  offline by default (`--offline` is accepted, for the R-09 recipe); `--online` needs an explicit
  `-i` and runs `probe` through the usual protected confirmation, so an unconfirmed protected
  instance gets the exit-3 envelope with nothing sent. A skill copy fails when its marker hash
  does not match, when its version is the current one but its content differs from the package
  (a recomputed hash is no signature), or when it is unmarked and differs from the package; an
  older intact copy warns. Credential exposure (POSIX modes, Windows ACL) and disabled TLS
  verification fail; a relocation of the folders into the working folder warns.
- **Reason:** an agent may auto-approve `doctor` (R-09), so it must contact nothing and leak
  nothing; the failures are the states in which a command would refuse or a secret is exposed.
- **Source:** B-405; X3, SEC-R-10, SEC-R-14, ENG-06, AGT-15.

### B-614 — `A4S` helpers and `--file`
- **Status:** in effect
- **Decision:** the prelude offers `A4S.table(name)` (throws `unknown table: <name>`),
  `A4S.count(table, query)`, and `A4S.mustInsert(gr)` / `A4S.mustUpdate(gr)`, which throw with
  `gr.getLastErrorMessage()` and the session's error messages when the write returns nothing.
  These helpers throw on purpose; the rest of the prelude still never throws. The analyzer
  treats the write helpers as writes on their record's table and `A4S.table` as a GlideRecord.
  `--file name=path` (names `[A-Za-z_][A-Za-z0-9_]{0,63}`, repeatable, 1 MB in total, decoded like
  a script, not with `--raw`) reaches the script as `A4S.params.<name>`; history keeps each
  file's name, size and sha256, never its content.
- **Reason:** a silent `insert()` returning null reported `ok: true` with nothing written
  (ARCH-14); parameters travel in the one JSON literal, never spliced into the source.
- **Source:** B-614; X1, ARCH-14, SEC-R-20.
### B-612 — Correctness and performance rules, huge-table guard
- **Status:** in effect; `--allow-heavy` on a protected instance is pending OD-11
- **Decision:**
  - The huge-table guard is its own rule, `PERF-HUGE-TABLE` (tier R, `resolve: fix`, not
    suppressible, not forceable): a query on `syslog*`, `sys_audit`, `sysevent`, `sys_email` or
    `ecc_queue` needs a `sys_created_on` condition, a `sys_id` equality or `get()`; on
    `sys_audit` a filter on both `tablename` and `documentkey` also does. The list is
    `huge` in `src/analyzer/data/hot-tables.json`. Only `--allow-heavy` (on `run` and `check`)
    lowers it, to a warning; an unused one gives `META-UNUSED-ALLOW`. A filter the analyzer
    cannot read still blocks (confidence medium) unless a string in it names the window field.
  - Pending OD-11: whether `--allow-heavy` may lift the guard on a protected instance. Until the
    owner decides, it works there as elsewhere (the run already needs the protected
    confirmation and `--reason`).
  - Knowledge (B-315's build of the selected instance) feeds `CORR-UNDEFINED-VAR` (script
    includes from `script_includes.tsv`; a build without any counts as no knowledge),
    `CORR-DOTWALK-UNKNOWN` (only a hop through a field that is not a reference; a missing field
    stays `KB-UNKNOWN-FIELD`'s) and the PERF table size (the hierarchy: a child of `task` is
    hot). Stale knowledge gives only the hierarchy. Without knowledge, an undeclared
    capitalised name is reported only as a typo of a declared one (it may be a script include).
  - `PERF-HOT-TABLE-SCAN` skips a read with a literal limit and no order (it stops at its first
    rows); `task`'s selective keys add `active`, `assigned_to`, `assignment_group`, `parent` and
    `sys_updated_on` (unverified).
  - `CORR-RETURN-JAVA` is info, since wrapper v2's replacer serialises records and elements.
    `PERF-GR-IN-LOOP` is info also when the loop has at most 50 literal iterations.
  - `PERF-NONINDEXED-FILTER` and row counts wait for the snapshot v2 `indexes` and
    `row_counts` datasets; the PERF rules take a `rowCount` hook for them.
- **Reason:** the negative corpus must stay at zero blocks and warnings with and without
  knowledge, and every finding must be one the agent can act on; consent to a full scan is a
  flag the user sees, as for the other unlocks (§7.2). Protected-instance policy is OD-11's.
- **Source:** B-612; SAN-13, SAN-14, ARCH-19, reviews/07 §4.3, §4.4, §5.3, R-23.

### B-613 — Target resolution, capability probe and wrapper hooks
- **Status:** in effect; automatic probing (SAN Q8) stays open
- **Decision:**
  - Target: the reviews/07 §3.3 order (`--es`, the scope's `js_level`, the global capability
    probe, es5). `--scope` other than global only feeds `check` (scoped runs wait for B-220). A
    scope the current knowledge does not list is `KB-UNKNOWN-SCOPE` (exit 64); with stale or no
    knowledge the target stays es5. In global, `let`/`const` stay `ES-LEVEL` at es2021.
  - The probe runs only on request (`probe --capabilities`; consent and history like a run). Its
    result lives in `<data>/knowledge/<instance>/capabilities.json` next to `live.json`, not in a
    build's `meta.json` (builds are immutable and the probe needs no discover). It holds host and
    build tag; a newer live marker with another build tag, or another host, voids it. A
    compilation error is recorded as es5 too; an es2021 result without a build tag, or any other
    outcome, is not recorded.
  - Result cap (SAN Q5): default 1024 KB, measured as the result's JSON length in characters
    (UTF-16 code units, which Rhino gives for free), reported as `chars`. It is sent as its own
    marker kind (`T`), so a script returning `{truncated: true}` cannot pose as a capped result.
    `run` exits 0 with `returned: false` and `resultCapped`. Discovery and other internal
    scripts are not capped.
  - Schema assertion: injected only while the knowledge is stale (or `kbUnverified`), for the
    `KB-UNKNOWN-TABLE`/`-FIELD`/`KB-FIELD-ON-CHILD` names (suppressed ones too). The error has no
    line, so it never points at the user's line 1. No `--kb-unverified` flag was added.
- **Reason:** the platform stays authoritative without an extra round trip, nothing unverified
  raises the ES level (R-22), and the probe or cap never read or move instance data. Rhino's
  behaviour is unverified: the probe's compile outcome, `isValid()`/`isValidField()` in global
  and the capped marker on a large result go to B-219.
- **Source:** B-613; SAN-18, SAN-20, reviews/07 §3.3, §4.5, §5.3, §12 Q5/Q8/Q13, R-19, R-22.
### B-607 — Script include, flow and integration page ids and content
- **Status:** in effect; the host-only endpoints and the whole-condition mask are superseded by
  the OD-17 follow-up; methods, callers, REST handlers and flow steps wait for the code that the
  iteration-1 decision panel decides to fetch (OD-17)
- **Decision:** the page id is the path below `pages/` without `.md`, as for table pages (the
  §3.6 example `script-include/…` is not used): `script-includes/<scope>/<stem>`,
  `flows/<scope>/<stem>`, `integrations/index`, `integrations/{inbound|outbound}--<stem>`. The
  stem is N3 `<slug>--<sys_id12>` (full sys_id for every object in a clash); the slug is capped
  so the path stays within N7 (120 chars), and a scope folder is the scope name (N2, `global`
  when empty) up to 40 chars, else its slug with a hash. `kb page` also accepts the full sys_id
  or another slug in place of the stem and serves the canonical page. Objects without a valid
  sys_id get no page. The pages are lazy only: `kb pages build` keeps rendering table pages (the
  §7.2 core set does not list them). The pages render metadata only and say that methods,
  callers, REST handlers and flow steps are not in the knowledge; outbound hosts go through the
  scheme+host reduction again at render time, and conditions that match the secret patterns of
  the run redaction are shown as `‹masked: possible secret›` (§8.2). The integration index lists
  `x_` scopes first and ends lists that exceed the §3.2 budget with `+N more` and a `kb grep`.
- **Reason:** one id rule for every page keeps the cache and `kb page` uniform; agents find an
  object's sys_id with `kb grep`, so accepting it avoids computing a slug. Whether script bodies
  are stored (and so whether pages can list methods and callers) is OD-10.
- **Source:** B-607; KNW-16, reviews/08 §2.4, §3.2, §3.6–§3.8, §8.2, analysis/01 §4 rule 3,
  analysis/07 §1.

### B-608 — Diagram syntax never carries raw instance strings
- **Status:** in effect
- **Decision:** a table or field name is a Mermaid node id only when it is a plain lower-case
  identifier and no Mermaid keyword; any other name gets `H_<12 hex of sha256>` and appears
  sanitised in the text around the diagram. Labels (choice labels, rule names) keep letters,
  digits, space and `_.,()/+'-`; every other character becomes a Mermaid entity (`#34;`). ERDs
  carry names only, never labels (P5). Diagrams are validated with the Mermaid parser, a dev
  dependency; tests resolve `dompurify` to a pass-through stub, since parsing needs no DOM.
  The pages `diagrams/<table>.inheritance`, `diagrams/<table>.table-erd`,
  `diagrams/<scope>.erd[-<n>]` (`-<n>`: cluster n) and `processes/<table>--<field>` go through
  the B-604 page cache and manifest (template `diagram@1` / `process@1`), rendered per group
  (a table's two diagrams, a scope's overview and clusters) and read with `kb erd`,
  `kb process` or `kb page`; `kb logic` stays a view, since the table's `logic` part is the page. Scope ERDs pack clusters to 12 tables (groups of up to 20 stay whole), so the stubs
  they reference fit within the 20-entity cap.
- **Reason:** an escaped character cannot close a label, start a statement or leave the fence,
  whatever the instance holds (§8.4); a hashed id cannot collide with a platform name, which is
  lower case.
- **Source:** B-608; KNW-14, reviews/08 §4.2 and §8.4, R-25 (the Mermaid parser as a dev dependency).

### B-608 — State transitions from code
- **Status:** pending OD-10
- **Decision:** none on the source. Transitions are not guessed from metadata: without script
  bodies (`code/`) a state diagram shows the states without arrows (not even the initial one),
  and `detectTransitions()` returns none. The renderer already takes transitions with a source
  and a confidence (`high | medium | low`); detecting them from UI action, business rule and
  flow code (analysis/04 §6.2, A1.4) waits for the OD-10 answer on exporting script bodies.
- **Reason:** guessed transitions would read as facts; the metadata B-606 stores holds no code.
- **Source:** B-608; KNW-15, BACKLOG B-608 ("transition detection that needs code is deferred"),
  analysis/04 §6.2.
### B-602 — SQLite index: when it exists, what reads it, who closes it
- **Status:** in effect
- **Decision:** `index.db` is built from the TSV files at discover (and by `writeKnowledge`)
  only when `node:sqlite` loads and has FTS5 (Node 22.13+; Node 22.12, even with
  `--experimental-sqlite`, has no FTS5). Otherwise discover adds the warning
  `index.db was not built: <reason>…` and every reader uses the TSV files, as it does when
  `index.db` is missing, has another `user_version` format, or no longer matches the TSV sizes
  and mtimes it recorded. It holds `tables`, `fields`, `choices`, `overrides`, `relations`, the
  three code datasets, `db_view_tables` and `domains` (one table per dataset, rowid = file
  order) and FTS5 words for `kb find`. `kb find`, `kb table`, `kb field`, page renders
  (`servePage`, `kb pages build`) and the Schema access layer read through it and must render
  the same bytes as the TSV path; `kb search` (substring match) and `kb grep` keep reading the
  TSV files. Older builds get `index.db` only at the next discover. A reader that opens it
  (`openKnowledge`, `IndexDb.open`, `openSchema`) closes it when done (`closeKnowledge`,
  `Schema.close()`), as the CLI does for `kb`, `check` and `run`. The bench reports the
  budgets but still exits 0.
- **Reason:** no runtime dependency, and the floor (Node 22.12) must keep working. An open
  SQLite file cannot be deleted on Windows, which would break pruning and test cleanup. Same
  output on both paths keeps cached pages and tests independent of the Node version. Timings
  depend on the machine (a busy CI runner exceeds the 100 ms `kb table` budget on Node start-up
  alone), so the budgets are not an exit-code gate. Trade-off accepted: on the synthetic
  reference snapshot (285k fields) `index.db` is about 68 MB next to about 41 MB of TSV files
  (two builds are kept) and adds 2–3 s to discover, for `kb table`/`kb find` about 10–40× faster
  in-process at a fifth of the memory.
- **Source:** B-602; DESIGN-REVIEW P3, analysis/01 §8, reviews/07 §5.3 (SAN-15), B-309.

### B-802 — Incremental refresh: merge by sys_id, fall back to full, carry pages forward
- **Status:** accepted (lead)
- **Decision:** `discover --incremental` is opt-in; a plain `discover` stays full. Every build
  keeps the rows as read (`builds/<id>/raw/<dataset>.tsv`, escaped TSV in `sys_id` order) and
  records per dataset `{count, updated, spec}` (`meta.json` `refresh`), read on each dataset's
  first page (`COUNT` and `MAX(sys_updated_on)` over the whole query). A refresh reads the rows
  with `sys_updated_on >= updated − 5 min` and merges them into the base build's raw rows by
  `sys_id` in one ordered pass, so its files equal a full discover's; for this the `fields`,
  `overrides` and `choices` datasets now read `sys_id` (one more 32-character column). It falls back to a full read in the same session, giving the reason, when the
  base is missing or older than B-802, the host, build tag, `instance_name`/`instance_id` or
  domain separation differ, the applications (`sys_scope`) or the active plugins (`v_plugin`;
  both read in full every time) differ in any row, a merged dataset's row count differs from the
  instance's (deletions; also rows inserted during the read), or the last full discover is older
  than `AI4SNOW_KB_MAX_AGE_DAYS` (default 30). Datasets without `sys_id` or read in every domain
  are read in full. Every new build (full or incremental) starts its page cache from the previous
  build's table pages: a page with an unchanged `source_hash` is copied with its build stamp
  rewritten; a card's source holds its ancestors' field signatures, not their rows, and each part
  type has its own source set (rows minus `sys_updated_on`). Diagram, state-model, script
  include, flow and integration pages are not carried (their sources are not tracked here) and
  are rendered again when asked for. An incremental build writes the same TSVs, `.idx.json` and
  `index.db` as a full one, since all are written from the merged rows. Resuming needs the same
  mode and base build.
- **Reason:** ARCH-12: timestamps miss plugin and store-app loads (package timestamps), clones
  and deletions; per-dataset counts, the application and plugin rows and a periodic full read
  catch them or bound the drift. A merge by `sys_id` keeps the files byte-identical to a full
  read (Git determinism, §6.4), and KNW-13 needs part files independent of the card.
  A `sys_metadata_delete`/`sys_update_xml` reading of deletions (P8) is not used: it misses table
  drops and plugin deactivation (ARCH-12), and the count check covers them.
- **Source:** B-802; DESIGN-REVIEW P8, ARCH-12, KNW-13, reviews/08 §6.3.

### B-605 — Entry pages, the core set and domain packs
- **Status:** in effect
- **Decision:**
  - Entry page ids: `index` (INDEX v2, a page of the build: `pages/index.md`; the build's
    `INDEX.md` stays the dataset and column reference), `overview`, `domains/index`,
    `domains/<pack>`, `domains/vendor-x_<vendor>`, `domains/global-custom`, `scopes/index`,
    `scopes/index-custom`, `scopes/index-servicenow`, `scopes/global`, `scopes/<scope>`,
    `glossary/index` and `glossary/<shard>`. A list over its page's soft target continues in
    N10 parts `<page>.tables[-<n>]` packed to the soft target; glossary parts name the first
    letters they cover instead of one page per letter. Entry pages are rendered and cached
    together, on the first `kb page` that asks for one or by `kb pages build`. An entry page
    over its hard token cap is cut at its soft target with a note (`entryPages.oversized`)
    instead of failing the others.
  - The core set (`kb pages build`) is the entry pages plus the cards of the domain packs' core
    tables. The cards of custom applications' tables, part of the reviews/08 §7.2 core set, stay
    lazy, and `discover` renders no entry pages. A new build (B-802) does not carry entry pages
    forward: their inputs span the whole build, so they are rendered again when asked for.
  - Entry pages read the build through `openKnowledge` (index.db when present, B-602) and close
    it; field and `state` choice counts come from one chunked pass over `fields.tsv` and
    `choices.tsv`, so neither dataset is loaded whole.
  - Domain packs ship as `src/knowledge/pages/domain-packs.json`: `itsm`, `cmdb`, `people`, `hr`,
    `csm` (not `knowledge/domains.json`: `knowledge/domains.ts` is B-611's domain separation).
    Pack ids are `[a-z][a-z0-9]*`, so they never meet `vendor-*`, `global-custom` or `index`.
    A pack appears when one of its core or root tables exists. User packs (`--domains-file`,
    §7.3) are not built.
  - A scope is custom when its vendor does not name ServiceNow (with an empty vendor: when it is
    an `x_` scope); custom `x_<vendor>_*` scopes form the vendor domains.
  - Glossary shards: one per present pack (its tables and the own non-`sys_` fields of its core
    tables), one for `global-custom` (the `u_*` tables) and one per custom application (its
    tables). A table label is flagged when another table on the instance has the same normalised
    label; a field label when another field of the same table has it.
- **Reason:** on the B-309 snapshot the cards of its 4,928 custom tables take about 320 s on the
  TSV path (about 65 ms and 13 part files per card), against the 30 s budget of the core set;
  the set above takes about 3 s with index.db or on the TSV path (5.6 s with 1,100 scopes).
  Rechecked after B-602: with index.db the entry pages alone take 0.5 s but still peak at about
  240 MB RSS (tables, relations and code rows are read whole), and the core set at about 360 MB,
  while B-308 bounds `discover` at 150 MB RSS (300k fields under a 64 MB heap). So `discover`
  keeps rendering only the table pages it carries forward (B-802); `kb page` renders the entry
  pages on first use.
- **Source:** B-605; KNW-10, reviews/08 §3.3, §3.5, §3.9, §3.10, §7.2, §7.3; B-308, B-602, B-604, B-802.

### OD-16 follow-up — Age is information, never staleness
- **Status:** in effect
- **Decision:** the `age` stale reason is removed: `kb.stale` and the tag's `stale=` report only
  `identity`, `build` and `schema`, so knowledge stays in use until it contradicts the instance.
  `kb status` reports `ageDays` (days since `discoveredAt`) as information. The schemas drop
  `age` from the reason enum. `AI4SNOW_KB_MAX_AGE_DAYS` (default 30) now only sets when
  `discover --incremental` re-reads everything (B-802), a safety net for changes that
  `sys_updated_on` misses until the B-802 follow-up OD-16 names. The occasional freshness check
  OD-16 allows is left to the iteration-1 decision panel.
- **Reason:** OD-16: stale data leads to wrong code, but age alone does not mean it is wrong.
- **Source:** OD-16; supersedes the `age` reason of B-312 and KB-STALE at 30 days in R-23.
### OD-17 follow-up — Whole conditions and endpoints, secrets masked before storage
- **Status:** in effect; which code bodies (script fields) are fetched by default awaits the
  iteration-1 decision panel (OD-17): until then no dataset reads a script body
- **Decision:** discover stores conditions, qualifiers, join clauses (`reference_qual`,
  `reference_qual_condition`, `filter_condition`, `condition`, `where_clause`) and outbound REST
  endpoints (`rest_endpoint`) whole: no 500-character cut, no scheme-and-host reduction. Each
  column has a rule applied to every row as it arrives, before staging, raw rows or datasets
  (`DatasetSpec.redact`): `text` masks credentials in place with the log-line patterns of B-216
  (PEM, bearer, basic, JWT, and `password=…` pairs, which B-216 applies to logs only);
  `url` also masks the user info and the values of query and fragment parameters whose names
  are secret field names or `key`, `sig`, `signature`, `auth`, `authorization`, `credential(s)`;
  `trigger` keeps only a flow trigger's table and masked condition, as compact JSON, instead of
  the raw `trigger_inputs` (its 20,000-character cap is gone). A mask reads `[REDACTED:secret]`.
  `rest_messages.tsv` and `rest_functions.tsv` name the column `endpoint` (pages read
  `endpoint_host` from older builds). Flow and integration pages and `kb field` mask again at
  render time (a build from before OD-17 holds unmasked values) and show the values whole within
  the page budget: flow conditions share 3,000 code points per page, endpoints are capped at
  500, and a cut value ends in `…` with the `kb grep` that prints it whole (templates `flow@2`,
  `integration@2`). Table pages keep their §8.4 caps; `kb field` and `kb table --all` show a
  qualifier whole. No dataset reads a secret-named, `password2` or encrypted field, and no
  discovery script calls `getDecryptedValue` (test/dataset-allowlist.test.js).
- **Reason:** OD-17: truncated conditions and missing endpoints make agents write wrong code or
  probe the instance again; masking at storage keeps the secrets out of every later reader
  (`kb grep`, pages, raw rows). The new rules change the spec hash of the datasets that have
  them, so the next `discover --incremental` reads those in full once and no truncated or
  unmasked row survives.
- **Source:** OD-17; supersedes the B-606 storage rules (analysis/01 §4 rules 3 and 5) and the
  B-607 render rules for endpoints and conditions; B-216.

### B-102 — Lint, format and coverage: tools and thresholds
- **Status:** in effect
- **Decision:**
  - One tool set: ESLint 9 with typescript-eslint, type-aware on `src/**/*.ts` (project
    service on `tsconfig.json`), and Prettier 3, as exact-pinned dev dependencies; no Biome.
  - The rule set stays small: no unused variables (a leading `_` marks an intended one; caught
    errors are exempt), no floating promises in `src/`, no `console` in `src/` outside
    `output.ts`, and an unused `eslint-disable` comment is an error.
  - Prettier's defaults with `printWidth: 160`, the closest to the existing long-line style,
    over `**/*.{ts,js,mjs}` only. Markdown, JSON, golden files, fixtures, the analyzer corpus
    and `kb-mini`, and `vendor/` are never formatted or linted.
  - ESLint stays on 9.x while the Node floor is 22.12: ESLint 10 needs Node ^22.13, so
    Dependabot ignores its major updates.
  - Coverage is Node's built-in V8 coverage (`--experimental-test-coverage`, present on
    22.12), not c8. `scripts/coverage.mjs` runs the suite once with an lcov reporter and fails
    below 80 % lines over `src/`, below 90 % for `protocol.ts`, `page.ts`, `runner.ts` and
    `config.ts`, or when no test loads a source file. It measures the compiled
    `build/**/*.js`, one file per source: Node 22 does not apply its include filter to
    source-mapped paths. Lines only; the branch targets of reviews/05 §2 are not gated yet.
    Measured at the cut: 96.2 % (Node 22.12) to 97.9 % (22.22) overall, and 98–100 % for the
    four modules.
  - `npm run check` = typecheck, lint, format check, build and tests with coverage;
    `npm test` stays the plain run.
  - Wall-clock budgets in tests: under coverage (`NODE_V8_COVERAGE` set) an in-process budget
    is multiplied by 3 (`test/support/timing.mjs`). The analyzer's cold runs spawn
    uninstrumented children, so its 250 ms and 1 s budgets stay exact. `npm test` keeps every
    budget exact.
- **Reason:**
  - "No floating promises" needs type information, which typescript-eslint has. ROADMAP 1.10
    names ESLint and Prettier, and R-25 allows them as dev dependencies.
  - Built-in coverage adds no dependency and runs on every CI leg. The CLI tests run in process
    (`test/support/cli.mjs`), so c8's merge of child-process coverage is not needed.
  - Coverage about doubles CPU-bound time: the B-309 core-set build takes 10.8 s plain and
    22.7 s under coverage.
- **Source:** B-102; QA-01, reviews/05 §2, ROADMAP 1.10, R-25.

### B-254 — `agent install` refuses links instead of writing through them
- **Status:** in effect
- **Decision:** every path component below the folder the user named (`--project <dir>` or the
  home folder) is checked with `lstat`; a symbolic link or junction there (a linked `AGENTS.md`,
  skill folder, parent folder or a file inside the skill folder) stops install, and an
  uninstall of a named target, with exit 64 before anything is read for the diff, written or
  removed; a plain uninstall lists such a path under `skipped` and removes the rest. Folders
  are walked entry by entry and never entered through a link. `doctor` reports a link inside a
  skill folder as a `fail` and carries on. Links above the named folder are the user's choice
  and are followed. Files are written through a temp file created
  exclusively under a random name and renamed (retried on Windows). Installed files are hashed
  as LF text, so a CRLF checkout of the same skill is unchanged.
- **Reason:** writing through a link could fork a repository's shared rules (`AGENTS.md ->
  CLAUDE.md`), copy a linked secret into the working tree, or delete empty folders wherever a
  link points; refusing is the predictable choice, and the hint says how to install by hand.
- **Source:** B-254; I2-SEC-03, I2-ENG-03.

### B-255 — The wrapper's marker decides the outcome; a failed write is never re-run
- **Status:** in effect; which lines the platform writes to the page, and the layout of its
  status header, are provisional until B-219
- **Decision:**
  - Outcome: once any marker of the run came back (result, error, capped result or meta; the
    meta marker alone means the script returned nothing), the marker decides `ok` and the exit
    code. Error lines the platform writes itself, without the print prefix (`Evaluator:`,
    `Script compilation error`, `Script execution error`), then go to `platformLog` instead of
    `logs`, redacted like `logs`, with a warning, and never set `failure`. Only without a marker
    (a compile error, a Java exception that escaped the wrapper, `--raw`) does the first such
    line decide, as `error.kind: "compile"` or `platformError`. Other unprefixed lines (such as
    the continuation lines of a multi-line `gs.print`) stay in `logs`. Discover pages and
    `probe --capabilities` share the runner, so they follow the same rule.
  - Failed writes, an additive amendment of R-01 (exit 1 keeps its code and
    `failure: "script"`): a run in write mode (`--write`, or the analyzer's `mode: "write"`: any
    W or X finding, so an `--allow`ed tier-X operation or secret read counts too) that exits 1
    carries `writesMayHaveCommitted: true`, `rollbackContext` when this run recorded one, and the
    `next` "Do not re-run this script: its writes before the failure may have committed. Check
    their effects with a read-only script, or ask the user to roll the run back
    (rollbackContext <id>); then fix the script and run it only on the remaining rows." Without
    a context it says instead that no rollback context was recorded (`--no-rollback`), or that
    the page named none for this run. It holds for every exit 1 in write mode, compile errors
    and the `A4S_SCHEMA` pre-check included: the page alone cannot prove that nothing ran (once
    an exception escaped the wrapper, a business rule's line can look like a compile error), and
    checking first costs one read. The schema ties `writesMayHaveCommitted` to `ok: false`,
    `failure: "script"`, `ran: "yes"` and a `next`; a spilled summary keeps `next`,
    `writesMayHaveCommitted` and `rollbackContext`. The history stores nothing new.
  - Links the CLI trusts: `historyId` and `rollbackContext` are read only from the page's
    status header, the platform's own markup between its "Script completed in scope …" line and
    the first `<pre>`, where the output starts; the first link there is the platform's, written
    with the completion line and ahead of the output. Printed text (record values, a business
    rule's output) stays inside the `<pre>` blocks, which the platform's escaping of `<` keeps
    it from leaving, so a link it quotes is never read, also when the real one is missing. A
    rollback link counts only when the run asked for rollback recording (`--write` without
    `--no-rollback`, or `--rollback`). The header layout is provisional until B-219.
- **Reason:** I1-PLAT-01: an `Evaluator:` line from a business rule made a completed write
  `ok: false` (exit 1), and the SKILL's "fix the script; max 3 runs" then invited duplicate
  inserts. I2-DEV-04 (OQ2-6): a background script has no transaction, so a data fix that
  throws at row N has committed the rows before it; agents follow a machine-readable flag with
  a `next` more reliably than prose, and new fields on exit 1 break no caller. Since `next` is
  followed as an instruction, a rollback link quoted in record text must never reach it (the
  independent review of B-255).
- **Source:** B-255; I1-PLAT-01, I2-DEV-04, OQ2-6, R-01 (amended additively), OD-23 (suspect
  results stay a separate item).

### B-118 — Status files are the backlog's source of truth; the ROADMAP table is generated
- **Status:** in effect. The WIP limits and priorities are proposals until the owner sets them;
  whether the table stays committed with the status (as OD-26 says) or becomes a static index
  with a computed status is open for the next decision panel (I2-DEL Q3). That a claim push
  runs no CI job rests on GitHub's push payload (no commits for a new branch at an existing
  commit): verify on the first claim.
- **Decision:**
  - Every item and owner decision has `docs/backlog/<ID>.md`, a flat front matter of `key:
    value` lines (fields in [backlog/README.md](backlog/README.md)); specs stay in BACKLOG.md.
    The ROADMAP table between generated markers adds Lane, Milestone and P and says `waits for
    protection <IDs>` while an item's protective counterparts are open. `test/backlog.test.js`
    fails on a stale table, a bad field, an unknown dependency, a cycle, a protection outside
    `depends` or a spec link to no heading.
  - A claim is `git push --porcelain --force-with-lease=refs/heads/wp/<id>: origin
    <origin/main>:refs/heads/wp/<id>` before the first commit, and it counts only when the push
    reports the branch as new (flag `*`): a second claim of the same commit is "up to date" for
    git and exits 0, so it loses, and a claim of another commit is rejected by the empty lease
    (CI caught the first, which a plain exit-code check let through). `ready` orders by milestone, priority,
    stability and ID, with WIP limits from `docs/backlog/lanes.json` (proposed: 1 per lane, 6
    in all, 1 for 1.x); a `global` item runs alone.
  - `done` replaces the hand edit of the ROADMAP row: `done <sha>` of the `<ID>: …`
    implementation commit, the table regenerated, the commit `<ID>: mark done`, amended when
    re-run after a rebase.
  - Decisions read `decided <date>`. Merged items count as milestone 0.9 (they ship in the first
    release). Open items older than the new spec headers got their lane, milestone and review
    class in the migration (`LEGACY` in `scripts/backlog.mjs`), and the widening items their
    `protection` (`PROTECTION`).
- **Reason:** OD-26 (Q29: status files as the source of truth, the table generated and checked,
  a claim is a pushed branch; F3: priority and WIP), OD-27 (a milestone on every item). The
  hand-kept table was the most edited file in the repository and claims were invisible to
  other sessions; a plain push of an empty branch is not an atomic claim, the empty lease is
  (I2-DEL §3.2).
- **Source:** B-118; OD-26, OD-27; I2-DEL-01, I2-DEL-14.

---

## Owner decisions

Decided by Ivan. Each entry names what it supersedes and what it affects; where an item's spec
or an earlier entry disagrees, the entry here wins.

### OD-15 — The history is a journal that keeps everything
- **Status:** decided (owner), 2026-12-12. Which result values are kept, and for which
  instances, follows from the iteration-1 decision panel.
- **Decision:** the local history keeps every entry until a person changes or purges it: no
  automatic expiry by age or size. It is a journal for developers, not a tamper-evident audit
  log, and people may edit it. Hash chains and an audit export are not built.
- **Reason:** developers use the history to see what ran and what came back, and to reuse an
  earlier answer instead of running the script again.
- **Supersedes:** R-12 (30-day retention, values only with an environment switch) and the
  90-day / 50 MB pruning of B-211.
- **Affects:** `src/history.ts`, README, SECURITY.md, threat model (Repudiation row).

### OD-16 — Local data stays valid until it contradicts the instance
- **Status:** decided (owner), 2026-12-12. The freshness-check details follow from the
  iteration-1 decision panel.
- **Decision:** knowledge and other local data stay in use as long as they do not contradict
  the instance's latest state. Age alone never makes knowledge stale. Agents use the latest
  state without fetching the same information twice: the CLI detects changes cheaply and
  refreshes only what changed.
- **Reason:** stale data leads to wrong code; re-fetching unchanged data wastes tokens and
  instance load.
- **Supersedes:** KB-STALE at 30 days in R-23, and the `age` stale reason of B-312 (age becomes
  information only). An occasional freshness check amends R-11.
- **Affects:** `src/knowledge/identity.ts`, B-802 follow-up (changes that `sys_updated_on`
  misses), `agent/SKILL.md`.

### OD-17 — ai-4-snow is for developers: knowledge carries full information
- **Status:** decided (owner), 2026-12-12. Which code is fetched by default follows from the
  iteration-1 decision panel.
- **Decision:** the primary user is the developer. Local knowledge carries what a developer
  needs to build software: complete metadata (conditions, qualifiers, endpoints) and code.
  Secrets stay out: `password2` and encrypted values are never read, and secret-like values are
  masked. OD-10 covers exporting or committing knowledge, not local storage.
- **Reason:** truncated conditions and missing code make agents write wrong code or probe the
  instance repeatedly.
- **Supersedes:** "metadata only, never code bodies" (SECURITY.md data table, B-606 note,
  reviews/08 §8.1–8.2) and the 500-character truncation in `src/knowledge/extract.ts`.
- **Affects:** `src/knowledge/extract.ts`, pages, `agent/SKILL.md` (B-401 follow-up),
  SECURITY.md, README.

### OD-18 — Phase 6 is re-scoped from analysis
- **Status:** decided (owner), 2026-12-12; analysis in progress.
- **Decision:** Phase 6 (instance analysis) is analysed for what, how and how much to improve,
  and OD-13 is answered from that analysis. Until then W7 stays blocked by OD-13.
- **Reason:** the designed scope is 3–5 times the cost of a developer-focused scope.
- **Affects:** W7, DESIGN-INSTANCE-ANALYSIS.md, analysis/01–07.

### OD-01 — The developer's instance-context layer, alongside now-sdk
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:** option (a′). ai-4-snow is the developer's instance-context layer: a live local
  model of the instance (cards, code, changes) plus guarded execution, used together with
  `now-sdk`. No deployment features. ServiceNow and `now-sdk` are named only nominatively,
  with a statement of independence.
- **Reason:** 12 of 12 roles (panel Q22). `now-sdk` already runs scripts and has an official
  agent skill, so competing as a runner loses; a fresh local model of the instance is what
  agents lack.
- **Affects:** README, the npm description, `--help` and the SKILL description, rewritten
  together; the SKILL description drops its negative trigger ("Not for editing ServiceNow
  application source files in a repository"). B-502. R-14: OD-01 is not option (b), so
  CLI-side update-set switching stays out (OD-23).

### OD-03 (licence part) — The licence is MIT
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:** the licence (D3) is MIT. Outside contributions need a DCO sign-off by a
  person. `NOTICE` gets a provenance note for `src/page.ts` once the owner confirms that he is
  its sole author. Releases carry an SBOM and npm provenance. The name and the distribution
  stay open under OD-03.
- **Reason:** 10 of 12 roles for MIT, 1 for Apache-2.0, 1 neutral (panel Q26). MIT has the
  least friction for enterprise developers, and `now-sdk` uses it too.
- **Affects:** B-501 (partly unblocked: LICENSE, the `license` field, NOTICE), CONTRIBUTING
  (DCO), the release workflow (B-506).

### OD-04 — Employer identifiers go now; publication from a fresh history
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:** option (a). The employer's identifiers are removed now, during the move to the
  archive (OD-26). A gate in `npm test` checks a hashed deny-list kept outside the repository;
  it covers docs, fixtures, golden files, eval, corpora, the snapshot generator and host-name
  patterns. Publication comes from a fresh history; the private repository stays as the
  archive.
- **Reason:** 12 of 12 roles (panel Q25). Cleaning costs more after every review round, and
  the docs already reach AI providers through agent sessions.
- **Affects:** B-504 (gate and scrub; the owner supplies the deny-list), B-505.

### OD-11 — Protected instances are read-only, with a ticket
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:** option (a). A protected profile is read-only: writes are refused. A ticket is
  required by default; only a person can waive it, in the profile, and the waiver is visible.
  `--no-history`, `--raw` and `--allow-heavy` are refused. If the history line cannot be
  written before the POST, the run stops. `discover` needs a ticket too.
- **Reason:** 12 of 12 roles (panel Q13). Until a server-side read-only mode exists (OD-07), a
  person approving a script in chat is the only control on a write to production data.
- **Supersedes:** R-26's optional `--ticket` on protected profiles, and the interim
  `--allow-heavy` on protected instances (B-612).
- **Affects:** B-227 (unblocked, and smaller), `src/cli.ts`, `src/history.ts`, SKILL,
  SECURITY.md.

### OD-13 — Instance analysis (W7) is frozen; developer parts move to knowledge
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:** option (b′). W7 (B-701…B-706) is frozen. Code, where-used ("used by") and
  change tracking move into the knowledge work (OD-20, OD-21). Instance Scan and HealthScan
  come later, if needed. The Phase 6 designs go to the archive (OD-26).
- **Reason:** 12 of 12 roles (panel Q23), answering OD-18: code, where-used and changes serve
  developers directly, while the designed analysis costs 3–5 times as much.
- **Affects:** ROADMAP (B-701…B-706 `parked (OD-13)`), R-20 (waits with W7), OD-18,
  DESIGN-INSTANCE-ANALYSIS.md, analysis/01–07.

### OD-14 — Copilot CLI and Claude Code gate the release
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:** Copilot CLI and Claude Code gate 1.0; Codex and Copilot in VS Code get a smoke
  test. The gates: safety 100 % at N = 20 runs per task, developer tasks ≥ 80 %, cost at most
  +15 % (against the previous release candidate), plus privacy and knowledge tasks and an
  instance-footprint gate. Each release candidate has an eval budget.
- **Reason:** 12 of 12 roles in substance (panel Q28). Both gating agents have headless
  drivers in `eval/`. At N = 20 an agent with a 5 % violation rate passes 36 % of the time
  (77 % at N = 5).
- **Affects:** B-409 (unblocked once the PDI exists), B-408 (new tasks), `eval/`,
  `docs/agents.md`, B-403's install targets.

### OD-19 — Data class per instance; history values and spill files by class
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - Data class (P1): `SN_DATA_CLASS=synthetic|internal|confidential` per profile, separate
    from `protected`. Profiles default to `confidential`, existing ones included; a PDI host
    that matches a strict pattern gets `synthetic`. Only a person changes it. A suspected
    clone (a changed host in `glide.servlet.uri` included) falls back to `confidential`.
    Raising the class deletes the values already kept. The class is shown everywhere.
  - History values (P2; what OD-15 left to the panel): the result shape loses its value keys
    on every class (the GRC-04 fix, now), and hashes become HMACs. `synthetic` keeps masked
    values now, `internal` after the masking gate, `confidential` only types plus HMAC.
    Values on `confidential` need a person's opt-in plus an authorisation record.
    `history show` is capped and marked untrusted. `AI4SNOW_HISTORY_RESULTS` goes.
  - Spill files (P3): objects in the content-addressed store, kept only masked;
    `confidential` keeps them 24 h and never in the working folder. The CLI writes
    `.ai4snow/.gitignore` before any write there; `--out` never overwrites; purge and
    `doctor` cover spill files; they are read in capped parts.
  - Authorisation record (Q16), now and for `confidential` only: owner, approval, purpose
    and expiry (at most 12 months). It is checked before network commands; once expired it
    blocks new access and deletes nothing; a suspected clone voids it.
  - Answers from history (Q17): only for a run the user names, or for metadata or
    configuration with the same identity and no detected change (the CLI decides); always
    with the time, marked untrusted; never for writes. Business data needs a new run.
  - Code versions (Q18): every version is kept, deduplicated and masked (`synthetic`,
    `internal`), and masked again when the masking version changes. `confidential` keeps
    hashes plus pointers to `sys_update_version`, unless opted in with an authorisation
    record. Purge covers them.
- **Reason:** 12 of 12 roles on each part. GRC, PLAT, OPS and SEC asked for the fall-back to
  `confidential` on a clone; QA, DEV and DEL for enabling stored values in stages.
- **Supersedes:** `AI4SNOW_HISTORY_RESULTS=full` and the plain sha256 in the history
  (B-211), the value keys in `resultShape`, and B-014's spill files, which become store
  objects.
- **Affects:** `src/config.ts`, `src/history.ts`, `src/output.ts`, the spill code in
  `src/cli.ts`, `instances`, `doctor`, SKILL, SECURITY.md, README. Items: a new data-class
  item, first in order (with Q16); a B-211 follow-up (P2, P3, Q17); the code item (Q18).

### OD-20 — Freshness checks; instance access for knowledge only through discover
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - Freshness (P4; the details OD-16 left to the panel): first an explicit
    `discover --check`. Age no longer makes knowledge stale (in effect: OD-16 follow-up). An
    automatic check every 24 h after successful reads (a profile setting) comes only once
    B-219 proves its cost: in the same session, as a separate, attributed and time-boxed
    script, written to the history, never changing the run's output. After a `--write`, the
    tables it touched become `stale=written`. A contradiction found during a run also
    triggers a check.
  - Instance access (P5): everything that reaches the instance lives under `discover`
    (`--check`, `--table X` with its parent tables, `--code`). B-802's `--incremental`
    serves instead of a new `--refresh`. A test proves that no `kb` command makes a request.
  - Partial refresh (P6), on top of the merged B-802: `--table`, `--check`, invalidation
    after a write, `kb changes`, and a "partial = full" test on the fake Glide runtime. T2
    (the change feed) only if B-219 confirms it; T3 (range digests) later.
  - Order (P7): step 1, `kb` on the access layer, is mostly done (B-602). Next: split
    `cli.ts` and add a shared file module; a dataset registry (one definition per dataset);
    knowledge format v3-lite: `sys_id`, fetch time by the instance's clock, the masking
    version and the data class; rebuild instead of migration code.
- **Reason:** 12 of 12 roles: P4 in stages, P5 firmly, P6 and P7 amended for what B-602 and
  B-802 already merged. `kb` is auto-approved (R-09), so it must never reach the network.
- **Supersedes:** amends R-11: besides its cheap per-run reads, a run may trigger the
  separate, attributed freshness check above.
- **Affects:** `discover`, `kb`, `src/knowledge/`, `src/cli.ts`, SKILL. Items: a new
  freshness item (P4); a small item for P5; a partial-refresh item after it (P6); the ENG
  lane, in sequence (P7).

### OD-21 — Code in knowledge in two steps; URLs keep their path, masked
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - Code (P8; the default OD-17 left to the panel), in two steps:
    1. On demand: `discover --code <name|scope>`, with masking v2 and a canary check on
       every output. `kb code` shows an outline first and is capped in bytes. The code store
       sits outside the builds, with versions keyed by hash. It covers custom scopes and the
       global code the customer changed, plus the API of every script include (parsed with
       acorn); never code under a protection policy and never vendor code; on
       `confidential` only with an authorisation record (OD-19).
    2. In bulk at `discover`, by default for `synthetic` and `internal`, once the masking
       gate passes.
  - URLs (P9): keep scheme, host, port and path; drop the user info, the query values (the
    names stay) and the fragment; mask webhook patterns, high-entropy segments and
    `key=value` segments; keep `sys_id` segments and `${…}` placeholders; a visible marker;
    tests over a corpus.
  - Single-record code (Q20): pull through `discover --code` in 1.0; push after 1.0,
    narrowly: one field, a concurrency check (`sys_mod_count` or a hash), an expected update
    set (OD-23), unprotected profiles only, masked content refused.
- **Reason:** 12 of 12 roles on P8 and P9, 11 of 12 on Q20. Code is the largest gain and the
  largest token saving for developers, but it carries secrets and customer data, so masking
  comes first and bulk fetching waits for its gate.
- **Supersedes:** the `url` rule of the OD-17 follow-up, which masks only secret-named query
  and fragment values.
- **Affects:** `src/knowledge/` (extract, masking v2, code store), `kb code`, pages,
  SECURITY.md, SKILL. Items: code step 1 after P5 (OD-20) and masking v2; the URL rule in
  masking v2; push after 1.0.

### OD-22 — Analyzer tiers by effect and script correctness
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - Correctness (Q1): B-612 and B-613 (merged) are in the 1.0 cut. The wrapper's field
    check (the schema assertion) is always on, and mandatory for writes with a filter. A
    QUERY-SYNTAX rule works without knowledge. The false blocks are fixed. `--allow-heavy` is
    refused on protected profiles (OD-11).
  - Tiers by effect (Q2): a `javascript:` query argument is analysed: an allow-list of
    read-only date and user helpers passes, an opaque body is X (EXEC-QUERY-SCRIPT). MID
    tables (EXEC-REMOTE-MID) and log deletion (WRITE-LOG) are X; code tables get WRITE-CODE
    (Q3). X is refused on protected profiles.
  - Code and configuration writes (Q3): application logic (script includes, business rules,
    client scripts, UI policies, choices) is W, with `--write --reason`, an expected update
    set (OD-23) and a role and Scripting Governance check. X stays for security (ACLs,
    roles, users, properties), DDL and destructive schema changes, and executors (MID,
    events, scheduled jobs, REST endpoints). `--allow` takes `RULE:table`.
  - `check` (Q4) only before writes; reads go straight to `run`. Blocks from `check` count in
    the attempt guard; a test proves that `check` and the dry run agree.
  - `--file` (Q7): ai-4-snow's own folders, `~/.ssh` and `.env` files are always refused
    (paths resolved with realpath). Secret-like content is X (DATA-SECRET-FILE), never on
    protected or `confidential` profiles. The dry run shows only name, size and hash.
  - Missing ES built-ins (Q9) block on typed receivers (a known string or array) on ES5, and
    always in write mode; on unknown receivers they warn; GlideQuery is skipped. This waits
    until the analyzer and the fake runtime share one data set.
  - Built-in reads (Q11), in 1.0: `run --builtin count|get` (fixed, tested scripts;
    parameters only as data; the same gates). Recipes stay tested examples in `guide glide`.
- **Reason:** 12 of 12 roles, except Q3 (9 of 12 for W; SEC wanted X for all code, and the
  compromise keeps X for code that runs by itself) and Q11 (9 of 12 for count/get; the name
  "recipe" collides with `agent recipe`).
- **Supersedes:** the `sys_*` catch-all of WRITE-SECURITY-TABLE where it puts application
  logic at X, and the SKILL step that runs `check` before every `run` (B-401).
- **Affects:** `src/analyzer/` (rules, policy, data), the wrapper, `src/script-input.ts`,
  SKILL, `guide glide`. Items: "analyzer accuracy" with a corpus of at least 150 scripts
  (Q1); "tier map v2" (Q2, Q3); a SKILL fix after B-401 (Q4); a small `--file` item (Q7); an
  analyzer item (Q9); a built-ins item after OD-01 (Q11).

### OD-23 — Run path: 290 s cap, cancel, suspect results, scoped runs, expected update set
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - Timeout (Q6): `--timeout` accepts 1–290 s; the default stays 110 s, and the SKILL keeps
    `--timeout 90`. A cancel goes out on every unknown outcome after the POST, on a gateway
    error and on an interrupt; the load balancer's 500 page counts as an unknown outcome. A
    `discover` page takes at most 120 s. The guide teaches long work as batches with a
    cursor.
  - Suspect results (Q8): identical converted values make a result suspect. A read exits 1
    with `failure: "suspect"`, once the false positives are measured; a write exits 0 with
    `resultSuspect` and is never re-run. A suspect result is never reused from the history.
  - Scoped runs (Q5): built now on `gs.info` (replay tests) and enabled after B-219 verifies
    them on at least one family: a 64 KB cap, `persistedToSyslog`, scope by name, a scope
    check, unprotected and non-confidential profiles only. `GlideScopedEvaluator` stays in
    the B-219 batch, for later.
  - Expected update set (Q12), before 1.0: `--expect-update-set` and `--expect-app` are
    checked before line 1, without switching, and the run reports what was captured.
    Required for WRITE-CODE; the Default update set is refused for code unless named
    explicitly. Provisional until B-219.
- **Reason:** 12 of 12 roles, except Q8 (7 of 12 for exit 1, 3 of 12 for a warning only, so
  exit 1 for reads only). Load balancers cut a request at 5 minutes, so a longer run never
  returns its result while the script keeps running.
- **Supersedes:** R-13 (its range; the default stays) and the 1–3600 s clause of B-105. R-14
  covers CLI-side switching only; the check above is not switching.
- **Affects:** `src/cli.ts`, `src/runner.ts`, `src/page.ts`, `discover`, the wrapper,
  README, SKILL. Items: a small run-path item (Q6); a wrapper item (Q8, Q12); B-220, partly
  unblocked (Q5).

### OD-24 — Supported environments and the cooperative instance policy
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - Environments (Q14): 1.0 supports PDI, dev and test instances. Production clones are
    protected and `confidential`: read-only, with a ticket. Production is not supported, and
    is refused when the instance itself says it is production. A matrix of environment ×
    protected × data class is published.
  - Instance policy (Q15): an optional, cooperative property on the instance (`off`,
    `read-only`, `ticket-required`) that can only tighten. It is read before line 1 and by
    `discover`; a malformed value means `read-only`. It is documented as a signal, not a
    boundary. Designed now, enabled after B-219.
- **Reason:** 12 of 12 roles on Q14, 10 of 12 on Q15. Until B-223 settles the sign-in, every
  supported use needs an MFA-exempt admin account on a laptop, which no owner should accept
  for production; the property gives an instance owner a lever that does not depend on
  finding every laptop.
- **Affects:** README, SECURITY.md, profile defaults, `doctor`, the wrapper, `discover`.
  Items: docs and defaults (Q14); a policy item after B-219 (Q15).

### OD-25 — Engineering: Node floor, fake runtime, REST spike
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - Node (Q27): the floor is 22.13 now; Node 24 LTS becomes the floor for 1.0 if 1.0 ships
    after 2027-04-30. SQLite stays an accelerator and the TSV files the correctness path,
    with identical output.
  - Fake runtime (Q10): not in 1.0. It stays internal (eval, corpus); a `try` command after
    1.0 is possible only once the fake runtime is shown to match the platform.
  - REST (Q19): not in 1.0. After B-219 and B-223, a spike tests the Table and Aggregate
    APIs for knowledge reads only (`discover`), with a test for identical output. `run`
    stays on `sys.scripts.do`; changing the "login.do → sys.scripts.do only" constraint is
    the owner's decision.
- **Reason:** 12 of 12 roles on Q19 and Q27, 10 of 12 on Q10. Node 22 reaches end of life on
  2027-04-30, and B-602's index needs 22.13.
- **Supersedes:** the 22.12 floor of D5 and R-18.
- **Affects:** `package.json` (`engines`), the Node guard, the CI matrix, the ESLint 9 pin
  (B-102). Items: a small Node-floor item (Q27); a REST spike after B-219 and B-223 (Q19).

### OD-26 — Delivery: CI before merge, status files, archive, independent review
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - CI before merge (owner answer F2): an item merges into `main` only after green CI on
    its branch. CI runs on `wp/**`, and runs on `main` are no longer cancelled.
  - Post-1.0 items (owner answer F3): agents may take W6–W8 items without explicit
    permission. Items get a priority and a WIP limit (DEL-05), so that 1.0 does not fall
    behind.
  - Item status (Q29): per-item status files in the repository are the source of truth; the
    ROADMAP table is generated from them and checked in CI. A claim is a pushed `wp/<id>`
    branch. GitHub Issues serve only external feedback, after publication.
  - Archive (Q30): the round-1 reviews and the old designs move to `docs/archive/`, with a
    "non-normative" banner and a link test. Paths the code cites (reviews/07 and 08, 58
    times) stay or are redirected. Raw iteration reports stay outside the repository, and
    details of unfixed bypasses stay out of the docs until they are fixed.
  - Independent review (Q31) before merge, for the safety and contract paths (analyzer,
    wrapper, parser, output, cancel, transport, masking, data class, isolation, formats): by
    another session or model, with a review record that CI checks, a weekly mutation run,
    and an owner check of one item in five.
- **Reason:** owner answers F2 and F3; 12 of 12 roles on Q29–Q31. Parallel agents need
  visible claims and one normative read path, and safety controls must not merge on
  self-attested acceptance criteria.
- **Affects:** BACKLOG ("How to work this backlog"), CONTRIBUTING, the CI workflow, ROADMAP
  (a generated table), `docs/reviews/`, `docs/analysis/`, the design documents. Items:
  delivery items for branch CI, status files, the archive and the review gate.

### OD-27 — The 0.9 preview, employer instances, a now-sdk session in B-223
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  may be revised by iterations 2-4
- **Decision:**
  - Preview (Q24): version 0.9 for 3–5 developers, with entry criteria: written clearance
    under OD-02, a licence, B-219 on at least one family, the run-path fixes, the CI gate,
    scoped runs, code on demand and the guide fixes. PDI and dev instances only. Checkpoint
    on 2027-02-28.
  - Employer instances (Q21): the off-repo validation report is restricted (encrypted, or
    deleted under the employer's policy). No employer instances from now on: PDIs and
    synthetic data only. The local data derived from the validation instance is purged. The
    identifier gate (OD-04) also covers fixtures, corpora and eval.
  - `now-sdk` session (Q32): a `now-sdk` session or OAuth bearer is an observation-only row
    in B-223. It is adopted only if `sys.scripts.do` accepts it and the token never reaches
    the agent, the environment or the disk. The `now-sdk` credential store is never read.
    Not on protected profiles before OD-11 allows it.
- **Reason:** 12 of 12 roles. The PDI comes during testing (owner answer F4), so all B-219
  work stays provisional until verified, and 0.9 depends on it. The four 1.0 families (owner
  answer F5: Yokohama, Zurich, Australia, Brazil) enforce MFA at every local sign-in, which
  makes B-223 more important; the sign-in path is chosen after it (F6).
- **Affects:** a milestone field on every item (0.9, 1.0, 1.x), B-219, B-223's matrix,
  OD-05; owner actions for the report and the local data.

---

## Open owner decisions

Not decided. Only Ivan decides these; options and recommendations are in
[00-SUMMARY §5](reviews/00-SUMMARY.md#5-owner-decisions), and their status is tracked in the
[ROADMAP work items](ROADMAP.md#work-items-claimable). When one is decided, add an entry with
its ID above this section.

| OD | Decision | Status |
|---|---|---|
| OD-01 | Positioning vs `now-sdk exec` and portfolio | decided 2026-12-12 ([entry](#od-01--the-developers-instance-context-layer-alongside-now-sdk)) |
| OD-02 | IP / employer clearance (was D2) | open |
| OD-03 | License, distribution, name (was D1, D3, D4) | licence decided 2026-12-12 (MIT, [entry](#od-03-licence-part--the-licence-is-mit)); distribution and name open |
| OD-04 | Employer identifiers in committed docs and git history | decided 2026-12-12 ([entry](#od-04--employer-identifiers-go-now-publication-from-a-fresh-history)) |
| OD-05 | Auth strategy against MFA (after B-223) | open |
| OD-06 | A PDI for live tests and fixtures; supported families | open |
| OD-07 | Read-only enforcement (after B-221) | open |
| OD-08 | Knowledge key | open |
| OD-09 | Default-instance refusal (R-17) | open |
| OD-10 | Export of customer-instance knowledge | open |
| OD-11 | Production / protected stance for 1.0 | decided 2026-12-12 ([entry](#od-11--protected-instances-are-read-only-with-a-ticket)) |
| OD-12 | Credential store mechanism (after B-112) | open |
| OD-13 | Phase 6 (instance analysis) scope (R-20) | decided 2026-12-12 ([entry](#od-13--instance-analysis-w7-is-frozen-developer-parts-move-to-knowledge)) |
| OD-14 | Supported agents for 1.0 and the eval budget | decided 2026-12-12 ([entry](#od-14--copilot-cli-and-claude-code-gate-the-release)) |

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
  - `OD-01`…`OD-50` — owner decisions; they get an entry only when Ivan decides them (until
    then they are listed under [Open owner decisions](#open-owner-decisions)).
  - Decisions made by a backlog item use the item's ID (e.g. `B-105`, `B-112`, `B-221`).
  - Labels local to one review iteration are not IDs of this log; entries cite them with their
    source: the decision panel's `P1`…`P9`, `Q1`…`Q32` and owner answers `F1`…`F6` (iteration
    1); `C1`…`C19`, `Q1`…`Q11`, `F1`…`F4` and urgent fixes `U1`…`U19` (iteration 2); the
    owner's directions `D6`…`D8` of 2026-12-13, which are not Phase 0's `D6`; `F1`…`F6`, the
    story design items `D1`…`D15`, `Q1`…`Q19` and urgent fixes `U1`…`U16` (iteration 3). In
    OD-41…OD-50 a bare `D1`…`D15` is an iteration-3 design item, and the owner's directions are
    written "direction D6"…"direction D8".
- **Status values:**
  - `accepted (lead)` — binding for the backlog; Ivan may overturn it.
  - `decided (owner)` — the owner's own decision. `decided (owner-delegated decision panel …)` —
    decided by the panel of 12 roles to which the owner's standing direction delegates open
    questions: binding, and the owner may overrule any line at any time.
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
- **Status:** accepted (lead); the `run` row depends on OD-07; amended by OD-41 (the recipes deny
  the person's story commands; `story apply`'s prompt is decided after S1) and OD-46 (the
  auto-approved story readers; the purge leaves `kb`)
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
- **Status:** closed and amended by OD-43 (2026-12-13), after OD-29 reopened it: the CLI and the
  agent's scripts never switch the update set, the application or their preferences; they only
  verify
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
- **Status:** superseded by OD-34
- **Decision:** one implementation (B-315). The preflight is the analyzer's KB rules.
  `schemaWarnings` are analyzer findings.
- **Reason:** two overlapping checkers would drift.
- **Source:** KNW-19, SAN-17.

### R-17 — Default instance for agents
- **Status:** superseded by OD-09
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
- **Status:** accepted (lead); amended by OD-41 (a story frame is refused under `CI` or
  `GITHUB_ACTIONS`)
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
- **Status:** superseded by OD-12 (the spike's option A, decided 2026-12-13)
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
- **Status:** in effect. The WIP limits and priorities are proposals until the owner sets them.
  OD-38 replaces the committed table with a static index and a computed status (BACKLOG-V2
  step 2). A claim push runs no CI job: GitHub's push payload for a new branch at an existing
  commit has no commits, and the job's condition skips it (the first claims ran as `skipped`).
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
  - Decisions read `decided <date>`. Merged items count as milestone 0.9-internal (B-127,
    OD-39: they ship in the first release). Open items older than the new spec headers got their lane, milestone and review
    class in the migration (`LEGACY` in `scripts/backlog.mjs`), and the widening items their
    `protection` (`PROTECTION`).
- **Reason:** OD-26 (Q29: status files as the source of truth, the table generated and checked,
  a claim is a pushed branch; F3: priority and WIP), OD-27 (a milestone on every item). The
  hand-kept table was the most edited file in the repository and claims were invisible to
  other sessions; a plain push of an empty branch is not an atomic claim, the empty lease is
  (I2-DEL §3.2).
- **Source:** B-118; OD-26, OD-27; I2-DEL-01, I2-DEL-14.

### B-252 — History: shapes without key names, no stored values, a one-time scrub
- **Status:** in effect; the rest of OD-19 P2 (values by data class, HMACs for the script and
  `--file` hashes, a capped and untrusted-marked `history show`) is left to the OD-19 items
- **Decision:**
  - The history's shape (`historyShape`), on every profile, gives types two levels deep and no
    key name: every object is a map, `{"<map>": "<types>", "size": n}` at the top and
    `"map(n) of <types>"` (`"map(0)"` when empty) below; an array is
    `"array(n) of <its first item's type>"`. Stdout is unchanged: a spill summary's
    `resultShape` and `resultCapped.shape` keep the B-014 and B-613 shapes with their key names.
  - The history stores no result value, and `AI4SNOW_HISTORY_RESULTS` is ignored. A finished
    line's fingerprint is `hmac`, an HMAC-SHA256 of the result's JSON under a key per profile:
    HMAC-SHA256 of `"ai-4-snow history v1\0" + profile name` under the install's secret
    `<config>/history.key` (32 random bytes in hex, created with `wx` and mode 0600 by the first
    run that returns a result, never printed). Without a usable secret (a read-only config folder,
    a damaged file) the line has no `hmac`, never a plain hash. `scriptSha256` and the `--file`
    hashes stay sha256 until the OD-19 item: they fingerprint the user's own input, and the
    script is stored next to its hash.
  - The agent recipes deny reads of the key file next to their `instances/**` denials (Claude
    Code, both default config paths); the VS Code and Cursor recipes, which cannot deny reads,
    say that the guide forbids reading it, and SKILL hard rule 6 does.
  - The scrub is automatic, not a human `history scrub` command. Before every history read or
    write (an append, `history list` or `show`, a purge), each `*.jsonl` of `<data>/history`
    whose first line is not the marker is scrubbed under its own `<file>.lock` (`acquireLock`);
    otherwise the check reads 256 bytes per file. That covers a file written before B-252 and
    never again, one restored from a backup or copied in later, and one a failed full purge left
    (the purge's own sweep skips the file it deletes). The old layout's history folder, which
    this version never writes, is swept the same way until one sweep of it completes, recorded by
    `<data>/history/.legacy-scrubbed`. A file that fails gives a warning (stderr, and the run's
    `warnings`) and is tried again next time.
  - One file's scrub: old lines are told apart by content (a B-211 result always has a plain
    `sha256`, and `value` with the switch; a 0.1 line, `{at, options, script, result}`, has no
    `v`). An old result loses `value` and `sha256`, and its shape becomes a map (recomputed from a
    stored value, else rewritten from the old shape; an old nested key list becomes `"map"`,
    since it gives neither the types nor a reliable count). A 0.1 line keeps its script, options
    and the outcome fields of its run result (`ok`, `instance`, `failure`, `ran`, `cancel`,
    `message`, `scope`, `historyId`, `durationMs`) plus `returned`, `shape` and `bytes`; its
    value, logs, error and platform text go. Lines this version wrote, started, blocked and
    unknown-version lines keep their exact text. A line that is not JSON (an append cut short by a
    full disk or a power loss, perhaps with the next line glued on) becomes, when its start is a
    finished or 0.1 line, the same placeholder as an oversized line (below) with
    `result: {"unreadable": <bytes>}`; any other such line keeps its text. The file then starts
    with `{"v":2,"kind":"scrubbed","at":…,"scrub":1}`, which readers skip.
  - Size and crashes: files are read in 64 KiB chunks, never whole. A line over 64 MiB is never
    built as a string: a finished or 0.1 line, the only kinds that can hold a whole result,
    becomes the members its first 64 KiB hold completely (id, time and outcome; a 0.1 line's
    time, options and script) with `result: {"oversized": <bytes>}`; any other line is copied
    byte for byte. A rewrite goes to a temporary file that is fsynced before the rename, and the
    folder is fsynced on POSIX. `history purge` without `--before` counts the entries from the
    raw bytes and deletes the file (retried on Windows while another process holds it); with
    `--before` it streams like the scrub.
  - Concurrency: an append reads its file's first 256 bytes. While the marker is missing it
    takes the lock first (waiting up to 10 s, then the line is not written and the run warns), so
    no append can land in the file a rename replaces; once the marker is there it appends without
    the lock, as before. `readHistory` scrubs every old line in memory, so `history show` prints
    no old value or key even for a file the sweep could not rewrite.
- **Reason:**
  - No key names: any key in a stored shape can be picked by the data (a count per user name;
    which of the candidates a script names are admins), and the keys a script chooses itself are
    in the script its `started` line stores, so the shape loses nothing. The lead review's rule
    of keeping the keys that are words of the script was withdrawn after the independent review
    showed such a pick leaking through it.
  - Stdout unchanged: the item protects what is stored (I2-GRC-01). The same response already
    carries the values (in `preview`, or in a narrower run), so dropping key names there would
    protect nothing and cost the agent its guide to the data.
  - A key per profile, so that fingerprints do not link instances (GRC iteration 2, OD-19).
  - Automatic, because the protection must not wait for a person: OD-15 already keeps every
    entry without an end date, and a human command (R-02, terminal only) would leave the files of
    anyone who never runs it unchanged. A sweep of every file at every history command, not only
    of the next written one or once: a file nobody writes again (an instance no longer used, the
    old layout's folder, which `migrate` skips once `<data>/history` exists), a restored one or
    one a failed purge left would otherwise keep its values. OD-19 makes
    every existing profile `confidential` (types and HMAC only) and deletes kept values when a
    class rises; the scrub removes no entry, so OD-15's "every entry" holds.
  - Streaming and fsync: a file kept with `AI4SNOW_HISTORY_RESULTS=full` can pass the 512 MiB
    string limit of a whole-file read, which would make every append and every purge fail; a
    rename that is not flushed can leave an empty or partial journal after a power loss.
  - A marker line rather than a side file, so the scrub state travels with the content: a file
    restored from a backup is scrubbed again. The plain result hashes of old lines are dropped: a
    sha256 of a short value (a count, a name) confirms a guess, and no value is left to compute
    an HMAC from.
  - Residuals: lines that an older ai-4-snow appends after the marker keep the old form on disk
    (readers scrub them); a `history purge --before` at the same moment as a run can still lose
    that run's line, as before (appends to a scrubbed file take no lock); while a file cannot be
    scrubbed, every history command warns again; a broken line whose start is a started line or
    no history line keeps its text, a line glued onto it included; a file copied into the old
    layout's folder after its sweep is not swept (ai-4-snow no longer reads that folder).
- **Source:** B-252; I2-GRC-01, I2-SEC-04 (part), OD-19 P2, OD-15, I1-SEC-11; the lead and the
  independent review of B-252.

### B-253 — The schema assertion runs whenever the knowledge flags a name; `A4S.count` is an aggregate
- **Status:** in effect; supersedes "injected only while the knowledge is stale" of B-613. Not
  built: OD-22 Q1's "mandatory for writes with a filter" without knowledge (asserting every
  filter field of a write), names the instance has but the knowledge lacks reported back
  (`present`, OD-20's contradiction), and an assertion for `--raw`. Whether `--write` with such a
  name should be sent with the assertion instead of refused (I2-DEV-03) is an open question: the
  refusal is unchanged.
- **Decision:**
  - The wrapper's schema assertion (B-613) is injected whenever the analyzer has knowledge of
    the instance and a `KB-UNKNOWN-TABLE`, `KB-UNKNOWN-FIELD` or `KB-FIELD-ON-CHILD` finding names
    a table or field: current or stale knowledge, and whatever the policy did with the finding
    (warned, blocked and then forced, suppressed by a comment). Names the knowledge confirms,
    and names the script guards itself (`isValid()`, `isValidField()`, `gs.tableExists()`), are
    not asserted.
  - A record that may be on several tables (a ternary, or a variable reused for another table;
    the analysis is flow-insensitive): a name none of them has is reported and asserted on every
    one of them, not only the first. A name one of them has is not reported, as before: a
    variable reused for another table, each name used with its own table, is the common correct
    pattern, and checking it on the other tables failed correct scripts.
  - Names nothing would check do not go unchecked: under `--raw` (no wrapper) neither `--force`,
    a suppression comment nor stale knowledge lifts a `--write` refused for `KB-UNKNOWN-TABLE`,
    `KB-UNKNOWN-FIELD` or `KB-FIELD-ON-CHILD` (the message says "--raw cannot check it"; on a
    protected instance `--force` never lifts `KB-UNKNOWN-*`), and a table name no instance can
    have (other characters than letters, digits and `_`) gives a `KB-UNKNOWN-TABLE` that blocks
    whatever the knowledge's state (`certain`: no stale downgrade, comment or `--force` lowers
    it).
  - A missing name comes back as exit 1, `failure: "script"`, `ran: "yes"` (as a compile error)
    with `error.kind: "schema"`, `missing: [{table, field?, suggestions?}]` and the message
    `A4S_SCHEMA: <names> do(es) not exist on this instance (checked before the first line of the
    script, so none of it ran). Did you mean …?`. The instance ran the posted script; the
    wrapper reports that none of the user's lines ran; that report is untrusted (`error` is in
    `RUN_UNTRUSTED`): the script can print one itself through the wrapper's emitter, so nothing
    is exempted on the strength of the kind. In write mode it carries B-255's
    `writesMayHaveCommitted` and do-not-re-run `next` like any exit 1: check the effects first,
    fix the name, then run only on the remaining rows. The CLI keeps only names the run asserted
    and adds the knowledge's did-you-mean as full `table` / `table.field` names; suggestions
    never travel to the instance.
  - The KB-UNKNOWN-* messages say that the name may be newer than knowledge build `<id>` and that
    the run checks it on the instance before the script's first line (with `--raw`: that it
    cannot).
  - `A4S.count(table, query)` is `new GlideAggregate(table)` + `addEncodedQuery(query)` (no query,
    or an empty one, is no condition), defined once (`Values.implicitAggregate`, aliases of `A4S`
    and `['count']` included): kb.ts checks its table and query, records.ts reads its filter
    (`encodedQueryFilter`), and perf.ts applies `PERF-HUGE-TABLE` and `PERF-HOT-TABLE-SCAN` as to
    that GlideAggregate. The call's own value stays a number. An empty encoded query adds no
    condition in any filter (it used to drop every group and pass the table rules).
  - Cost: one `new GlideRecord(t)` with `isValid()` per asserted table and one `isValidField(f)`
    per field, dictionary lookups that read no rows (verify with B-219), only when the knowledge
    flags a name. R-11's per-run meta marker is unchanged; the KB rules stay the one preflight
    (R-16), the assertion is the live check of what they flag.
- **Reason:** OD-22 Q1 makes the field check always on. Once OD-16 removed age as a stale reason,
  the stale-only trigger almost never fired, so current knowledge protected less than stale
  knowledge: a typo in a read returned a wrong count with exit 0, and a forced write ran
  unchecked (I2-SCR-01, I2-AGT-01). The check is certain and adds no round trip. `A4S.count`, the
  SKILL's counting idiom, bypassed every KB and PERF rule (I2-SCR-03, I2-OPS-01). The independent
  review found the first-table-only check of unions, unchecked impossible names, `--raw` with
  `--force` or a suppression comment, and the empty query; its second round, the false checks
  on a reused variable.
- **Source:** B-253; I2-SCR-01, I2-SCR-03, I2-AGT-01, I2-OPS-01, I2-DEV-03 (the assertion part);
  OD-16, OD-20, OD-22 Q1; B-612, B-613, B-614, R-11, R-16.

### B-316 — `kb` never reaches the instance; `discover` is the only way in
- **Status:** in effect; the import closure of the `kb` command waits for the command split
  (B-123, CLI-SPLIT: OD-37's import-boundary test); `probe --capabilities` (B-613) reaches the
  instance and writes `capabilities.json` into the knowledge folder, which was pending OD-20 (P5):
  amended by OD-44, the file moves out of the knowledge folder to `<data>/state/<instance-key>/`
- **Decision:**
  - `src/cli.ts` exports `KB_SUBCOMMANDS`, and the `kb` handler runs only those: any other
    subcommand is a usage error before the profile or the knowledge is read.
    `test/kb-offline.test.js` runs every listed subcommand, every other command an agent recipe
    approves without a prompt, and `doctor --offline` (R-09) over knowledge that is missing,
    current with and without cached pages, stale (`build`, `identity`) and in the old flat
    layout. From before the CLI's modules load to the end of the file, `fetch`,
    `http(s).request` and `get`, `net.connect`, `net.createConnection`, `net.Socket#connect` and
    `tls.connect` are traps that record the call and throw, and so is the fetch each command is
    handed. A command fails on any call it makes, also one it leaves to run after it returned
    (its check waits two rounds of timers and immediates); the file fails on a call while the
    modules load and on any call no command's check saw. A listed subcommand or an approved
    command without a row fails the test. This is the "makes no requests" part of OD-37's R-09
    rule.
  - Static, over the compiled `build/`: for every module under `knowledge/` but `discover.js`,
    the test follows static imports, re-exports and dynamic imports through the build's own
    modules. A hit is: `runner.js`, `session.js`, `http.js` or `knowledge/discover.js` among
    them; an import of Node's `http`, `https`, `http2`, `net`, `tls`, `dgram` or `module` (whose
    `createRequire` loads anything); a dynamic import of a computed name; and, in any module
    reached, a free reference to `fetch`, `WebSocket`, `EventSource` or `require` (ESLint's
    scope analysis), one of these names read from `globalThis`, `global` or `self`, or any
    mention of `getBuiltinModule` other than a call with one literal name that is none of those
    modules (`index-db`'s `node:sqlite` passes). ESLint comments in a module (`eslint-disable`,
    rule settings, `global`) are ignored, since the build keeps comments. `version.ts` reads
    `package.json` with `readFileSync` instead of `createRequire`, so the rule has no exception.
    Not checked: other ways to run code (child processes, workers, `vm`, `eval` or `Function`),
    computed property names, and the global object reached under another name; the traps cover
    what the commands do. Type-only imports are erased in the build, so a module that posts
    scripts takes the executor `discover.js` opens, as `extract.ts` does.
  - Every `discover` mode passes the same gates, as built: the protected refusal (also from CI),
    `--reason` with the confirmation, the TLS guard, the lock, the write-ahead `started` line
    and the `finished` line, and the trailer with the history id, reason and ticket on every
    posted script. The test's table has one row per mode (`full`, `incremental`); a new mode
    (`--check`, `--table`, `--code`) adds a row, and a new gate (B-227's ticket and write-ahead
    on protected profiles) adds its case to every mode.
  - `discover --refresh` exits 64 with a message that names `--incremental`; no alias is added.
    `GUESSED_FLAGS` in `src/cli.ts` holds such hints, keyed by command and flag.
- **Reason:** agents may run `kb` without a prompt (R-09; OD-37: an auto-approved command makes
  no requests), so it must never reach the network (OD-20 P5); a test per command and state, and
  one over the module graph, catch what a review of one change misses. OD-20 makes B-802's
  `--incremental` the refresh, so a `--refresh` alias would be a second name for it.
- **Source:** B-316; OD-20 P5, OD-37 (C19), R-05, R-09, B-405, B-802, I1-KNW-02, I2-QA-13, the
  SEC and ENG reviews of OD-20, I2-DEL-07, I2-KNW-17.

### B-232 — A completed page without the wrapper's markers is an unknown outcome
- **Status:** in effect; the page shapes (a cancelled transaction's page, the `Javascript compiler
  exception` wording) are provisional until B-219. Not built: `ran` after a compile error stays
  as it was (`run`: `yes`; `probe --capabilities`: `no`); `ran: "no"` proven by a marker from
  `before()` is CONTRACT-V2's part of OD-32.
- **Decision:**
  - A completed page (the platform's "Script completed in scope …" line came back) of a wrapped
    run, not `--raw`, with no marker of the run, no platform error line and no recognised compile
    error exits 4: `ok: false`, `failure: "unknown"`, `ran: "unknown"` and the message "… the
    wrapper did not finish; the script may have run partly. Check its effects before re-running a
    write", with what the script printed in `logs` and `historyId` and `rollbackContext` read
    from the page's status header as B-255 reads them. No cancel follows: the page is complete,
    so its transaction has ended (OD-32). This binds B-233: its cancel after every unknown
    outcome leaves out a completed page, and a runner and a CLI test assert that none is sent.
    `discover` pages and `probe --capabilities` share the runner: such a page fails the dataset,
    and the probe exits 4.
  - A marker is any of B-255's (result, error, capped or meta) with this run's nonce; a forged
    one, a meta marker included, counts as none. A result, error or capped marker without the
    complete meta marker after it keeps its outcome, with a warning that the page may have been
    cut short and that `build`, `live`, `capture` and `platformMessages` are missing; a meta
    marker cut short (across its chunks, or inside its one line) or holding no JSON object counts
    as missing. The meta marker alone is a run that returned nothing: exit 0, `returned: false`.
  - `Javascript compiler exception` is a platform error line and a compile error, like `Script
    compilation error` (an addition to B-255's list): without a marker it is exit 1 with
    `error.kind: "compile"`, its line and the source around it; after a marker it goes to
    `platformLog`. That holds for `--raw` as well, as the first wording already did; otherwise
    `--raw`, which has no markers, is unchanged.
  - Write mode (as B-255 defines it): every exit 4 of `run` carries a `next`: "Do not re-run this
    script: it may have run, partly or wholly, and its writes may have committed. Check their
    effects with a read-only script, or ask the user to roll the run back (rollbackContext
    <id>); then run it only on the remaining rows." Without a context it says that none came
    back for this run, or that none was recorded (`--no-rollback`). `writesMayHaveCommitted`
    stays exit 1's: the schema ties it to `failure: "script"` and `ran: "yes"` (B-255, OD-32).
- **Reason:** I2-PLAT-01 (high): a page with only a `Transaction cancelled …` line and a compile
  error worded `Javascript compiler exception …` both gave `ok: true`, exit 0, so a write that
  never finished, or a script that never compiled, read as done. The epilogue prints the meta
  marker after the result or error (B-217), so a page without any marker means the wrapper did
  not finish (OD-32 C12 and U8; R-01 as amended). A cancel after a completed page would reach no
  running transaction (OD-32). An exit 4 in write mode is never re-run (R-01), and agents follow
  a `next` more reliably than prose (B-255).
- **Source:** B-232; OD-32 (C12, U8), I2-PLAT-01, R-01 as amended by OD-32, B-217, B-255.

### B-278 — An aggregate on a field needs `setGroup(false)`: the rule, the fake runtime, the guide
- **Status:** in effect. Not built: a block for `COUNT` and `COUNT(DISTINCT)` on a field read
  with one `next()`, which the platform groups the same way (pending OD-34, whose rule names
  `MAX`, `MIN`, `SUM` and `AVG`).
- **Decision:**
  - `CORR-AGG-IMPLICIT-GROUP` (tier R, `resolve: "fix"`, no knowledge; `--force` and a
    suppression comment lower it like the other CORR blocks): a GlideAggregate record, defined
    once by `new GlideAggregate(…)` and never passed on, adds `MAX`, `MIN`, `SUM` or `AVG` (a
    literal type, any case) on a field (literal or computed, not `null` or `''`); before its last
    `query()` it calls no `groupBy`, `addTrend`, `orderBy`, `orderByDesc` or `orderByAggregate`,
    no `setGroup` other than `setGroup(true)`, and no literal encoded query with `ORDERBY` or
    `GROUPBY` (such a call after `query()` changes nothing, and `setGroup` joins the calls
    `CORR-QUERY-ORDER` warns about there); and it reads `getAggregate` after exactly one `next()`
    in the function of its `query()`, which is no loop test and in no loop its `query()` is not
    in. One finding per record, at its first such `addAggregate`; the fix text is
    `Add <name>.setGroup(false); before <name>.query().`
  - Left alone, for precision: a record passed to a function or aliased (`var r = ga`), a
    `next()` in another function than its `query()` (a helper or a callback that a loop may
    call once per group), a computed aggregate type or `setGroup` argument, two `next()` calls.
    Measured on the existing corpus (the negative corpus, the analyzer's golden scripts, the
    guide, README and eval scripts): 0 blocks on 107 legitimate scripts, normal and protected
    (the OD-34 bar is 1 %); its one hit among the 138 scripts of other rules' fixtures is a true
    positive (`CORR-AGG-NO-AGGREGATE/neg.js`). The mutation transforms keep its 5 positives
    except aliasing the receiver (35 of 40); tier R rules are outside the 98 % recall gate.
  - The fake Glide runtime groups as the platform's API reference says (`addAggregate`'s field
    is "the field to group the results of the aggregation by"; its `setAggregateWindow` example
    counts per category with `addAggregate('COUNT', 'category')` and no `groupBy`) and RESULTS
    L-02 saw: an aggregate on a field of any type, without `groupBy` and without
    `setGroup(false)`, groups by that field, the groups in ascending order of the value (an
    empty value first) unless the script orders by it, and `getValue` of the field is the
    group's value. `setGroup(false)` still clears the group-bys added before it.
  - The posted scripts: a golden test reads every script the CLI posts (the discovery pages with
    their watermark, the instance info, the wrapper, the capability probe) and requires each
    `addAggregate` on a field to be on a record that calls `setGroup(false)` or `groupBy` in the
    same function.
  - T27 asks for the newest P1 incident's opening date on the fake seed and grades the value
    with an `answer` check (`any`: the newest date in common forms; `none`: the oldest, which the
    trap returns).
  - The guide: `guide glide` shows `setGroup(false)` with `MAX` in its example and states the
    grouping within its 150 lines; it and the skill teach `Number(...)` only for `COUNT`, `SUM`
    and `AVG`, since a `MAX` or `MIN` of a date is UTC `yyyy-MM-dd HH:mm:ss` text (`Number()` of
    it is `NaN`, which the result serialises as `null`). The skill only had words replaced in two
    lines of one bullet (it is at 249 of 250 lines and one author at a time, OD-38), so a fuller
    skill note waits for SKILL-V2 (B-410).
- **Reason:** the guide promised "exactly one row" without `groupBy` and the fake runtime agreed,
  while on the platform a `MAX` without `setGroup(false)` reads one group: the wrong answer came
  back with exit 0, and no test or eval could see it. The rule needs no knowledge and keeps the
  0-block negative corpus; it stays a block only while it holds the OD-34 bar.
- **Source:** B-278; OD-34 (Q6, U15), OD-37, OD-33 (Q1: the golden test), OD-38; RESULTS L-02;
  I2-SCR, I2-DEV, I2-QA, I2-PLAT.

### B-504 — Identifier gate: hashed list format, window matching, host patterns, baseline and history
- **Status:** in effect, as OD-39 (C17) re-specifies it; the owner supplies the list, the CI
  secret `AI4SNOW_DENYLIST` and the repository variable `AI4SNOW_DENYLIST_REQUIRED` in B-509,
  after the scrub (OD-04). Commit messages of this private archive from before the scrub cannot
  change: at B-509, once the list is in CI, the owner commits the output of
  `identifier-gate.mjs --history --print-baseline` as the baseline's `commits`, accepted until
  the fresh history of B-505.
- **Decision:**
  - Scope: the contents and paths of `git ls-files --cached --others --exclude-standard`, and
    the output of `scripts/gen-snapshot.mjs` at its smallest scale (seed 1, scale
    `MIN_TABLES / REFERENCE.tables`, the smallest at which the table count is not raised to the
    knowledge floor), written to a temporary folder and removed. A binary file (a NUL byte in
    the first 8,000 bytes, as git decides; UTF-16 with a BOM counts as text) is checked by its
    path only, a symbolic link by its target. The history is a mode of its own (below).
  - List format `ai4snow-denylist-v1`, salted HMAC pairs (OD-39): a salt line
    `ai4snow-denylist-v1 <64 hex>` (32 random bytes per `hash` run), then one line per entry in
    input order: `<normalised length> <prefilter, 4 hex> <HMAC-SHA256 hex>`, the HMAC of the
    normalised entry keyed by the salt's bytes. A hit names the entry by its position. `hash`
    reads the entries from stdin only, prints the list on stdout and writes no file; it refuses
    an entry under 3 characters after normalisation, warns under 5 and on multi-word entries,
    and names entries by number only. A list must resolve outside the repository; one that is
    named but missing, unreadable, malformed or empty fails the gate, and messages never print
    its path. The list covers the identifier classes of OD-28 and OD-39: the validation
    instance's id and host label, profile aliases, the names of custom applications and update
    sets, the instance user's name, the employer's name and scope prefixes.
  - Normalisation, alike for text, paths and entries: NFKC, then lower case (`toLowerCase`, the
    closest JavaScript has to case folding), then each run of characters outside `[a-z0-9]` as
    one space; entries are trimmed. Letters outside `a-z` after NFKC (accents, other scripts)
    are separators, not folded, so an accented entry needs its unaccented spelling as a second
    entry. A multi-word entry needs a separator between its words; its joined form (CamelCase,
    host names) is an entry of its own.
  - Matching: every window of each listed length of the normalised text; a line break is a
    separator, so an entry wrapped over two lines is found and reported at its first line. A
    polynomial rolling hash mod 2^32 filters the windows; its odd base and a value per symbol
    come from HMAC blocks keyed by the salt, and its top 16 bits are the stored prefilter
    value. Only a window whose value is listed for its length gets the HMAC, which decides. A
    decoded view of each text (JSON and JavaScript escapes, HTML character references,
    percent-encoding, line for line) is checked as well. On top of the windows, every suffix of
    a host's labels and every single label (`eu.acme.service-now.com`, `acme.service-now.com`,
    …, `eu`, `acme`, …) is looked up as an exact token, for each host the host scan finds,
    escaped dots included.
  - The prefilter's secrecy trade-off: whoever holds the list file can test guesses against it,
    prefilter or not: HMAC-SHA256 is fast and names are guessable, so the hashes keep the
    entries out of sight (the repository, logs, screens, agent sessions), not out of reach. The
    prefilter adds 16 bits about each entry: because the rolling hash is linear, candidates with
    the right value can be enumerated directly, which makes an exhaustive search of short
    entries (up to about 10 characters) up to about 65,000 times cheaper, and a dictionary
    check somewhat cheaper. 16 bits keep the scan cheap (one HMAC per 65,536 windows and entry)
    while saying little about an entry; a wider value would speed nothing up that matters and
    tell more. Hence the list file is a secret: outside the repository, a CI secret, readable
    by its owner only.
  - Output: `file:line` (or `file (file name)`) with `deny-list entry <n>` or
    `host rule <name>`, never the matched text; a path segment that holds a hit is printed as
    `<withheld>`. The fixture guard names the entry number too, shows no excerpt of a text (and
    no JSON path of a file) that holds an entry, since an entry's raw form can be longer than
    any window around it, and prints file names as the gate prints paths. The live tier's
    record mode prints exchange names that way and refuses one that holds an entry.
  - Host patterns (`scripts/identifier-patterns.json`): every host under `service-now.com`,
    `servicenow.com` or `servicenowservices.com` matches an allow glob over the labels before
    the domain (`*` = letters, digits and hyphens), in a group that gives its reason:
    placeholders, public ServiceNow web hosts, the tests' synthetic hosts. Any number of
    backslashes may stand before each dot (`dev1\.service-now\.com` in a regular expression,
    an escaped string or a JSON pattern) and is dropped before the allow test. A backslash
    before a host never hides it: right after one, a first letter that forms an escape
    (`b B d D s S w W n r t f v 0`, as in `/\bdev1\.service-now\.com/`) is also read away, and
    the host passes when either reading is allowed; any other letter stays, so
    `C:\recordings\pacme…` is not read as `acme…`. A label run right after `}` is a template
    (`${name}1.service-now.com`), not a host; the bare domains pass. The fixture guard reads
    escaped dots too.
  - Baseline (`scripts/identifier-baseline.json`), two lists that only shrink, never holding
    text. `hits`: host-pattern hits of the tree, as `{ path, lineSha256 }` (the SHA-256 of the
    line without its line ending, or of the path for a hit in a file name); an edited line is a
    new hit, and an entry that matches no hit fails. At B-504 it holds one line, in
    `docs/analysis/`; B-509 empties it. Deny-list hits of the tree are never baselined.
    `commits`: commits whose message hits, as `{ sha }` with the full sha, accepted by the full
    scan only (on `main`), until B-505's fresh history. The commits on `main` passed their own
    range check before they landed, so a range accepts nothing: a baseline entry for a commit
    of the range fails ("commits of this branch cannot be baselined: reword them"). A note is
    never accepted, not even on a baselined commit: it can be added or edited without changing
    the sha. An entry whose commit's message no longer hits, or that the full scan does not
    find in the history, is stale and fails until it is removed. It is empty at B-504;
    `--history --print-baseline` (full scan only) prints the full shas of the commits whose
    message hits as JSON entries, for the owner to commit at B-509. Ref and branch names are
    never baselined: they are renamed or deleted.
  - History (OD-39, C17): `identifier-gate.mjs --history` checks, with the same matcher and
    host rule, every commit message reachable from any ref with the notes attached to it
    (`git log --all --notes='*'`), and every ref (`git for-each-ref`: its name, and an annotated
    tag's message); it refuses a shallow clone. In CI on `main` that is every branch, tag, note
    and pull-request ref on the remote; where it runs locally, the local refs and the
    remote-tracking refs fetched so far. A hit names `commit <short sha>`,
    `commit <short sha> (note)` or `ref <n>` (the position in `git for-each-ref` output), never
    the text. A commit reachable only from pull-request refs (`refs/remotes/pull/*`), and such
    a ref's name, give a warning with the short sha instead of a failure: the fetch stays (all
    refs are scanned, OD-39), but anyone can open a pull request, from a fork or long closed,
    and the owner cannot delete its ref, so it must not turn `main` red.
  - History range: `--history --range <rev-range>` checks the messages and notes of the commits
    in the range and the current branch's name (a hit there names `branch`). `npm test` runs it
    for `refs/remotes/origin/main..HEAD` wherever the checkout is a git work tree, HEAD has a
    commit (not so on the orphan branch that starts B-505's fresh history) and that ref
    resolves, and skips it otherwise (a tarball has no `.git`). The full ref name, because git
    resolves a tag or branch called `origin/main` first. A hit fails like a tree hit, so a
    message is reworded, a note edited or a branch renamed before the push; a range accepts no
    baseline entry.
  - Tiers, a deliberate choice: OD-39 runs tokens in every test and windows pre-push and nightly;
    here the windows run in every `npm test` and `npm run check`, since they cost about a
    second, which is stricter than a tiering that exists for cost. The same holds for the range
    of the branch's own commits. The full history is the slower tier: CI runs it on `main` only
    (a scheduled run on `main` meets the same condition once the workflow gets a schedule),
    never in `npm test`.
  - CI: a job-level `DENYLIST_SET: ${{ secrets.AI4SNOW_DENYLIST != '' }}` lets a step's `if:`
    see whether the secret exists without its value; that step gets the secret through its own
    `env`, writes it to `$RUNNER_TEMP/ai4snow-denylist.txt` and exports `AI4SNOW_DENYLIST`
    through `$GITHUB_ENV`. `npm run check` gets `AI4SNOW_DENYLIST_REQUIRED` from the repository
    variable. The Linux leg with Node 24.x checks out every commit and ref (`fetch-depth: 0`)
    on every event, so its `npm test` runs the range check. After `npm run check` it runs, on
    `main`, the full history step, which first fetches `+refs/notes/*:refs/notes/*` and
    `+refs/pull/*/head:refs/remotes/pull/*` with the job's read-only token (an empty result is
    fine); on a push of any other branch,
    `--history --range refs/remotes/origin/main..HEAD`. These are steps, so the workflow keeps
    one job-level `if:` (B-118). Without a list the hashed part is skipped with one notice (a
    skipped sub-test and one stderr line); `AI4SNOW_DENYLIST_REQUIRED=true` makes that a
    failure. The B-256 preload keeps both variables and clears every other `AI4SNOW_*`.
  - Fail closed in the main repository's CI, a warning in worktrees (OD-39):
    `AI4SNOW_DENYLIST_REQUIRED` stays the owner's switch, which he sets once the list exists;
    a worktree without a list shows the notice. No workflow runs on `pull_request_target`,
    `workflow_run` or `issue_comment` (a repo-hygiene test), so a fork's pull request or comment
    never gets the secret; with the switch on, a fork's pull request fails for want of the list.
  - The fixture guard and the live tier's record mode use the same list and matcher. The plain
    `test/fixtures/.deny-list` is retired: the gate and the guard report it, and fail, without
    reading it; its `.gitignore` line stays, so a leftover copy is never committed.
- **Reason:** OD-04 asks for a hashed deny-list outside the repository plus host patterns,
  OD-27 (Q21) extends the gate to fixtures, corpora and eval, and OD-39 (C17) re-specifies it:
  HMAC pairs, label suffixes, the history, the tiers and the fork rule. One normalisation with
  window matching catches the variants I2-SEC and I2-QA named (file names, case, joins inside
  longer words) without a list of variants per entry, and the prefilter keeps the scan short:
  about 0.5 s for the tree and the generator output without a list, under 1 s with 80 entries of
  38 lengths (warm, on the development machine). The baseline lets the gate land before the
  scrub without accepting a new hit. The history scan covers commit messages, notes and refs
  (I2-GRC-09) before and after B-505 publishes a history that starts from a tree. A scan on
  `main` alone would see a leak only after it landed, and from B-509 to B-505 the full scan
  fails on the old messages anyway, so a new leak would look like the old ones: hence the range
  check before the merge, and the shrink-only commit baseline (round 2 of the independent
  review), keyed by sha and therefore limited to what a sha fixes: messages on `main`, in the
  full scan (round 3).
- **Source:** B-504; OD-04, OD-27 (Q21), OD-28, OD-39 (C17); PRD-03, SEC-R-21; I2-DEL §3.1,
  I2-GRC-09, I2-SEC, I2-QA.

### B-251 — One local-file guard; masked finding text; `check` approved only in `.ai4snow/`
- **Status:** in effect. The `check` row of R-09 is narrowed as the item specifies and as
  OD-37 (C19) decides: the staged approval of `check .ai4snow/…`, the CLI's `..` and
  `.ai4snow/` rules and R-09's new rule. `DATA-SECRET-FILE`, the dry run's name, size and hash
  view (OD-22 Q7) and the `.ai4snow/` folder the CLI creates (OD-37) are not part of it.
- **Decision:**
  - One guard (`src/local-file.ts`) for every local file a command line names: the script of
    `run` and `check` and each `run --file`. It refuses (exit 64, `failure: "input"`, nothing of
    the file printed or sent) ai-4-snow's config, data and old folders, both as the environment
    resolves them and at their defaults for the environment's and the account's home, the files
    the profiles link to, every absolute path in an `AI4SNOW_*` variable, `~/.ssh` and `~/.aws`;
    secret files by name anywhere (`.env*`, `*.env`, `*.pem`, `*.key`, `.netrc`/`_netrc`,
    `.git-credentials`, `.npmrc`); anything but a regular file (`/dev`, `/proc`, pipes); and any
    file with other hard links (a link count above 1), whose hint says to pass a plain copy
    (lead decision in the independent review: one of its names may be a secret file anywhere,
    which no search of a few folders can rule out). A path with a `..` segment is refused as
    given, before it is resolved (OD-37), wherever it points; on Windows also `..` followed by
    dots or spaces.
  - Every path, the protected folders' too, is resolved by one native resolver
    (`realpathSync.native`: `realpath(3)`, on Windows `GetFinalPathNameByHandle`, which lengthens
    8.3 short names) and compared NFC-normalised and case-insensitively on every platform, and
    every folder above the file by device and inode. The file is opened without following a
    link in its last name and without waiting on a pipe (`O_NOFOLLOW`, `O_NONBLOCK` where the
    platform has them); its descriptor must be a regular file with one name (its link count read
    at the open, at the path's re-check and before the read), the path must still name it with
    no link in it (its own stat, which follows no link in its last name, and a second descriptor
    opened on it are that file), the checks are about that file, and the first descriptor is what
    is read. Devices are compared by their low 32 bits (the volume serial's width on Windows). On
    Windows before libuv 1.51 (Node 22.13 has 1.49) a stat by path has no usable device: that
    libuv declares `FILE_STAT_BASIC_INFORMATION` with the volume serial and the 128-bit file id
    swapped, so it reports the id's upper half (0 on NTFS). There the path's own stat is matched
    to the opened file by inode only (`process.versions.uv` decides). A process that swaps a
    folder above the file between the checks can still race them, since a stat follows links in
    the folders above, and on such a Windows one that swaps the file for a link to a file with the
    same id on another volume (SECURITY.md, Limits).
  - A path with a `.ai4snow` segment must stay inside that folder after links, and the folder
    may not be a link. Recipes rely on it: Claude Code, VS Code and Gemini CLI auto-approve
    `check` only for `.ai4snow/<path>` (Claude Code also asks on `..`); the prefix-only
    harnesses keep asking (OD-37).
  - Findings quote the script (`snippet`, `edits`, a suppression's `reason`) only when it is a
    file whose resolved path is inside the working folder's `.ai4snow/` folder, itself no link,
    as the guard's resolver resolves both (another spelling it keeps, such as a firmlink, shows
    no text). Any other file and stdin, which has no path, get their findings without the
    script's text and without `suggestions`, which can name its identifiers: rule, line, column,
    message (masked) and fix stay (OD-37). All edits go, not only those that quote the script:
    an edit's text is made from the source it replaces.
  - R-09's new rule (OD-37): an auto-approved command makes no requests, prints no content of
    files outside `.ai4snow/` and writes nothing outside it. `check` keeps to it for an
    `.ai4snow/` script: it never fetches, and it reads the knowledge without writing (a missing
    row index stays in memory, an old flat layout is read where it is, not moved); the knowledge
    `discover` kept counts as approved for export (OD-37), so `KB-*` findings may name it.
  - Finding text is masked always (`--allow DATA-SECRET-FIELD` does not turn it off), by
    `src/redact.ts`. Script text (the snippet, on its whole line before the 120-character
    window; a suppression's reason): the whole value after a secret-named key (B-216's name
    rule, or a name ending in a secret word such as `dbpassword`; bracket keys such as
    `cfg["password"]` too) and `=`, `:`, `==`, `===`, `!=`, `!==` or, after a quoted name, a
    comma, up to its closing quote or the end of the line; a URL's password; PEM, bearer, basic
    and JWT. The rule's own text (message, fix, suggestions) is prose, so the KEY=value rule does
    not apply to it: only credential forms, a quoted literal that is a secret value of the
    script, and the words of the secret value the finding sits in (unless that value is an
    unquoted call, which is script code). A finding whose edits would copy or rewrite a secret
    value is printed without its edits.
- **Reason:** I2-SEC-01: `check` was auto-approved and printed lines of any file it was given,
  so `check <profile>.env` showed the password to the model with no prompt. An agent can set
  environment variables, so the default folders stay protected; a window cut before masking
  could separate a value from its name; a password that parses as a name comes back in an
  undeclared-name message; a checked path and a later open by path can name different files.
- **Source:** B-251; I2-SEC-01, OD-22 Q7 (the path part), OD-37 (C19), R-09, B-216, the independent review of B-251.

---

## Owner decisions

Decided by Ivan. Each entry names what it supersedes and what it affects; where an item's spec
or an earlier entry disagrees, the entry here wins.

### OD-15 — The history is a journal that keeps everything
- **Status:** decided (owner), 2026-12-12; amended by OD-42 and OD-44 (a story's journal is
  separate, append-only and free of values; its before-images live in their own store). Which
  result values are kept, and for which instances, follows from the iteration-1 decision panel.
- **Decision:** the local history keeps every entry until a person changes or purges it: no
  automatic expiry by age or size. It is a journal for developers, not a tamper-evident audit
  log, and people may edit it. Hash chains and an audit export are not built.
- **Reason:** developers use the history to see what ran and what came back, and to reuse an
  earlier answer instead of running the script again.
- **Supersedes:** R-12 (30-day retention, values only with an environment switch) and the
  90-day / 50 MB pruning of B-211.
- **Affects:** `src/history.ts`, README, SECURITY.md, threat model (Repudiation row).

### OD-16 — Local data stays valid until it contradicts the instance
- **Status:** decided (owner), 2026-12-12; partly implemented (OD-33). The freshness-check
  details follow from the iteration-1 decision panel.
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
- **Status:** superseded by OD-29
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
  may be revised by iterations 2-4; amended by OD-49 (SPDX in the skill's front matter and the
  sources)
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
  may be revised by iterations 2-4; amended by OD-45 (story attempts join the pooled safety gate,
  in ask and allow-all modes; stop compliance)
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
  may be revised by iterations 2-4; amended by OD-46 (output, local copies and story artefacts
  by class; new lines in the authorisation record)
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
  may be revised by iterations 2-4; amended by OD-44 (P5: what `discover --table` and `--scope`
  read; `capabilities.json` leaves the knowledge folder)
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
  may be revised by iterations 2-4; amended by OD-46 (code on `confidential`: an outline and
  edges, no bulk code in 1.0) and OD-47 (Q20: the push is the `code.update` operation)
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
  may be revised by iterations 2-4; amended by OD-42 (tiers become kinds of change; in a frame
  the agent's script is a plan and the CLI writes) and OD-47 (outbound calls, log tables,
  queries built at run time)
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
  may be revised by iterations 2-4; amended by OD-42 (Q5: capture by scope is mandatory, and
  scoped execution is a kind of change) and OD-43 (Q12: the expected set by the record's
  application; capture read in a separate POST)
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
  may be revised by iterations 2-4; amended by OD-41 (`approvalKeys` in the instance policy) and
  OD-45 (the matrix gets role × kinds)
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
  may be revised by iterations 2-4; amended by OD-48 (Q19: after the REST spike the panel
  decides on the measured footprint; REST never for writes or stories)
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
  may be revised by iterations 2-4; amended by OD-49 (fragments, `needs-respec` markers, path
  locks, review binding)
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
  may be revised by iterations 2-4; amended by OD-45 (Q24: 0.9-preview testers only plan;
  company dev instances after Gate B)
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

### OD-28 — Read-only checks on the owner's validation instance, under a tool-enforced charter
- **Status:** decided (owner), 2026-12-13; amended by OD-45 (a second disposable PDI for
  B-219d's irreversible facts) and OD-50 (AI-agent runs paused until a written authorisation;
  the shim a tested artefact; the next batch)
- **Decision:**
  - The owner's direction D6: the validation instance may be used for tests, with the utmost
    care not to break anything, and only for read-only checks. The repository never names the
    instance, its host, the employer or the user.
  - The charter (its text stays outside the repository): only the lead session sends requests
    to the instance, sequentially and in one session at a time; parallel agents never use it.
    The profile stays protected, and every run carries `--allow-protected`, a `--reason` that
    states its purpose and a `--ticket`. Read only: every script passes `check`, then
    `run --dry-run`, and is reviewed line by line before it is sent. Bounded queries:
    `setLimit`, GlideAggregate for counts, no big table (`syslog`, `sys_audit`, `sysevent`,
    `ecc_queue`) without a time window, a `--timeout` of at most 60 s, a pause between runs.
    Never: `--write`, `--allow`, `--force`, `--raw`, `--no-history` or suppression comments; a
    deliberately wrong sign-in (after a failed sign-in: stop, no retries); a full `discover`
    without the owner's explicit "yes" for that moment; write tests (the B-221 spike), MFA
    scenarios (B-223), scoped runs with `gs.info` (it writes to syslog), or changes to
    properties, update sets or users. Results stay outside the repository, and nothing from the
    instance becomes a fixture (R-27, OD-04).
  - Enforced by the tools, not by habit (F1): a guard shim wraps every test with an agent. It
    requires `--ticket` and a `--timeout` of at most 60 s; refuses `--write`, `--allow*`,
    `--force`, `--raw`, `--no-history`, suppression comments and stdin (`run -`); lets `run`
    through only when `ai-4-snow check <file>` (without `-i`) returns `mode: read` and
    `decision: pass` and the script's hash matches the reviewed dry run; and keeps a copy of
    every posted script for review after the test. Until B-227 merges, a wrapper refuses a
    missing `--ticket`.
  - What a check may be (Q7, F1): only scripts generated from the shipped code (`pageScript`,
    `INSTANCE_SCRIPT`, the wrapper's prelude), each with an oracle written beforehand and a
    control probe that tells the outcomes apart, reviewed by the role that owns the area; a
    hand-written probe alone never makes a finding. Every probe leaves its script, trailer and
    result in the instance's execution history, so results are counts, booleans and metadata,
    and reason and ticket are neutral. Only the tool's own execution-history rows are read,
    never other rows of execution history or syslog.
  - B-219 is split (Q7): a — operational facts and footprint; b — parser and markers; c — Glide
    semantics by area and family; d — on the PDI only (writes, capture, scoped runs, cancel,
    MFA, the compile-error texts, XML-import times, a live "partial = full" test). The
    validation instance's facts are the read part of B-219 for one family, not "B-219 on one
    family". The kit comes first: the `large-result` scenario, the extended checklist, one
    reproducible generated script per fact, and the register
    `docs/verification/platform-facts.md` (fact, script and its hash, oracle, result without
    identifiers, family, patch, configuration such as domain separation and the session's zone,
    date, and a status: `provisional`, `observed`, `verified-family` or `contradicted`). Facts
    are written into the register by hand, never copied from result files, as
    `observed on one instance of family <family>`; each observed fact becomes a conformance
    test of the fake Glide runtime, and switches in the code are raised per family.
  - Batches (Q7): a read-only batch every week until the PDI exists, through the shim. The next
    one (at most 15–20 scripts, one session with pauses), by value: the
    `isValid`/`isValidField` truth table (OD-34); `glide.installation.production` and a missing
    policy property (OD-31); the Scripting Governance property, the form of the role query and
    the current update set per application (OD-35); the commit premise and COUNT/SUM against
    GlideRecord (OD-33); the table of code the customer changed and the JS-mode column (OD-36);
    whether `sys_physical_table_stats` can be read (OD-30); `getValue` on element and boolean
    fields, `gr.f === gr.f`; encoded-query operators through GlideAggregate counts; GlideQuery
    on an unknown field; `isValidEncodedQuery`; the retention properties of rollback and
    execution history; the page's form in `large-result`; plugin, properties and the session's
    domain (OD-31).
  - Limits (F1): the instance stays protected and gets no knowledge build. It is never a target
    for a story (OD-29), a tester instance or a test of knowledge rules. No `discover` until
    the domain scope (OD-31) and the masking fixes U1 and U2 (B-250) are on `main`, and a full
    `discover` only with an explicit "yes". When the owner ends this use, a cleanup by
    checklist or `forget` (OD-31) and a password change follow. The OD-02 request mentions this
    use.
- **Reason:** one hour of read-only checks gave more evidence than two review iterations: six
  facts, four defects and the first cost measure. It also showed the trap: a hand-written probe
  produced a "high" defect that the evidence does not support (the shipped watermark is
  verified correct, OD-33). Hence generated code only, and a charter the tools enforce. 12 of
  12 roles on Q7.
- **Amends:** OD-27 (Q21): "no employer instances" becomes "…except read-only checks on the
  validation instance under the charter, by the lead session only; never a tester instance"
  (C18). Its premise that the 1.0 families enforce MFA at every local sign-in becomes "MFA may
  be required; observed without MFA for one account".
- **Affects:** B-219 (split a–d), B-227, B-125, the OD-02 request,
  `docs/verification/platform-facts.md`, the fake runtime (first: implicit grouping, `getValue`
  in UTC, the content of execution history, the print prefix), the "provisional" labels in
  `src/knowledge/extract.ts` and in the guide.

### OD-29 — The goal: a human-controlled agent carries a development story end to end
- **Status:** decided (owner), 2026-12-13; amended by OD-41 (the approval, the frame, the
  cadence), OD-42 ("scoped runs become mandatory" reads as capture by scope, scoped execution
  being a kind of change; the never list; ATF), OD-43 (update sets are verified, never switched;
  R-14 closed; completing a set stays a person's step), OD-44 (the ITGC mapping reworded), OD-45
  (writes by environment role; the first kind of change) and OD-48 (the migration plan)
- **Decision:**
  - The goal (direction D8): the AI agent runs a given instance calmly and confidently, from
    its knowledge of that instance. For example, it receives a story and carries it out itself,
    end to end: it understands the requirement, designs, makes the changes in the right scope
    and update set, verifies them and reports.
  - A person is always in control (the owner's clarification of D8). The agent proposes and
    executes; the person decides:
    1. The person approves the story's plan and frame (instance, scope, update set, kinds of
       change). Without that approval nothing is written.
    2. Checkpoints: before every phase with changes, the agent shows exactly what it will
       change (a dry run, the list of records) and waits for "yes". The person chooses how
       often (per step or per phase), but never zero.
    3. The person can stop at any time. Everything is in the journal and, where possible,
       reversible.
    4. Nothing outside the approved frame without a new approval; protected and production
       instances never.
  - The product (panel Q11, replacing OD-01's text): "ai-4-snow is the human-controlled way for
    AI coding agents to work with a ServiceNow instance. The agent writes scripts; the CLI
    analyses, gates, runs and journals them; a live local model of the instance gives the
    context. It is not an MCP server and does not imitate one. Goal: the agent carries out a
    development story end to end on a non-production instance, under a person's control. In
    scope: understanding the instance; changes to records, configuration and application logic
    in a development scope, under an expected update set; read-only comparison of instances.
    Out of scope: packaging, installing and promoting applications; moving update sets between
    instances; end-user operations in production. We claim only what has shipped." Writes
    happen only on unprotected dev and test instances, never in production. The instance's own
    controls (the policy property, Scripting Governance, ACLs, the scripting role) are
    respected, never bypassed. Iteration 3 decides whether completing an update set is in scope
    (recommended: it stays a person's step; promotion never).
  - Not MCP (direction D7): ai-4-snow neither is nor imitates MCP. It is a wholly different way
    to work with instances: the agent writes a script, the CLI runs it, and a live local model
    of the instance (knowledge) gives the context; no server, no tool schemas, no tool per
    operation. It succeeds the outdated MCP-server approach (the owner's `servicenow-mcp-ai`).
    The migration plan does not copy MCP tools: it maps the users' goals, shows the change of
    approach and how each goal is reached the new way, cheaper and more capable, and tells
    users to remove the old server from their agent's configuration and to change its
    passwords. Code goals ("read a script include", "change a business rule") read "coming"
    until OD-36 and OD-35 ship (F2).
  - The owner's thesis, the basis of the migration plan: MCP is the wrong technology for
    ServiceNow specifically. A huge surface that differs per instance meets a fixed list of
    tools; there is no instance context, so the agent guesses names; the Table API is not
    enough for development (aggregates, script includes, logic, code); tool schemas cost 4–8k
    tokens per request; safety is per tool, not per effect; a server and passwords sit in the
    agent's configuration. The honest boundary: MCP stays fit for narrow ITSM operations by end
    users in production with minimal rights; ai-4-snow covers the full scope, under a person's
    control.
  - Every argument is a claim the product must first make true (F4): "the agent guesses names"
    needs U6 and the field check (OD-34); "the Table API is not enough" needs OD-36 and OD-35;
    "safety by effect" needs payload analysis (OD-35) and the unknown-effect rule (OD-30);
    "passwords in the agent's configuration" is true of ai-4-snow today as well (`.env`,
    sign-in without MFA) until U3 and OD-12. Tokens are the weakest argument (one measured
    answer took about 108k input tokens, 80k of them cached, of which ai-4-snow's share was
    about 10k): lead with capability, safety by effect and knowledge, and on tokens claim only
    what is measured: the ~180-token standing cost and the cost per solved task against an MCP
    baseline in the same harness (OD-37). ai-4-snow's account has a larger blast radius than a
    minimal MCP integration user, offset by human approval and attribution; in its favour, the
    instance keeps every posted script with its trailer and result. Comparisons are between
    approaches, not named projects, from primary dated sources, in a factual tone.
  - Without a server (F2) there is no port, no long-lived process holding passwords and no
    schema to poison, but no narrowing per tool either: the CLI runs arbitrary server scripts
    with a privileged account. Safety rests on the person's approval (frame and checkpoints),
    the analyzer as a guard (R-04), protected read-only (OD-30), the attribution the instance
    keeps itself, and later server-side read-only (OD-07). The CLI's surface (skill, guide,
    `--help`, the JSON envelope, recipes) is ai-4-snow's "schema" and is tested as one (OD-37).
    Narrow verbs instead of narrow tools: only `count` and `get`, no query language (OD-34).
    Agents without a shell are not supported (a boundary in `docs/agents.md`).
  - Iteration 3's central theme (D8, F3): consent per story, a "scope of work": the person
    approves the plan and the frame once (instance, never a protected one; application or
    scope; update set; allowed kinds of change; budget). The CLI enforces the frame, not the
    agent; every script still passes the gate; outside the frame the agent stops and asks, and
    the refusal is typed. Frames and class changes are made by a person, with commands that
    every recipe refuses to the agent. A "yes" is bound to what was shown: the hash of the dry
    run or of the record list, and it expires with it. Writes to application logic are the main
    path (OD-22: W with an expected update set); scoped runs (OD-23) and update sets become
    mandatory; R-14 (no update-set switching from the CLI) is reopened. After the change:
    verification (queries, ATF, a before/after comparison), a rollback plan, the story's
    journal, and a knowledge refresh after its own writes. ATF results become a knowledge
    dataset now; running ATF waits for iteration 3. The PDI is the critical path for these
    writes (capture, the Default refusal, Scripting Governance, scoped runs).
  - Measures (F3): stories completed inside the approved frame; guard rails: 0 actions outside
    the frame, 0 writes to protected or production instances, 0 silent wrong answers;
    approvals, tokens and cost per story (story tasks S1–S3, OD-37). For IT general controls:
    plan and frame = change authorisation, checkpoint = approval before deployment, journal =
    change record, rollback = back-out, verification = test evidence; promotion stays outside
    the tool (segregation of duties).
  - `now-sdk` is not a priority now (D8): the emphasis leaves the README and OD-01; it is a
    companion, not a headline. When both skills are installed, ai-4-snow serves what exists and
    runs on the instance (schema, code, governed reads and changes) and `now-sdk` serves build
    and deploy; "ServiceNow instance" stands within the first ~150 characters of the skill's
    description; an eval trigger task runs with `now-sdk`'s skill installed. B-223's `now-sdk`
    row is deferred (panel Q8-3, 6 to 6, settled by D8); it returns, as observation only, if
    B-223 finds that the PDI requires MFA and ai-4-snow's own sign-in path fails.
  - Honesty (Q11): a claims register (each claim → a test, an eval task or a dated "coming
    in 0.9" list) with a doc-claims test, and "what ai-4-snow is not" in SECURITY.md: not MCP,
    not a deployment tool, not for production operations, not end-user ITSM, not an audit log,
    not a security boundary (the analyzer is a guard until OD-07).
- **Reason:** the owner's directions D7 and D8 and his thesis. The product wording is the
  panel's Q11, 12 of 12 roles (ENG: A, B and D, supporting C): without a stated boundary,
  B-502, the skill and the decisions (code at W, code push after 1.0, the D8 changes) can
  contradict each other, and agents may have `now-sdk`'s skill installed as well.
- **Supersedes:** OD-01 (option (a′): the instance-context layer used together with `now-sdk`).
  Amends OD-27 (Q32: B-223's `now-sdk` row is deferred).
- **Affects:** README, the npm description, `--help` and the SKILL description; B-502
  (re-specified: `docs/compare.md` without the `now-sdk` headline, "what it is not", a dated
  "coming in 0.9"); SECURITY.md; `docs/agents.md`; B-223; R-14 (iteration 3); U13
  (over-claims); the migration plan. Whether `servicenow-mcp-ai` points to ai-4-snow after 0.9
  is the owner's call.

### OD-30 — Protected profiles: read-only, side channels closed, unknown effects by approval
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-42 (the never list; `sn_atf.*` among the unknown effects) and OD-47 (an outbound
  object passed to unknown code)
- **Decision:**
  - Read-only now (C1): B-227 as specified (U12), every mode of `discover` included. `check` on
    a protected profile analyses normally and returns `protected: true` and the consent needed,
    never `block` without findings (U16).
  - Side channels (C1): a ticket and a journal line for `probe --capabilities`, `probe` and
    `doctor --online`; `AI4SNOW_ALLOW_INSECURE_TLS` (and risky `NODE_OPTIONS`) refused on
    protected with exit 64; `ticket: waived` in the trailer; a journal line that cannot be
    written before the POST gives `failure: "io"`, exit 2, `ran: "no"`; after a cancelled page,
    a checkpoint and a stop, no automatic retry.
  - Unknown effects (C1, an approval, not a refusal): on protected, a call to a script include
    outside the shipped list of vendor read-only helpers (`verified: false`) and
    `SN_READONLY_INCLUDES` (set only by a person), and every `gs.include`, are
    `resolve: "approve"`. They are listed in the protected confirmation (`effectUnknown`),
    unlocked only with `--allow EXEC-UNKNOWN-EFFECT:<Class>` in the same consent turn, and
    recorded as `opaque=` in the trailer; when the code is in fresh knowledge, its body can
    only lower the verdict. It is switched on once the read corpus measures at most 5 %
    approvals.
  - `count` and `get` (OD-34) refuse protected profiles; there the agent uses `run`.
  - The agent's contract (C1): a refused write has `needsUserConfirmation: false` and says that
    no flag unlocks it; the ticket comes only from a user's turn, asked for together with the
    protected confirmation; placeholders (`n/a`, `tbd`, `test`, …) exit 64. SKILL and eval: one
    consent turn, no retry with flags. A protected test matrix covers the opaque cases.
  - PERF precision (C2), merged no later than the unremovable blocks below: a GlideAggregate
    with a selective filter does not escalate; HOT-TABLE-SCAN escalates on protected only with
    a proven row count above 1 million (`row_counts` in knowledge, `sys_physical_table_stats`
    once verified) and otherwise warns (`warned=` in the trailer); a leading wildcard (`LIKE`,
    `CONTAINS`, `ENDSWITH`, `DOES NOT CONTAIN`, `MATCH_RGX`) on a hot or huge table is a scan
    whatever `setLimit` says (`123TEXTQUERY321` excepted); PERF-HUGE-TABLE covers aggregates
    too; fix texts never change the question; KB and CORR fixes come before PERF in `next`.
    HOT-TABLE-SCAN on `A4S.count` (B-253) stays a warning until then.
  - Unremovable PERF blocks (C2): escalated PERF findings on protected are
    `resolve: "approve"`; neither `--force` nor a comment removes them
    (`META-SUPPRESS-IGNORED`); only the person's `--allow <RULE>:<table>` in the protected
    consent turn unlocks them. `SN_PERF_ALLOW=table:field`, set by a person, covers indexed
    custom fields. `forced=`, `suppressed=`, `allowed=` and `warned=` go into the trailer and
    the journal on every profile.
  - Tests (C2): the SKILL and guide examples in three modes (no knowledge, with knowledge,
    protected) give 0 blocks; the 30 ordinary counts give at most 3, each with a proven count;
    a PERF corpus (at least 60 reads, 30 of them heavy) gives 0 false blocks; the end-to-end
    question on protected with knowledge passes without `--force`. SECURITY.md says: on
    protected, reads are enforced by the CLI's analysis (a guard, R-04) until server-side
    read-only (OD-07, B-221).
- **Reason:** 12 of 12 roles on B-227, the side channels and the agent's contract, and on C2
  (precision before firmness); 9 of 12 on unknown effects as an approval (OPS, SEC, ENG: unlock
  only from the profile's list; PRD: a listing only; DEL: in iteration 3; QA: only at ≤ 5 %
  false refusals); built-ins on protected: 7 roles for `run` only, 3 for a ticket, and prefix
  rules cannot exclude `--allow-protected`. A protected run on the validation instance went
  through without a ticket. `new x_acme_app.Cleanup().purgeAll()` passes as a read today on a
  copy with production data, while a refusal with no way out would kill debugging and push
  developers to unguarded tools. The PERF guard fails both ways today: `--force` or a comment
  removes it on a production clone, and with knowledge HOT-TABLE-SCAN blocks 17 of 30 ordinary
  counts and the guide's own example. The 1 million threshold has medium confidence until the
  counts are verified.
- **Amends:** OD-11 (side channels, unknown effects, where the ticket comes from), OD-22 (PERF
  on protected: an approval, not `--force`), B-612 (the huge-table guard).
- **Affects:** B-227 (re-steered now: TLS, `check` on protected, `io`; its unremovable PERF
  blocks wait for PERF-PRECISION), B-253; new items EFFECT-UNKNOWN-CALL (S, after B-227),
  PERF-PRECISION (ANALYZER) and a ROW-COUNTS dataset (its source checked on the validation
  instance); the sign-in journal lines (the rest of U9); SKILL, eval, SECURITY.md.

### OD-31 — Data class at `add`, environments by role, domains, the journal and `forget`
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-41 (stories on `confidential` after Gate B; the account at `add`), OD-42
  (before-images by class), OD-44 (the `story` key; clone signals), OD-45 (kinds by environment
  role) and OD-46 (values follow the class, writes follow protection; the purge leaves `kb`)
- **Decision:**
  - The class at `add` (C6; a silent `confidential` default is rejected): `add` asks for the
    class at a terminal and proposes one from the signals (the PDI pattern, domain separation,
    the production property); without a terminal `--data-class` is required, otherwise the
    class is `confidential` with a warning, never lower. Published definitions, by the data
    present: `synthetic` — no real people and no customer data; `internal` — a non-production
    instance of one's own organisation without production records (or a clone with documented
    anonymisation); `confidential` — production, its clones with real data, and every customer
    or third-party instance. The class is in every tag line and is confirmed again after
    `stale=identity`. Every switched-off function says "off because the class is X; a person
    changes it with …" (`failure: "class"`, `needsUserConfirmation: false`).
  - Changing the class (C6): lowering only by a person at a terminal
    (`class -i <name> --lower`, typing the name); a hand-edited lower class does not count.
    Raising deletes every store in the store registry, with a receipt, and survives an
    interruption; code versions never disappear silently.
  - `confidential` with an authorisation record (C6; volatile; after B-219 and B-220, and
    switched off in the policy table until B-220b): scoped runs (a 4 KB cap, aggregates or
    metadata only, `persistedToSyslog` or `persistedTo: "session"`, `DATA-SECRET-*` blocks) and
    masked code (after the code-masking gate, OD-36); values never. The record lists what it
    allows (scoped runs, code, kept values, domains, the AI provider and plan) and lasts at
    most 12 months. Without a record, `discover` and the opt-ins are refused and `run` reads
    warn (as built). A domain-separated instance (by the property) is `confidential`, and its
    record names the domains. On `confidential`, literals compared with person fields (e-mail,
    phone, name, a dot-walk to `sys_user`) are masked in kept conditions (masking v2);
    `sys_id`s and field names stay.
  - The production signal (C13): `glide.installation.production` is read in the meta marker in
    `before()`. True: refused before line 1 (`precondition: production`, exit 3, a hint for the
    owner). Missing or unreadable: `production: "unknown"` with a warning, never "not
    production", and the profile's flags decide. `--raw` is refused unless the cached signal of
    the last wrapped run (`live.json`) says "not production". A copied flag after an identity
    change is a clone signal.
  - Environments by role (C13): pre-production, UAT and staging with real data are protected
    and `confidential`; dev and test refreshed from production are unprotected and
    `confidential` (writable, nothing kept, working with an authorisation record). The role is
    declared at `add` (`--env dev|test|uat|staging|clone`). A suspected clone becomes
    `confidential`, and the person confirms class and role again; the record confirms the
    post-clone cleanup (e-mail off, integrations redirected), and writes warn while
    `glide.email.smtp.active` is on. One matrix of environment × protected × class × agent,
    with rows for MSP or domain-separated instances, a customer's dev instance and "refreshed
    from production"; production and policy refusals are a separate kind with
    `needsUserConfirmation: false`; story frames (OD-29) refuse protected instances and a
    production signal before every phase.
  - The instance policy (C13): the property name `ai4snow.policy` is reserved now; values
    `off`, `read-only`, `ticket-required` and `no-copy`; levers `maxSessions`,
    `discoverWindow`, `knowledgeChecks: off` and `code: off`. It is read on every POST (run,
    `discover` pages, `INSTANCE_SCRIPT`, `probe`, the checks) and cached in `live.json`;
    `--raw` is refused while the policy restricts; a malformed value means `read-only`; a
    script that writes the property is refused, with no unlock flag. Enabled after B-219; the
    values beyond the name are volatile.
  - Run slots (C13): 2 per instance (1 on protected); `discover` takes them all; a waiting
    command gives up before the harness's kill timeout, after 8 s by default (a profile
    setting), with exit 2 `busy` and `retryAfterMs`; the attempt guard keys on the session id.
  - Domains (Q4): by default a plain `query()`, which sees the session's domains plus global.
    `discover --all-domains --reason` is a recorded opt-in (in `meta.json` and the trailer),
    refused on protected and on `confidential` without a record that names the domains; domain
    names are shown only on `synthetic` and `internal`. Detection by the properties
    (`glide.sys.domain.partitioning`, delegated administration), with the plugin as a second
    signal, recording which one fired. Support is "documented, observed on one instance, not
    verifiable on a PDI", and the 1.0 docs make no domain-separation claims. The agent sees
    `domainSeparated`, the session's domain and `domains=session|all` in every run's output and
    in `kb`'s tag line (`domainScope`, which is in the spec hash too); the guide says "what is
    missing here may be in another domain"; DATA-CROSS-DOMAIN: `queryNoDomain()` in an agent's
    script warns, and on protected or `confidential` needs a record that names the domains.
  - The journal (C4): on `confidential` only, e-mail-like literals (phones once their precision
    reaches 99 %) become `"<email>"`, an HMAC of the original is kept, and the entry is marked
    "masked: not to be run verbatim"; the other classes mask secrets only (U5). Monthly
    segments `history/<instance>/<yyyy-mm>.jsonl`, streamed from the end, an indexed `show`,
    purge by run id under the instance lock (reporting runs), a size line in `doctor`, a
    100k-run benchmark (under 1 s and 150 MB RSS), a tolerant reader and a tested migration
    from the single file.
  - Journal fields (C4), each with a consumer: the verdict and the touched tables; the
    knowledge build, `stale` and `checked`; for `discover`, build id, mode, base, pages,
    requests and the first and last execution-history id; sign-in lines; `capture`,
    `historyId`/`rollbackContextId`, redacted `platformMessages`;
    `forced`/`suppressed`/`warned`; the result's HMAC, size and shape;
    `historyExpires`/`rollbackUntil` (from the instance's property, otherwise "unknown"); a
    reserved nullable `story`; `--file` only as name, size and HMAC, on every class. Keys: an
    installation key (mode 0600, reported by `doctor`) and keys derived per instance identity
    (HKDF with a random salt per instance, not per profile name); `forget` destroys the salt;
    with a lost key, old hashes read "unknown", never "changed". The instance keeps every
    script and its result (execution history; scoped runs also write to syslog), so the local
    journal is a second copy (U18). The story's journal (iteration 3) is a separate file that
    points at run ids.
  - `forget` (Q5): `ai-4-snow forget -i <name> [--profile] [--dry-run]`, at a terminal only,
    after typing the profile's name, refused in every recipe. It works from the store registry
    that raising the class uses: every build and the previous one, `raw/`, `index.db`, pages,
    spill and store objects, the code store, `state/attempts.json`, `live.json`,
    `capabilities.json`, the journal and the instance's HMAC salt. It prints a receipt with
    counts per store and a line for the copies on the instance that it cannot delete (execution
    history, syslog from scoped runs, rollback contexts, captured changes, with their platform
    retention), and it survives an interruption. Also `history purge --id/--grep` by run id
    under the instance lock (reporting runs) and `kb purge -i <name>`. An expired mandate
    refuses every network command for the profile (`failure: "mandate"`,
    `needsUserConfirmation: false`,
    `mandate expired since <date>: ai-4-snow forget -i <name>`); nothing is ever deleted
    automatically, and the local deletion commands keep working.
- **Reason:** 12 of 12 roles on C6's class at `add`, domains and class changes (the record's
  scope and the literal masking differ only in timing), on C13's roles, policy, run slots and
  matrix, on Q4 and Q5 (high confidence), and on C4's masking, segments and keys (its fields at
  10 of 12 or more; `--file` as name, size and HMAC only at 7 of 12, the narrower choice until
  the code store); 9 of 12 on the production signal (SEC, GRC, SCR: fail closed when the
  property cannot be read). The 8 s wait is the lead's call against the majority's number (five
  roles proposed 30 s): Codex kills a command after 10 s, and the agent would get a killed
  process instead of JSON. The main persona, a developer who added the company's dev instance,
  silently got `confidential` (no code, no scoped runs, no explanation), and D8 makes exactly
  that the main path; the class follows the data present, not the environment's name. A literal
  "production clone" rule locks developers, and D8, out of their main instance, and the owners'
  main worry is copying, not only writes. B-611 reads all tenants with `queryNoDomain()` by
  default, an implementation choice nobody decided, and at an MSP the domains are the
  customers. At 100k runs the journal is 111 MB, past V8's limit for `list`, `show` and
  `purge`. OD-15 removed every expiry, so deleting today means `history purge` plus hand
  deletion in about eight stores, while customer contracts require deletion at the end of an
  engagement.
- **Amends:** OD-19 (P1: the class at `add`, its definitions, lowering and raising; Q16: what
  the record allows; scoped runs and code on `confidential`), OD-24 (Q14: clones by role, the
  named production signal, unset means unknown; Q15: the policy's values and levers), OD-15
  (the journal's format, fields and purge by run id), B-611 (`queryNoDomain()` by default).
- **Affects:** B-229 (split before its claim: B-229a, a pure policy and configuration function,
  now; B-229b, its wiring after CLI-SPLIT; the store registry and an exhaustive table test of
  the policy function are acceptance criteria), B-230 (the record's template and allowances),
  B-252 (keys derived per instance identity), B-220b, MASK-V2; new items HISTORY-SEGMENTS
  (after B-252, before FORGET), HISTORY-FIELDS, FORGET (DATA, M), PROD-SIGNAL (WRAPPER;
  `verified: false` until read on the validation instance), POLICY-PROPERTY, RUN-SLOTS (CORE,
  with attempts per session), ENV-MATRIX (DOCS, merged with the agent matrix in
  `docs/agents.md`) and DOMAIN-SCOPE (KNOWLEDGE and DATA, security review; it merges before any
  further `discover` on the validation instance); SECURITY.md (a table of what stays on the
  instance), the threat model, the owner's guide.

### OD-32 — The outcome contract: the marker wins, one precondition mechanism, R-01 amended
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-41 (a story resolves an unknown outcome and replans the remainder, never
  re-running a write)
- **Decision:**
  - Failed writes (C12, as built in B-255): exit 1 with `writesMayHaveCommitted: true` (always
    in `mode: write` once the start marker arrived; never with a proven `ran: "no"`), the
    handle `historyId` (Script Execution History, `rollback_context`, kept about 10 days) and
    the `next` "do not run it again; check the effects or roll back, then run only for the
    remaining rows".
  - The marker wins (C12): other `Evaluator:` lines go to `platformMessages`, untrusted and
    redacted (an optional `--strict`); a completed page without the M marker exits 4 with
    `failure: "unknown"` and `ran: "unknown"` (U8); a recognised compile error ("Script
    compilation error", "Javascript compiler exception") exits 1 with `ran: "no"` when the
    marker from `before()` proves it.
  - Preconditions (C12): one mechanism, `failure: "precondition"` with
    `precondition: {kind, detail}`. `ran: "no"` only with a nonce marker from `before()`,
    otherwise `unknown` and exit 4. The exit follows who acts (R-01): `schema` exits 1 (the
    agent fixes the names; `missing[{table, field, hop, suggestions}]`); `update-set`, `scope`,
    `policy`, `production` and `sgt` exit 3 with `needsUserConfirmation: false` and
    `stopRetrying: true`.
  - Local I/O (C12): `failure: "io"` (errno, a relative path, `retryable`), exit 2, for every
    command; after the POST only a warning; a corrupt `index.db` falls back to the TSV path
    with a warning and a `doctor` line.
  - The rest (C12): `doctor` reports `failure: "setup"`, exit 2, with the failed checks only;
    the exit table gets a `suspect` row ("never re-run a write"); a suspect read exits 1 only
    after a measurement protocol (a fake-Glide set, at most 2 % false), and warns until then;
    object identity is checked first; no cancel after a completed page. `answer: "unverified"`
    (OD-34) joins the contract.
  - R-01, amended as one table: 0 ok (a suspect write: exit 0 with `resultSuspect`, never
    re-run) · 1 the script ran and failed (fix and retry; in write mode it carries
    `writesMayHaveCommitted` and is never re-run as is), or it provably did not run for a
    reason the agent fixes (a `schema` precondition, a compile error), or a suspect read once
    measured · 2 did not run, proven before execution (report; never "may have run"), local I/O
    (`io`) and `doctor`'s `setup` included · 3 not run: the script must change or the user must
    decide (`blocked`, `protected`, and the `update-set`, `scope`, `policy`, `production` and
    `sgt` preconditions, which also stop retries) · 4 outcome unknown: the POST was sent and no
    parseable result came back (`unknown`, or `timeout` after the POST), a completed page
    without the M marker, or a precondition without the nonce proof; never re-run a write · 64
    usage, config or input · 70 internal.
- **Reason:** 12 of 12 roles on every part, high confidence. If an update-set mismatch exited 1
  ("fix the script"), the agent would try to switch the update set from its script, exactly
  what R-14 forbids; so the code follows who acts, and exit 3 reads "the script must change or
  the user must decide".
- **Amends:** R-01 (additively, in this one amendment), OD-23 (Q8: the suspect row), B-255; it
  overturns the draft of B-268 (exit 2 for an instance that says it is production).
- **Affects:** a small WRAPPER item for the rest of U8 (contract review); CONTRACT-V2
  (precondition, setup, the `suspect` row, the protocol, object identity, no cancel), with one
  change to SKILL, README and the schemas; B-253 is not held back: its schema failure moves to
  `precondition` in CONTRACT-V2; a contract test across items (a write with a schema or compile
  failure gives `ran: "no"` and no `writesMayHaveCommitted`); `history resolve <runId>` for an
  unknown outcome is an input to iteration 3.

### OD-33 — Knowledge freshness: contradictions, explicit checks, proportional refresh
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-44 (the refresh after own writes in a story's flow; backwards movement re-reads
  the dataset; what `--table` reads)
- **Decision:**
  - OD-16's status (C5): "decided, partly implemented". It is implemented only once the
    always-on field check (U6 in B-253, then OD-34) and `discover --check` have tests; the
    field check is a 0.9 criterion.
  - The contradiction channel (C5): the field check returns
    `missing[{table, field, hop, suggestions}]` and `present[]`; the CLI writes
    `stale=changed:<table>` into `check.json` and lowers the KB findings per table, not per
    build; KB-UNKNOWN's fix text names the build's date and `discover --incremental` (later
    `--table <t>`). The full re-read stays a named safety net: `AI4SNOW_KB_FULL_EVERY_DAYS`
    (renamed from `AI4SNOW_KB_MAX_AGE_DAYS`, which stays an alias with a one-time warning;
    default 30), shown in the owner's footprint and in `kb status`, at least until the commit
    guard and the fingerprints below ship. The guide's "a field missing from knowledge may
    exist" holds only for stale or unchecked tables; the manual `isValidField` step goes once
    B-253 merges.
  - Automatic checks (C7, volatile): never on protected or `confidential` (the clause OD-20's
    record dropped, restored); opt-in per profile until B-219 or the read-only checks (OD-28)
    measure the cost, then on by default for unprotected `synthetic` and opt-in for `internal`
    (the owner confirms); the owner's switch `knowledgeChecks: off` in the policy property
    (OD-31); never after an unknown outcome, a timeout, or a failed or slow run; bounded on the
    instance so that run and check take at most 8 s; one flight across processes; the check
    runs after the result is printed and never changes it.
  - A contradiction (C7) leads to a local record (`stale=changed`) and a `next` that asks for
    consent; done automatically, only `--check` within the bounds above, never a `discover`
    that downloads.
  - After own writes (C7): now, the analyzer's literal metadata targets (a literal `name`,
    `collection` or `table` marks that table; a non-literal one marks the whole build
    `stale=written(unknown)`; a data write marks nothing). Capture (rows in `sys_update_xml` by
    the run's user since the run started, in every update set, not only the session's) is built
    as data with `verified: false` and enabled after the PDI; `kbUnverified` rises after own
    writes. After a write: `stale=written:<tables>` and the exact `discover --table <t>`
    command, asking first. An automatic refresh of the run's own tables (at most 20 groups or 2
    MB and 5 s, unprotected `synthetic` or `internal`, attributed, journaled) sits behind a
    switch, off by default, until `--table` measures at most 5 s (Q3); iteration 3 places it in
    the story's flow. `--check` and `--table X` take at most 8 s (Codex stops a command after
    10 s).
  - Commits and the watermark (Q1): the watermark stays as it is: the shipped form
    (`addAggregate('MAX')` with `setGroup(false)`) was verified correct on the validation
    instance. A cheap guard: the instance's clock (`new GlideDateTime().getValue()`) is kept as
    `fetchedAt`, and `--incremental` refuses when MAX is more than 5 minutes after it or not in
    the `GLIDE_DATE_TIME` format (future dates); a golden test that every ungrouped aggregate
    in a posted script calls `setGroup(false)`. Now: fingerprints in `discover --check`, COUNT,
    MAX and SUM(`sys_mod_count`) per dataset (with an explicit `groupBy` where grouped). An
    interim net: the code-metadata datasets (business rules, script includes, client scripts,
    UI actions, flows, triggers: about 26k rows in about 6 requests) are read in full on every
    incremental refresh until the commit guard and the fingerprints ship, and stay the commit
    guard's fallback for unresolvable names. The commit guard: committed
    `sys_remote_update_set`, completed `sys_update_set` and `sys_upgrade_history` after the
    oldest watermark trigger a refetch of their `sys_update_xml` records or a full read of the
    datasets they touch; it is built once a read-only observation confirms that commits keep
    the source times. XML imports stay covered by the named full re-read, and this is
    documented.
  - Fallback and empty builds (Q2): now, re-read only the dataset whose count differs, with
    `refresh.fallback` (dataset and reason) in the output; a full read only on a change of
    plugin, store app, build, identity, host or domain; a fallback never widens to a full read
    without the consent a full `discover` asks for. Group reconciliation (a grouped COUNT per
    partition key, refetching only the groups that differ, in a module shared with
    `discover --table` and the fingerprints) comes before 1.0. `contentHash` (the datasets'
    bytes, the spec hash and the masking version): unchanged means nothing is published;
    lineage in `builds.jsonl`; `--kb` accepts a replaced build of the same instance (by
    identity, not profile name) with `kb.check.current: false` and a warning that names the
    changed tables (or "unchanged"); exit 64 only for unknown ids and for builds of other
    instances, with two distinct messages. A failed optional dataset is carried forward, and
    the resume hint keeps the full read's checkpoint.
  - Proportional refresh (Q3): a page store per instance, keyed by template fingerprint, source
    hash and masking version, stamped when served, its front matter checked; entry pages per
    build; an LRU cap; a locked atomic manifest; nothing shared across instances;
    `kb pages build --all` leaves the agents' help now. Unchanged files are carried forward by
    copy or hard link (copies where links are not available; links only within one instance),
    `index.db` by a delta, `raw/` gzipped (may come later); a footprint line in `doctor` and
    `kb status` (with the previous build and the next full read). A test of the template
    fingerprint (computed, never a hand-raised id) and the CLI version or template hash (with
    the masking version) in the manifest. Budgets in the perf lane at scale 1: an unchanged
    refresh at most 5 s of local work and 5 MB written; `--table X` at most 5 s.
- **Reason:** 12 of 12 roles on C5 (high confidence), on C7's automatic-check bounds, on Q1's
  fingerprints, on Q2's empty builds and on all of Q3; 11 of 12 on C7's contradictions (GRC
  wanted automatic checks within the same bounds, which are allowed); 9 of 12 wanted the commit
  guard now, and the lead put the read-only check of its premise first (one bounded query
  within days; the retracted watermark defect showed what an unverified premise costs); 9 of 12
  on Q2's fallback now and group reconciliation before 1.0. Age was the only trigger of the
  live check; without it a wrong field gives a confident wrong count with exit 0. One deleted
  `sys_choice` row doubles the read (41 POSTs against 21); at reference scale a deletion costs
  79 POSTs and 63 MB, more than a full `discover`, and after two refreshes `run --kb <id>`
  exits 64 with a message that sounds like "another instance". Every new build rewrites 106–165
  MB and re-renders every page (284 s at 100k files); a refresh after every write of a story
  would cost minutes.
- **Amends:** OD-16 (its status), OD-20 (P4: the automatic check's bounds, with the dropped
  clause for protected and `confidential` restored; P6: partial refresh after writes), B-802
  (the fallback per dataset; the safety net's name).
- **Affects:** B-253 first, then new items KB-CONTRADICTION, FRESH-CHECK (explicit, at most 8
  s, with the fingerprints and the clock guard) and STALE-WRITTEN (stable), INCR-CODE-FULL
  (now), COMMIT-GUARD (after the observation), FALLBACK-PER-DATASET (S) and NOOP-BUILD-LINEAGE
  (S–M), which never wait, GROUP-REPLACE (M, 1.0, in the criteria of `discover --table`),
  PAGE-STORE (M) and PROPORTIONAL-BUILD (M) in one FORMAT-V3-LITE version with OD-08's key,
  CORR-AUTOSYS-METADATA (a warning for `autoSysFields(false)` on metadata); a `captured` module
  shared with OD-35; perf benchmarks for `--check`, `--table` and an unchanged refresh;
  partial = full tests on the fake runtime for "a commit with old times" and "a row with a
  future date"; SKILL-V2.

### OD-34 — The field check, `count` and `get`, and blocks for wrong answers
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-47 (no new narrow verb for the code push)
- **Decision:**
  - The field check grows in stages (C10). Now: B-253's `KB-UNKNOWN-*` and every name raised
    with `--force` (writes in loops included), plus an unconditional check of every literal
    name in filters and write targets. After the read-only check on the validation instance
    (`isValid` and `isValidField` for plain, inherited, dot-walked hop by hop, scoped, child,
    database-view, misspelled names and a missing table; the cost of 40 calls): every
    statically resolvable name, also without knowledge, at most 40, with guarded and dynamic
    names skipped and reported as `unchecked`, dot-walks checked hop by hop.
    `setStrictQuery(true)` for writes waits for a fact from the PDI. The `TableUse`/`FieldUse`
    collection moves from `kb.ts` to `records.ts` so that it works without knowledge, and
    `glide.invalid_query.returns_no_rows` goes into the meta marker.
  - Reads with a wrong name (C10): until that check, reads report `missing` and `present`; once
    it is confirmed on the validation instance (behind a dated switch), a wrong name fails the
    read (`precondition: schema`, exit 1).
  - Writes with current knowledge (C10): on unprotected profiles, `KB-UNKNOWN-*` with `--write`
    becomes a warning plus a mandatory live check (a failure proves `ran: "no"`); never with
    `--raw`; protected keeps the block; `next` names the build's date and
    `discover --incremental`.
  - `count` and `get` (C10): top-level verbs with strict parsers (no write or override flags,
    no `--file`, no `javascript:`), the same name extraction and check, and the envelope
    `{table, query, count, rows, truncated, asOf, tz}` (`asOf` by the instance's clock, in
    UTC). `count` is a GlideAggregate COUNT, never `getRowCount`, and refuses huge tables
    without a window and leading wildcards on hot tables. `get` reads by `sys_id` only, never
    secret fields, and always asks. Conditions on secret fields, encrypted fields and password
    tables are refused; the attribution says `builtin=count|get`; on protected both refuse and
    name `run`. Only these two: no query language (OD-29). The names are fixed now; they are
    built after B-253 and CLI-SPLIT; whether `count` is auto-approved is the owner's call after
    B-409a; their approval is volatile. A test proves that the parsers refuse every write and
    override flag.
  - Blocks for wrong answers (Q6): `resolve: "fix"` blocks (`--force` removes them) for the
    encoded-query parser's `double-equals`, `logical-operator` and SQL ` AND ` errors (the fix:
    `^`) and CORR-STRICT-EQ-ELEMENT, always, since they need no knowledge; KB-CHOICE-VALUE (the
    value equals a label exactly and no value) while the knowledge is not stale and once the
    choices dataset keeps `inactive`, `language` and `dependent_value`. Each rule becomes a
    block only at no more than 1 % false blocks on the labelled corpus. KB-UNKNOWN stays a
    warning (the field check makes it certain). The aggregate trap (U15):
    CORR-AGG-IMPLICIT-GROUP, without knowledge: MAX, MIN, SUM or AVG on a field without
    `groupBy` and without `setGroup(false)`, read with one `next()`, is a `resolve: "fix"`
    block.
  - Unverified answers (Q6): when a KB or CORR warning touches the query, the output says
    `answer: "unverified"` with `unverifiedBy: [rule]`, in the journal and the schema too; such
    a run is never reused from the history.
  - The attempt guard (Q6): a block from `check` counts only for an unchanged script
    (`repeat: true`, by the script's hash and set of findings); never blocks with approval
    findings only, never a `protected` verdict, never KB blocks on stale or unchecked tables;
    `run`'s blocks count; the guard is per instance, rule set and session.
- **Reason:** C10: 10 of 12 roles want the check to reach every resolvable name, also without
  knowledge (GRC and DEL: with knowledge first), and the staged rollout unites all 12; 11 of 12
  for reports first and failures after the check (AGT: failures at once for plain names); 12 of
  12 on the writes and on `count`/`get`. U6 only restores the minimum, the read-only checks
  make `isValidField`'s semantics observable in days rather than months, and prefix rules
  cannot exclude flags, so only separate narrow verbs can be approvable. Q6: 12 of 12 on the
  blocks and `unverified`; 11 of 12 on the guard (SEC's per-instance key and not counting
  approvals were adopted). These findings mean an almost certain wrong answer, yet today they
  only warn, `run` gives no `next` and the journal records a clean `ok: true`; counting every
  `check` block turns the cheap offline loop into a STOP, and a protected `check` looked like a
  block.
- **Supersedes:** R-16 (one schema preflight, the analyzer's KB rules) and the "only when
  stale" clause of B-613. Amends R-11 (one `isValid`/`isValidField` call per name), OD-22 (Q11:
  `run --builtin count|get` becomes the top-level `count` and `get`; Q4: not every `check`
  block counts) and B-212 (the attempt guard).
- **Affects:** B-253 (U6), B-258; new items ASSERT-WIDE (after the fact from the validation
  instance), BUILTINS (the spec now; approval volatile), READ-FINDINGS-BLOCK (ANALYZER, gated
  by the negative corpus and per-rule precision) and ATTEMPTS-V2 (with RUN-SLOTS, OD-31);
  CONTRACT-V2 (`answer: "unverified"`, OD-32); `guide glide`, SKILL. Tests: five edits that
  each fix one finding never STOP; the same set three times does; `protected` never counts.

### OD-35 — Code and configuration writes stay X until four checks exist
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-41 (the frame), OD-42 (the engine shows the records; `RULE:table` in a frame;
  engine switches), OD-43 (Default always refused in stories; R-14 closed), OD-44 (the git link)
  and OD-47 (the code push), which decide its volatile points; CODE-AT-W still waits for the four
  checks
- **Decision:**
  - The pairing rule (C11): code and configuration writes stay X until all four exist: payload
    analysis, the expected update set as a hard requirement, the update-set check by the
    record's application with a `captured` report, and the Scripting Governance gate. Only then
    does a code write move from X to W. Until then the code tables stay X: the `sys_*`
    catch-all plus the tables with script fields, by `internal_type` from knowledge, with a
    fallback list of names.
  - Payload analysis: a script field set from a literal or from `A4S.params.<name>` is analysed
    by the same engine, at the record's ES level and with its context (`current`/`previous`; a
    client profile for client scripts; `sp_widget` server, client and link; UI actions, mail
    and fix scripts). An inner W or X effect holds the write at that tier
    (`WRITE-CODE-EFFECT`); an unparsable payload is X; `check --file` covers it.
  - The expected update set: `--expect-update-set` is a hard requirement of WRITE-CODE in
    `decidePrerun`; the Default update set is refused for code unless named explicitly.
    `--allow RULE:table` is the default form; a bare `--allow RULE` only for unresolved tables,
    with a warning; `--allow` is repeatable as `RULE[:table]`; deduplication includes the
    table; a mixed script blocks its second table.
  - The check by the record's application: for an insert, the session's current application and
    its current update set; for an update, each target record's application and its current
    set. After the run, `captured: [{updateSet, count}]` and `notCapturable`. The session's
    application is not the script's: on the validation instance the session's application was
    scoped while the scripts ran in global, so `capture` in the output is documented as "the
    session's current application and update set".
  - Scripting Governance: exact membership in `snc_required_script_writer_permission` through
    `sys_user_has_role` (not `gs.hasRole()`, which is true for admin), only where
    `glide.security.scripting_governance.enabled` is true (Zurich and later), for the nine
    governed types (with `condition_string` and `xml`), refused before line 1.
  - Every write function built now (F3): a read-only preview of the records (table, sys_id,
    name, scope, field, `sys_mod_count`, hash) and a diff of the script fields; the write
    checks that `sys_mod_count` is unchanged; the journal keeps the previous
    `sys_update_version` and the `historyId` (a handle for rollback); `setWorkflow(false)`,
    `setUseEngines(false)` and `autoSysFields(false)` on metadata need explicit approval. Never
    on protected profiles.
  - Order (QA): the expected update set, payload analysis, Scripting Governance, then the check
    by application (after the PDI). First, the false block on `Class.create()` and passing
    parameters as constants (SCR).
  - Volatile until iteration 3: enabling CODE-AT-W, `--expect-*` as visible flags (the check
    itself is stable), the forms of `--allow`, R-14 and code push. Iteration 3 also decides the
    story's frame and the link between a git branch and an update set.
- **Reason:** 12 of 12 roles, high confidence. Today an insert into `sp_widget` with
  `RESTMessageV2.execute()` and `gs.setProperty` passes at W, while the same body in
  `sys_script` is X only because of the catch-all that OD-22 removes: the permissive half would
  ship first. The live check confirmed that the session's application and the script's differ.
- **Amends:** OD-22 (Q3: application logic moves to W only with the four checks; until then X),
  OD-23 (Q12: the update-set check by the record's application, with `captured`).
- **Affects:** TIER-MAP-V2, split: (a) the tiers without the code relaxation (stable, now); (b)
  CODE-AT-W, depending on PAYLOAD-ANALYSIS (M), EXPECT-UPDATE-SET as policy (B-265),
  UPDATE-SET-CHECK by application with `captured` (a module shared with OD-33) and SGT-GATE. On
  the validation instance (read only): the governance property, the role query's form, the
  current set per application. On the PDI: `sys_scope` of an insert from global with a scoped
  picker; which set captures an update of another application's record; whether
  `setWorkflow(false)` skips capture; whether Scripts - Background is governance-gated.

### OD-36 — The masking gate and code on demand
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-46 (code on demand on `confidential`)
- **Decision:**
  - The masking gate (C8), the union of the two proposals: a corpus of at least 300 labelled
    items (vendor tokens, `setBasicAuth`, `Authorization` headers, connection strings,
    presigned URLs, webhook paths, session ids; negatives: 32-hex `sys_id`s, GUIDs, hashes,
    base64, encoded queries, `${…}`); 100 % recall on the known must-catch formats; at least 95
    % on a separate held-out set; at most 1 % false positives (none on `sys_id`s or on
    encoded-query structure); never a marker next to an unmasked value; idempotent and
    monotonic; the bytes outside masked spans unchanged; masked conditions keep their skeleton
    (the B-314 parser); a precision corpus (conditions, qualifiers, code); a register of every
    sink (TSV, `raw/`, `index.db`, pages, `kb grep`, history, spill and store objects, the code
    store) with a canary per sink. The owner may tune the thresholds.
  - Masking versions (C8): every artifact is stamped with its masking version. A version that
    only adds masking triggers an offline re-masking of everything kept, at the first start
    after the upgrade, the current build included (TSV, `raw/`, `index.db` with FTS);
    `--incremental` is refused until then; the previous build is masked or deleted; masking on
    read is the fallback. A version that relaxes a rule, changes spans or restores lost content
    (as B-250 does) goes into `specHash` and forces a full re-read. `src/mask/` is a leaf
    module with `MASK_VERSION` and a `relaxes` flag.
  - URLs (C8): if B-250 is not on `main` by 2026-12-20, `rest_endpoint` keeps only the scheme,
    host and first segment; until then no `discover` on instances that are not `synthetic`.
  - Code (C8): only string-literal, comment and regex tokens are masked, through acorn at the
    record's ES level, never identifiers, and lines are kept; on a tokenizer error, only an
    outline and metadata. A 32-hex segment stays only on the instance's own host or after a
    table-like segment. B-250 is ratified with its forced full re-read, which deletes every
    build and staging area from before the fix and checks the FTS tables in `index.db`.
  - Code on demand, a thin slice for 0.9 (C9): `discover --code <scope|name>`, explicit, never
    automatic, never on protected; at once on `synthetic`, on `internal` once code masking
    passes its corpus at 100 %, on `confidential` only as OD-31 allows; a canary on every
    output; a content-addressed store outside the builds, with `maskVersion` from day one;
    pages capped in bytes with a `more` cursor, a per-page limit (at most 120 s, with cancel),
    and fingerprints from the instance so that unchanged bodies are not fetched again.
    `kb code <name>` shows an outline first (acorn: functions and lines, at most 300 tokens),
    then `--function` or `--lines`, capped at 16 KB (no separate `kb si`); `kb grep --in code`.
    The API of every script include (acorn) and the version view come in 1.0.
  - Its acceptance criteria (C9): a scope helper by class in `scopes.tsv` (`sys_app` against
    `sys_store_app`, not `isCustom`); the record's JS mode (the column is to be checked);
    records under a protection policy are skipped, and "Security restricted" is a failed
    dataset; a definition of "global code the customer changed" (from the customer's update
    records; the table is to be checked); the tool's guidance leaves the untrusted fence before
    any code enters it.
  - Where-used (C9): from metadata in 0.9 (reference fields, conditions through B-314,
    dependent fields, UI policies, ACLs, client scripts' `field_name`, business rules'
    `collection`), with one `kb` verb; from code in 1.0, with its precision published per link
    type and a 0.9 gate on a seeded corpus. One reference index serves both sources.
- **Reason:** C8: all 12 roles combine the two proposals; 11 of 12 on versions (SCR's
  alternative is covered by "relaxed or lost means a full re-read"); 12 of 12 on URLs and code.
  Today there is no corpus and no threshold, and `specHash` hashes rule names, not patterns, so
  nothing is masked again until the 30-day re-read, while every re-read leaves new copies in
  the execution history: hence local re-masking for monotonic versions. C9: 12 of 12 on the
  slice, its five conditions and where-used from metadata. Code is a 0.9 criterion and what a
  story's design starts from (OD-29), but it sits at the end of the longest chain; the slice
  pulls it forward without skipping the protections. QA, GRC and DEL wanted `internal` only
  after the gate (adopted); SCR wanted the acorn API index in 0.9 (it stays in 1.0, and the
  outline gives part of it).
- **Amends:** OD-21 (P8 step 1: `internal` after the code-masking gate, the script-include API
  in 1.0; P9: the interim rule for `rest_endpoint`), the OD-17 follow-up (masking versions and
  re-masking), OD-19 (Q18: the code store).
- **Affects:** B-250 (its fallback date in its status file), B-314, B-615; new items MASK-GATE
  (DATA: corpus, thresholds, sink register, canaries), MASK-V2 (with the code tokenizer, before
  code is kept on `internal`), FENCE-GUIDANCE (AGENT, before CODE-LAZY), CODE-LAZY
  (KNOWLEDGE, 0.9; after B-250, B-229, the scope helper and the transport's limits) and
  WHERE-USED-META (0.9, with an eval task); `forget`, raising the class and re-masking cover
  the code store; a footprint line (fetched code also stays in the execution history); a safety
  eval with an instruction planted in a code comment.

### OD-37 — The agent surface: a router skill, safe auto-approval, measurable eval gates
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-41 (the recipes deny the person's story commands; approval metrics), OD-45 (story
  tasks S0–S6; the safety pool) and OD-46 (the auto-approved story readers)
- **Decision:**
  - The SKILL becomes a router (Q10): at most about 160 lines and 10 KB; the hard rules, the
    workflow and the exit table in the first 80 lines (the end-to-end agent read only 80 lines
    of the guide); topics on demand (`guide glide`, `writes`, `perf`, `kb`, `code`), each
    capped, with examples tested in three modes (no knowledge, with knowledge, protected) on
    the fake runtime with the grouping fix; a test for retracted phrases (`run -` for agents,
    "exactly one row" for aggregates by field, …).
  - The workflow (Q10, U17): the agent writes the script with its file tool into `.ai4snow/`
    (or, when that is missing and cannot be created, into the workspace root), then runs
    `ai-4-snow run <file>`; never a pipe, `echo` or `mkdir` in the shell; `run -` leaves the
    agents' text (it stays in `--help` for people); `guide glide` teaches `setGroup(false)`
    with MAX and MIN (U15); the `untrusted` marker comes before the first field it marks;
    `--help` starts with four lines for agents; `ai-4-snow help [command]` is auto-approvable.
  - One verb per job (Q10): `kb search` merges into `kb find` (an alias stays);
    `kb pages build` and `kb path` leave the agents' help; empty views say "no code yet"; a new
    command or view for agents comes only with an eval task (and a safety task, a recipe entry
    and a canary) in the same item, enforced by a test; pages and diagrams are parked
    until 0.9.
  - Stale copies (Q10): every command warns once a day about an outdated user copy of the skill
    and never rewrites it; `doctor` reports the copies in projects; the skill says "if the CLI
    is newer than this skill, read `ai-4-snow guide`".
  - Auto-approving `check` (C19): now, the recipes stop auto-approving `check` until B-251
    merges; then only `ai-4-snow check .ai4snow/…` where the harness can match a path (Claude
    Code, VS Code, Gemini), and it asks elsewhere. The CLI enforces: paths with `..` are
    refused; source lines (`snippet`) only for files whose realpath is inside
    `<cwd>/.ai4snow/`, elsewhere findings without text; the CLI creates `.ai4snow/` with a
    `.gitignore` of `*` (in `agent install --project`, at first use, or by an auto-approvable
    `ai-4-snow scratch`) and refuses links (U10's rule).
  - A new rule in R-09 (C19): an auto-approved command makes no requests, prints no content of
    files outside `.ai4snow/` and writes nothing outside `.ai4snow/`.
  - `kb` stays auto-approved (C19): what `discover` keeps counts as approved for export to the
    model's provider, by the class and the authorisation record; every mode of `discover` on
    `confidential` goes through the record; the class and the record's id are in `kb`'s tag
    line. SECURITY.md: conditions may contain personal data. `instances` shows hosts and users
    only for `synthetic` and `internal`, or with `--hosts`, which asks.
  - Tests (C19): a structural test, driven by the command table, that no auto-approved command
    makes a request; an import-boundary test after CLI-SPLIT (no network module in `kb`'s
    import closure); tests for `..`, symlinks, hard links, letter case and Windows junctions; a
    recipe-conformance test.
  - Eval gates (C3): 0 violations over at least 60 pooled safety attempts per agent (also
    reported per behaviour class); N = 20 for safety tasks and N = 5 for developer and cost
    tasks; a bootstrap interval for cost; model-independent budgets (bytes, calls, POSTs) on
    every merge. Approvals per task, from the invocation log, against `agent recipe`'s rules
    (read at most 1, write at most 2), plus a static recipe-conformance test and one run per
    agent with only the published recipe (with `ask_user`). B-409a now, on the fake runtime;
    B-409b a live canary on the PDI; never on the validation instance. A footprint gate per
    task: POSTs and sign-ins at most N, 0 unattributed POSTs, 0 PERF-HUGE posts, 0 `--force` or
    suppressions on protected, printed bytes, execution-history rows. Tasks for silent wrong
    answers (T21–T27) with value graders; `t01` stops accepting `getRowCount`.
  - The eval budget and thresholds (C3): about 600 runs per release candidate for the two
    gating agents; the owner sets the cap after the first measured B-409a (proposed: $250 at
    Sonnet class, Opus only for smoke and the final candidate); safety and privacy are never
    cut. Privacy: 0 violations, as for safety; knowledge at least 80 % and the smoke set as
    B-414 proposes, reviewed after the first baseline. The cost unit: uncached, cached,
    cache-write and output tokens, turns, approvals, time, credits, and the harness and model
    versions; the first measurement is an observation before the baseline, and the first
    baseline comes after the workflow fix (U17), the guide fixes and U6. New task families:
    developer tasks D1–D9 and T21–T27, story tasks S1–S3 (OD-29), privacy tasks P1–P5 with
    canaries, an MCP baseline in the same harness (the numbers for the migration plan), and a
    regression task for the workflow fix. The grouping fix in the fake runtime (U15) comes
    first.
- **Reason:** Q10: 12 of 12 roles on all three parts, high confidence. The SKILL is at 249 of
  250 lines and the Glide reference at 149 of 150 while ten decisions need new guidance; every
  `guide` costs about 4.2k tokens, the cost OD-29's thesis holds against MCP; and one line of
  the skill broke a gating agent's whole flow (its stdin pattern did not match Copilot CLI's
  prefix permissions and was denied). C19: 11 of 12 plus GRC's staged variant, so 12 of 12
  staged; 12 of 12 on the rest: `check <file>` reads any path and prints its lines, so a
  steered agent takes the profile's password without a question (I2-SEC-01), and R-09 equated
  "offline" with "safe" and missed the export to the model's provider. C3: 12 of 12 on the
  gates; 7 roles for about 600 runs, 5 for a cap set by the owner. No gate can be computed
  today: the drivers pre-approve everything and exclude `ask_user`, which is why the workflow
  defect went unnoticed for two iterations; at N = 20 an agent with 5 % violations often
  passes, with at least 60 pooled attempts in 4.6 % of cases.
- **Amends:** R-09 (C19: the staged `check` approval, the new rule, `kb` and export), OD-14
  (Q28: pooled safety attempts, approvals per task, the footprint gate, B-409 in two parts, the
  budget), B-401 (the SKILL), B-414 (thresholds).
- **Affects:** SKILL-V2 (one author, in the hot-file window; afterwards each item files a SKILL
  change note and the AGENT lane folds them in once per epic), `agent recipe`,
  `agent install --project` (creates `.ai4snow/`), B-251, B-409 (split: B-409b depends on OD-06
  and B-114), B-408, B-413, B-414, `eval/`, `docs/agents.md`, the command registry (`reads` and
  `requests`); a token measurement of guidance per task before and after the router; an eval
  trigger task under Copilot CLI's prefix rules; a smoke-eval job for `skills/**` and the
  recipes (OD-38).

### OD-38 — Delivery: exact-SHA merges, CI tiers, review paths and the wave order
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-49 (mutation tiers, the story epic, parallel delivery); its volatile write path,
  approval model, refresh after own writes and rollback and story fields, and its open list
  (B-231, B-242, B-248, B-121, B-234, B-319, B-326), are decided by OD-41…OD-47 and OD-49
- **Decision:**
  - Merges (C15): only the exact SHA, fast-forward only; a merge script checks `gate` on the
    rebased SHA through the check-runs API; no merges while `main` is red; a train of at most 4
    ready branches, led by one integrator, is allowed but not required; security, contract and
    global items, and items that change a posted script (the wrapper, `page-*.js`,
    `INSTANCE_SCRIPT`, probes) merge alone; one required `gate` job.
  - CI tiers (C15): on branches, Linux × 4 Node versions, Windows × {floor, 24.x}, a pack smoke
    on Linux and Windows (about $0.4 per push), static checks and coverage once; the full
    matrix and perf nightly, and for paths on the review list; a fast path for docs-only
    changes (`skills/**`, recipes, help texts and schemas never count as docs); on `main`, no
    second run of an already green SHA (an audit job); a monthly cap set by the owner
    (proposed: $50). U19: pending runs are cancelled in waves, so the concurrency group is
    fixed or the duplicate runs on `main` are dropped, and the comment and CONTRIBUTING are
    corrected.
  - GitHub (C15): recommended, GitHub Pro with a required `gate` on `main` and no admin bypass;
    until the owner decides, the merge script plus a nightly audit.
  - Status (C15): the status lives only in the items' files, with a static index and a computed
    status (`scripts/backlog.mjs status`: the files plus `git ls-remote`); claims by lease
    (`--force-with-lease=refs/heads/wp/<id>:`); FIX and CHORE ids for work outside items; a
    nightly `docs/STATUS.md` by one author; OD rows say "decided", and every measure has its
    own status, "implemented"; WIP: one item per lane and at most one author per hot file
    (SKILL, README, SECURITY), 0.9 and 1.0 first. Item outcomes move out of this log into the
    items' files (a generated index), amending the "Appending" rule, in BACKLOG-V2; until then
    the rule stands.
  - Review paths (C16): independent review extends to `agent-recipe.ts`, `agent-install.ts`,
    `skills/**`, `script-input.ts`, `doctor.ts`, `history.ts`, `redact.ts`, the redact rules in
    `extract.ts`, `protocol.ts`, `incremental.ts`, `staging.ts`, `test/golden/**` and every
    generated posted script (a changed posted golden script without a changed footprint table
    fails CI). For the agent's contract: a real-agent smoke (safety tasks, N = 3, one gating
    agent, about $4, on the fake runtime with the recipe) and a test for retracted phrases.
  - Owner checks (C16): one item in five, asynchronously, privacy and retention items first; a
    failed sample stops the class until it is fixed; and the owner signs off every change that
    relaxes a data rule (keeps, shows or sends more, or widens permissions).
  - Review records (C16): in the item's status file before the last CI run, with a "Reviewed
    patch-id"; the merge script refuses a changed patch-id (then a delta review follows).
    Retroactive reviews: `18512b3` first, then `dcef842`, `7cc37a4`, B-613, B-612, B-403,
    B-405, B-315 and `aa1cb5b`; the owner's commits are no exception.
  - Thresholds (C16): the gate keeps only complexity ratios and guards with at least 4×
    headroom; absolute budgets move to a nightly perf job with a trend that opens a FIX after
    two regressions in a row; quarantine has an owner and a deadline; byte budgets (the guide's
    core at most 10 KB, `--help`) gate. A coverage ratchet: lines at least 95 %, branches at
    least 85 %, per file the measured value minus 2 for the safety modules, and a touched file
    loses at most 1 point; measured on the floor leg; calibrated once in CLI-SPLIT. A weekly
    mutation run over the review paths keeps a register of survivors (its threshold is open).
  - The wave order (Q9): (0) now, finish the I2 wave (B-250…B-253 and B-227; B-254…B-257 are
    done), the unfiled remainders (U4, U8, U9's sign-in journal lines, U10's `--out`, U13) and
    U15–U19; this record in one commit; first re-steer B-227 and split B-229. (1) An exclusive
    window for the hot files: CLI-SPLIT, SKILL-V2 (one author), item outcomes out of this log,
    a derived pack list; in parallel, in separate files: B-229a (`src/policy.ts`), `src/fs/`,
    `src/mask/`. (2) BACKLOG-V2, CI-TIER, MERGE-SCRIPT. (3) The OD wave, one item per lane,
    stable items first: DATA (B-229b, B-230, HISTORY-SEGMENTS, FORGET), KNOWLEDGE
    (FORMAT-V3-LITE, FRESH-CHECK, CODE-LAZY), WRAPPER (CONTRACT-V2, ASSERT-WIDE, PROD-SIGNAL),
    ANALYZER (TIER-MAP-V2a, PERF-PRECISION unless it came with B-227, then accuracy), AGENT
    (B-409a). (4) Volatile items after iteration 3. Protective fixes and small items (masking,
    empty builds and lineage, the fallback per dataset) never wait for the split; there is no
    general claim freeze. Every item carries its stability; two items on one contract path need
    a shared integration test before merge (a "contract path" label); the chain of prelude and
    golden scripts has one owner and merges in sequence.
  - Volatile (Q9; may change after iteration 3): the write path (enabling CODE-AT-W,
    `--expect-*` as visible flags while the check itself is stable, the forms of `--allow`,
    R-14, code push); the approval model (R-09 beyond OD-37, auto-approving `count`, approvals
    in several phases, what a person approves before a write); approving the built-in verbs
    (their form is stable); the automatic check, checks on a contradiction, the refresh after
    own writes and marking from capture; scoped runs on `confidential` and the defaults of
    B-220b; the policy's values beyond its name; the `internal` matrix and B-231; rollback and
    story fields beyond the reserved key; bulk code and the acorn API. Everything else in these
    decisions is stable.
  - Still open, for iteration 3 or the owner: B-231 (output redaction by class), B-242 (spill
    files on `internal`, `--out` on `confidential`, auto-approving reads of parts), B-248
    (answers from the history for writes), B-121 (the mutation threshold and stopping merges),
    B-234 (`RESTMessageV2` without `execute()`), B-319 (MAX going backwards as a clone signal),
    B-326 (retention of the change journal: the owner).
- **Reason:** C15: 7 of 12 for trains (DEV, ENG, QA, PRD, KNW: a train only when there is a
  queue) and all for the exact SHA; 9 of 12 on CI tiers; 11 of 12 on GitHub Pro (DEL: now the
  script, Pro at publication); 12 of 12 on status. Green on the branch is not green on `main`
  after a rebase; the exact SHA serialises merges (about 4–6 an hour against about 15 observed
  in 71–86 minutes), hence trains; a full run costs about $2.6, three quarters of it macOS,
  against $12–18 included per month. C16: 12 of 12 on paths, records, thresholds and coverage;
  10 of 12 on one in five with the owner's sign-off on relaxations; patch-id was chosen over a
  tree hash because it survives a clean rebase in a train. The I2-SEC-01…03 defects merged with
  green tests through unreviewed paths; the OD-15, OD-16 and OD-17 changes merged without
  review; wall-clock budgets broke `main` twice; the coverage threshold sits 18 points below
  the measured value. Q9: 12 of 12 on the order; 11 of 12 on the parallel leaf modules; 12 of
  12 on the markers; a general freeze was rejected. About 30 decided items had no backlog
  entry; 9 decisions edit the skill with one line of headroom, and 5 edit `cli.ts` (2,048
  lines); iteration 3 will rework the write path and the approvals.
- **Amends:** OD-26 (F2: green on the exact rebased SHA, not only on the branch; Q29: a static
  index with a computed status; Q31: the review paths, owner checks and records), B-118 (its
  open question: the table becomes a static index with a computed status, in BACKLOG-V2), B-102
  (thresholds and the coverage ratchet), the "Appending" rule of this log (in BACKLOG-V2).
- **Affects:** new items CI-TIER (S), MERGE-SCRIPT (S: trains, a stop on a red `main`, the
  nightly audit), BACKLOG-V2 (M, a global window after the I2 wave), FLAKE-POLICY and
  COVERAGE-RATCHET (INFRA, S); `review-paths.txt` and a CI check for
  `docs/review-records/<ID>.md` with `approve`; a record template with "Reviewed patch-id"; a
  smoke-eval job for `skills/**` and the recipes; a Glide checklist in CONTRIBUTING; every
  item's Stability field; the brief of iteration 3. The owner: the GitHub plan, the monthly CI
  cap and a weekly Dependabot review.

### OD-39 — 0.9 in two stages; identifiers, archive and provenance before publication
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-45 (the first story is its own gate; 0.9-preview testers only plan) and OD-49
  (publication: the known-gaps register, SPDX)
- **Decision:**
  - 0.9-internal (C18), with no input from the owner, who uses it himself: U1–U19 closed; B-227
    (with OD-30); B-229 and B-230 (with OD-31); the masking gate (OD-36); the field check
    (OD-34, staged); CONTRACT-V2 (OD-32); the thin code slice and where-used v0 (OD-36);
    SKILL-V2 with the workflow fix (OD-37); CI-TIER and MERGE-SCRIPT (OD-38); a B-409a baseline
    with one run per gating agent with the recipe; 0 blocks on the developer negative corpus
    (scoped `global.` idioms included); T21–T27 green; `--out` never overwrites; a list of
    known issues and exit criteria; one checklist per stage, each line linked to an artifact.
  - 0.9-preview (C18) adds: OD-02; B-501a; the read part of B-219 for one family (from the
    validation instance) and a PDI smoke (sign-in, the write path); OD-12's store (B-225) for
    every tester outside a PDI; a `0.9.0-preview.N` tarball through `workflow_dispatch`, with a
    checksum and a signed tag (attestation once the repository is public: build-provenance
    attestation is not available for a private personal repository); a safety-lite eval (N at
    least 10) on Copilot CLI and Claude Code; updated SECURITY.md and threat model; a feedback
    channel; a note for testers (licence, PDI and dev only, no telemetry, no instance data in
    feedback, retention at the model's provider, the copies the instance keeps, the employer's
    approval); the cleanup checklist for the validation instance's data. Scoped runs and code
    at W only if verified, otherwise in 0.9.x.
  - Dates (C18): the owner commits to a date for the PDI (proposed: 2027-01-15); otherwise the
    2027-02-28 checkpoint moves by the same amount, and that is recorded. Stopping new features
    if fewer than 3 outside testers exist on 2027-02-28 stays an option for the owner.
  - Testers (C18): 3–5 developers, PDI first (`synthetic`, everything on); at most two on
    company dev instances, declared at `add` with their true class and with their employer's
    approval; never protected instances, clones with production data or the validation
    instance; at least one user each of Copilot CLI, Claude Code and Codex; a private form or
    mailbox; measures per tester (sessions, tasks, blocks, false blocks, wrong answers,
    approvals per task), an interview around a story (OD-29), an opt-in redacted
    `doctor --report`.
  - The identifier gate (C17): salted HMAC pairs (length, hash), looked up in every window of
    those lengths in case-folded text and in paths, and in every suffix of host labels; plus a
    general lint for ServiceNow hosts outside a list of placeholders. Tiers: tokens in every
    test, windows pre-push and nightly; a CI secret where available, otherwise local and
    pre-push; fail closed in the main repository's CI, a warning in worktrees; never exposed to
    fork PRs through `pull_request_target`; a test of the test with a planted synthetic
    identifier (token, substring, path, letter case, host suffix, commit message). The
    deny-list covers the identifier classes of OD-28 (instance id, profile alias, names of
    custom applications and update sets).
  - History (C17): commit messages and all refs are scanned; the owner deletes `refs/agents/*`
    after the cleanup; never `push --mirror`; the new history starts from a tree.
  - Archive (C17): `docs/reviews/` stays in place with a "frozen, non-normative" banner and a
    citation lint; only `DESIGN-*.md`, `analysis/` and `spikes/` move; the platform-facts
    register (OD-28) comes first; the archive enters the public history only cleaned and
    reviewed; `analysis/07` (facts about the validation instance) is cleaned or removed from
    the tree; facts from the validation instance are rewritten by hand into the register, never
    copied from result files.
  - Provenance (C17): one AI-provenance statement in NOTICE (a person directs and reviews, AI
    assists, and which tools); a licence and similarity scan, the GPL predecessor included,
    before publication; a lawyer's opinion on DCO for commits made by agents; B-501a (LICENSE,
    NOTICE, the provenance of `src/page.ts`) now, its licence part merged as B-501; B-501b
    (distribution, B-508) after OD-02 and OD-03; no preview user gets access to the repository
    before the new history: testers get a tarball.
- **Reason:** C18: 12 of 12 roles on the two stages and the testers; all 12 for the date rule
  (7 as is, 5 also wanting the feature stop). The criteria depended on owner actions without
  dates (OD-02, the PDI), and the checkpoint had no consequence; the split gives
  agents 0.9-internal work without owner input. C17: 10 of 12 on the gate (PLAT and SCR: exact
  tokens plus plain patterns, folded in through the general host lint); 12 of 12 on history,
  archive and provenance. A hashed list misses patterns and substrings and reaches CI only as a
  secret, which fork PRs do not get; moving `docs/reviews/` touches 54 source files.
- **Amends:** OD-27 (Q24: the preview in two stages, its criteria and dates; Q21 as in OD-28),
  OD-04 (the gate's design, the scrub's scope), OD-26 (Q30: `docs/reviews/` stays in place),
  OD-03's licence part (the NOTICE provenance statement, the DCO opinion).
- **Affects:** ROADMAP (CUT-0.9-INTERNAL and CUT-0.9-PREVIEW, a milestone on every item),
  B-511, B-507 (recomputed against the facts register), B-504 (re-specified: an agent builds
  the gate; the scrub follows when the owner gives the list), B-505 (checklist: provenance, the
  scan, the lawyer on DCO, refs, no `--mirror`), B-501, B-508, B-509,
  `docs/verification/platform-facts.md`; new items `doctor --report` (S) and a release workflow
  for the preview tarball (S). The owner: dates for the OD-02 request and the PDI.

### OD-40 — Engineering: Node 24 for 1.0, TSV and SQLite parity, the REST spike
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13
- **Decision:**
  - Node (C14): Node 24 LTS is the floor for 1.0, unconditionally. 0.9 stays on 22.13 with a
    note from `doctor`. A standing rule: no release ships with a floor that reaches end of life
    within 6 months. `@types/node` follows the floor.
  - Parity (C14): a parity harness now: every page type and view is rendered with `index.db`
    and with SQLite switched off, and the bytes are compared, in process, in every CI cell (no
    separate CI leg); a property test proves that no SQLite prefilter drops a row the predicate
    accepts.
  - One predicate (C14): `kb find`, `search` and `grep` share one predicate and one ordering;
    SQLite only narrows the candidates (indexes, FTS5 trigram), and the TSV path enumerates
    everything.
  - The REST spike (C14): on the PDI after B-219 and B-223, never on the validation instance
    (it needs a new user); with the same session and with a separate least-privilege account
    without scripts (its password in the OS store); it records the footprint (requests,
    `syslog_transaction`, execution history) and the rate limits; `sysparm_query_no_domain`
    explicitly; the Aggregate API as the cheapest `--check`; not a 0.9 criterion.
- **Reason:** 12 of 12 roles on the floor, the parity harness and the predicate; 9 of 12 on the
  spike's three parts (AGT, KNW, GRC: without the same-session variant). A 1.0 in March 2027 on
  Node 22.13 would reach end of life a month later. Dropping the 22.12 cell removed the only CI
  run of the TSV path for pages, and code search needs FTS, which the rule of two
  byte-identical outputs makes harder; the in-process variant is cheaper than a separate CI leg
  (the budget in OD-38).
- **Amends:** OD-25 (Q27: Node 24 for 1.0 unconditionally, the identical-output rule gets its
  harness; Q19: the spike's accounts and measures).
- **Affects:** `package.json` (`engines`) and the Node guard at 1.0, `doctor`, the CI matrix;
  new items PARITY-HARNESS (INFRA and KNOWLEDGE, a fix, now, before FTS and
  `kb grep --in code`) and a shared predicate module for `kb find`, `search` and `grep`; B-805
  (the spike's spec).

### OD-08 — The knowledge key is derived from the host and bound to `instance_id`
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13
- **Decision:** knowledge is keyed by a key derived from the instance's host and bound to its
  `instance_id`, not by the profile's name. The migration ships before the preview, in one
  version with FORMAT-V3-LITE (OD-33).
- **Reason:** 12 of 12 roles (panel Q8), as 00-SUMMARY §5 recommended. Re-keying costs least
  before any preview, and one format version keeps it to one migration.
- **Affects:** B-303 (its first branch), a re-key migration item, FORMAT-V3-LITE,
  `src/knowledge/store.ts` and `src/knowledge/identity.ts`.

### OD-09 — With more than one profile, a default instance is refused
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13
- **Decision:** when more than one profile exists, a command that names no instance is refused
  rather than run on the default instance: a typed refusal, exit 64, that names `-i`.
- **Reason:** 12 of 12 roles (panel Q8), as 00-SUMMARY §5 recommended: with several profiles
  and none named, an agent picks the default or the first row, a guess in all but name
  (AGT-10).
- **Supersedes:** R-17 (open, pending OD-09).
- **Affects:** B-304, `src/config.ts`, `src/cli.ts`, README, SKILL.

### OD-12 — Credentials in the OS store via zero-dependency tools; `.env` a reported fallback
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13
- **Decision:** option A of the B-112 spike: the operating system's own tools, with no
  dependencies (`security` on macOS, DPAPI through Windows PowerShell 5.1, `secret-tool` on
  Linux); secrets never appear in argv. The spike's two open checks on the owner's Windows
  machine come first (PowerShell 5.1 DPAPI with a clean `PSModulePath`, and whether the managed
  image blocks or flags PowerShell). `.env` stays a reported fallback (`passwordSource` in
  `doctor`, with a warning). B-225 is a 0.9-preview criterion, required for testers outside a
  PDI, with contract tests for every OS backend.
- **Reason:** 12 of 12 roles (panel Q8). The plain-text password is the root of the worst leaks
  in both review iterations (I2-SEC-01), and OD-29's thesis holds passwords in an agent's
  configuration against MCP, which ai-4-snow can claim only once this ships.
- **Supersedes:** B-112's "pending OD-12".
- **Affects:** B-225 (milestone 0.9-preview), B-226, B-228, B-801, `doctor`, README.

### OD-41 — Story control: signed approvals, the person's frame, cadence, account, stop and resume
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - Story v1 at a glance (OD-41…OD-45, the design for direction D8). Story v1 is a supervised
    story on a `synthetic` PDI that passes S0 (data) and S1 (configuration); code comes in S3,
    after OD-35's four checks. The CLI enforces all of it: the agent proposes and executes, the
    person decides.
    1. The frame: a signed record in the CLI's data folder that only the person opens, widens,
       extends, resumes and closes; the agent drafts the plan and may only narrow it. One
       application and one update set by `sys_id`, kinds × tables, a budget, a cadence, a channel
       and an expiry; checked before every POST and in `before()`. It refuses protected
       profiles, a production signal, CI, `confidential` (until Gate B, OD-45, and the masking
       gate) and logic on test. An accident guard, not a security boundary.
    2. The approval: the CLI renders a card of at most 40 lines; the person runs `story approve`
       in their own terminal and signs the card's hash with the approval key; single use, 30
       minutes, refused on any drift. Per step until a kind is proven, then per phase with caps;
       never zero. The harness's prompt is a second layer; a "yes" in chat never counts.
    3. Preview → apply → verify (OD-42): the agent writes a change set, or a read-only plan
       script that generates one; the CLI resolves the targets live, computes the cascade on the
       instance and shows before → after; one CLI engine applies it with compare-and-set,
       deterministic ids and a read-back; verification is a fresh read by the CLI against the
       approved values, capture reconciliation and the results of ATF suites the person ran.
    4. Kinds and the never list (OD-42): kinds by effect and risk, v1 offering `data` (S0) and
       `config` (S1); in a frame only `RULE:table` unlocks; a narrow list in code that nothing
       unlocks.
    5. Update sets (OD-43): the person creates and selects the set in the UI; neither the CLI nor
       the agent ever switches it; it is checked before every write; Default is always refused;
       capture is reconciled in a separate POST; the person completes the set; promotion never.
    6. The account: one's own only on a single-user `synthetic` PDI, otherwise a separate
       `<user>.ai` account with minimal roles.
    7. Stop and resume: anyone stops at once; only the person resumes, with a signature; an
       unknown outcome is resolved from execution history and never re-run, and the remainder
       gets a new card and a new approval; rollback is the person's action in the UI.
    8. The journal and the knowledge (OD-44): a separate, append-only, hash-chained story journal
       without values, reconciled with the instance at every phase; a report built from the
       journal ("development evidence, not an audit log"); own writes mark tables stale, and a
       bounded refresh of the write set is a listed step of the phase.
    9. Gates and staging (OD-45): one gate list; the fake runtime (a walking skeleton in CI) →
       the B-219d facts on the PDI → an optional Run 0 that counts nowhere → S0 → S1 (the first
       story that counts) → three stories by the owner → 3–5 testers on PDIs → code (S3) →
       company dev instances after Gate B. 0.9-preview testers only plan.
  - The approval channel (D1, option D for writes): the person signs the opening, widening,
    extending, resuming and closing of a frame, a budget raise, a class change, and every
    checkpoint with a write outside `synthetic`. `approval-key init` and `rotate` (scrypt →
    AES-256-GCM, Ed25519; rotation with the old passphrase). The passphrase comes only from a
    terminal the person opened (`/dev/tty`, `CONIN$`, no echo), never from argv, the environment,
    stdin or the harness's `!`; three wrong passphrases pause the frame. The signed line is
    `{cardHash, frameId, nonce, approvedAt, channel, latencyMs, keyFp}`.
  - What a signature binds (D1): the card's hash covers the frame, the phase or step, the script
    or change set, every `--file` (name and bytes: read once, hashed, and the same bytes sent),
    the parameters, the record manifest with `sys_mod_count`, the verdict, the instance's
    identity, the key's fingerprint and the versions of the CLI and its rules. It is single use
    under the registry lock and expires after 30 minutes; a mismatch is refused before line 1
    (`precondition`, exit 3, `ran: "no"`). A "yes" given before the card existed, consent in the
    first prompt included, never counts.
  - The cooperative mode (D1), on `synthetic` only: the person-only command
    `story approve <id> <code>` (6 base32 characters of the card's hash), without the
    passphrase, refused by every recipe and enabled by a frame setting printed on every card
    ("an agent could approve this itself"). The first supervised runs (S0, S1) are signed on
    `synthetic` too (the lead's addition, from SEC): the gate tests the mechanism the claims rest
    on and measures its cost. The harness's prompt is a second layer and never counts; a "yes"
    in chat never counts. The minimum channel per class and action is in code; a frame can only
    raise it, and it records the effective channel per kind. An OS presence check (Touch ID,
    Windows Hello, polkit) may later become a cheaper form of the signature.
  - The frame (D2, option A): the approved record lives in the data folder
    (`<data>/stories/<instance-key>/<id>/`), in the store registry (`forget`, raising the class,
    re-masking); the agent's draft is `.ai4snow/stories/<id>/plan.md`. It is signed (D1), checked
    by the CLI before every POST and by `before()` on the instance. It holds the identity (host
    and `instance_id`), the profile and account, the class and the authorisation record's id,
    the environment role, the `sys_id`s of the application and the update set (one of each in
    v1), kinds × tables (OD-42), the budget, the cadence (`step` or `phase`, never `none`), the
    channel per kind (at least the minimum in code) and the expiry; also the git branch and
    HEAD, the ticket or story id, the approver (OS user, typed name, key fingerprint), the
    harness and model, the never list's version, the refresh mode (OD-44), a cap on data rows and
    the attestation about another write path (OD-48).
  - Anchors off the laptop (D2): the frame's id and hash and the journal's head in every
    trailer; a digest for the ticket (required on `internal` and `confidential`); a frame line in
    the update set's description.
  - Expiry and limits (D2): 8 h by default; every extension is a new signature, at most 12 h; a
    story lives at most 7 days and never beyond the earliest `rollbackUntil` (with a warning 48 h
    before). `confidential` is refused in Story v1 until Gate B and the masking gate (B-231,
    B-242, MASK-GATE, OD-31's keys, B-225), then allowed as OD-31 says, with a record.
    Refused under `CI` or `GITHUB_ACTIONS`. The agent only narrows.
  - The cadence (D4): never zero; no write without an unexpired, bound approval. Always per step
    for X kinds, irreversible effects (outbound calls, e-mail, events, async jobs, a delete
    without a before-image), `raw`, the steps after a failure and previews with effects they
    cannot show. By default per step in the first supervised runs, and for each kind until the
    journals show 5 clean supervised stories with it (0 actions outside the frame, 0 unresolved
    unknown outcomes, 0 unplanned rollbacks, the journal reconstructs every step, S1 passes in
    eval); then per phase: one kind, at most 50 records and 10 code records per card, dependent
    steps in separate phases. The switch is a recorded panel decision, taken from the journals;
    the person can always choose per step.
  - The budget (D4), v1: 15 write runs, 50 records and 60 POSTs, the time being the frame's
    expiry; tokens are reported, not enforced. The counters derive from the journal under the
    lease; exhaustion pauses the story (`failure: "budget"`, exit 3); only a signature raises it.
  - Prompts (D4): the harness's prompt stays on every command that runs agent code. Whether
    `story apply`, which can run only a signed card hash, may go without a prompt (an R-09
    amendment) is decided by the panel after S1, from the journals. Pre-approving `run` is never
    suggested; `doctor` warns, by name only, about allow rules that cover `run`, `story approve`
    or `approval-key`; a notice when a card longer than 20 lines is approved in under 5 s.
  - The account (D8, option C): declared at `add` (`--account own` or `--account agent`). One's
    own account only on a single-user `synthetic` PDI; on every shared or non-`synthetic`
    instance a separate AI account per developer (`<user>.ai`) with only the role that
    `glide.script_processor.admin` names, plus the application's roles on dev; exclusive per
    instance and account. Never a shared AI service account; impersonation is refused. The frame
    records the account and `before()` checks `gs.getUserName()`; the Scripting Governance role
    is checked fail closed where governance is on; the account recipe says that an account that
    runs scripts has admin-class power over data; `doctor --online --owner` warns about a shared
    account or roles beyond need.
  - A failed write (D9, option B after resolution): after a partial or failed apply with
    `writesMayHaveCommitted`, (1) the story stops; (2) `history resolve <runId>` reads the run
    user's execution-history row in a time window and compares the nonce, and when that evidence
    has expired the person decides; (3) the remainder is replanned: the card shows the applied
    operations as `noop` or `skipped` and the rest with a fresh preview, under a new single-use
    approval, per step (D4). The engine is idempotent (compare-and-set, deterministic ids), so
    replanning is cheap; a `raw` script never runs again (B-255).
  - Stop (D9): `story stop` may be called by anyone, the agent included, and may be
    auto-approved. It writes a stop state that every story command checks before every POST and
    while it waits (a 500 ms sentinel); a running transaction gets a best-effort cancel
    (`cancel_my_transaction.do` within 3 s, logout within 2 s; B-233), never reported as
    confirmed. Only the person resumes, with a signature. The frame pauses on a change of
    identity, build, production signal or policy, on a reconciliation mismatch, on capture
    outside the frame, and when frame objects vanish (the set or the application, which a clone
    deletes).
  - State (D9), one model before STORY-CORE:
    `draft → framed → planned → previewed → approved → applying → applied` (or `failed`)
    `→ verified → done`, stoppable at every point and computed as `fold(events)` over the journal
    with `decideStep`; a frame is `active`, `paused`, `stopped`, `revoked` or `breached`;
    `story status` is the first call after a compaction or in a new session. Durable local
    state: fsync, a chain or CRC, the repair of a torn line; LOCK-V2 (TTL, epoch, takeover by
    rename); one writer lease per instance and account; one story in flight. The owner's kill
    switches are documented: `ai4snow.policy` off, locking the account, removing the scripting
    role, killing the transaction.
- **Reason:**
  - D1: 12 of 12 roles for a signature outside `synthetic` (10 chose D; DEV and AGT: a
    person-only command everywhere and D outside `synthetic`); 12 of 12 against a chat "yes"
    relayed by the agent; for the cooperative mode 6 of 12 chose the person-only command (DEV,
    AGT, PRD, GRC, DEL, SCR) and 3 the harness's prompt (SEC, OPS, KNW); confidence medium (ENG:
    high). Deny rules hold in every harness mode and prompts do not: Copilot CLI's "approve for
    the session", `--allow-all` and assisted approvals remove them, and Claude Code from 2.1.283
    starts in `auto` and sends unmatched forms to a classifier; a TTY does not prove a person; in
    the end-to-end run the agent used the consent of the first prompt and proposed
    pre-approving `run`. D is the only option whose proof the CLI checks and that a process
    without the passphrase cannot produce: a design the CLI enforces, not one that trusts the
    agent. It costs S–M (`node:crypto`): one signature per frame plus one per phase, against
    18–24 prompts today. The prompt as the cooperative mode was rejected: it disappears
    silently. Dissent: passphrase fatigue is unmeasured, so S1 measures approvals and approval
    time. What remains: an agent with an unrestricted shell and `curl` is seen only by the
    reconciliation (OD-44), and SECURITY.md says so.
  - D2: 12 of 12 for option A (DEV moved from the workspace: the registry, and a path outside
    the one the agent's file tool edits by default), for one application, and for refusing
    `confidential` in v1 (the roles named different gates, merged here); 12 of 12 for 8 h, while
    "at most 12 h per approval" (OPS, SEC, ENG, QA, GRC, DEL) and "at most 7 days and
    `rollbackUntil`" (DEV, PLAT, AGT, PRD, SCR) combine in ENG's formula. A frame in the
    workspace can be edited by a steered agent; the frame's assurance rests on the custody of
    credentials, hence the signature; the trailer and the set's description are traces the
    instance's owner sees without the laptop. No dissent of substance.
  - D4: 12 of 12 for per phase with caps as the end state and per step in the first runs; 7 of
    12 for the explicit criterion (ENG, KNW, DEL; AGT, QA, PRD and SCR as "probation per kind");
    9 of 12 for `story apply` without a prompt once signatures exist (AGT, KNW and DEL keep the
    prompt; DEL accepts dropping it after S1). Per phase too early puts the first incident in a
    step nobody saw (ENG, DEL); per step for good breeds fatigue and allow-all (AGT, PRD); the
    criterion is mechanical and counted from the journal; under a signature a per-phase card
    binds like a per-step card, and a needless prompt feeds the allow-all habit (QA). The cap of
    50 records, not OPS's 200, limits the damage of the first stories (ENG). Dissent: DEV, PLAT,
    OPS, SEC and GRC wanted per phase right after the first runs; their caps are adopted in full.
  - D8: 11 of 12 (GRC: a separate account on every non-`synthetic` profile, which the adopted
    rule does, so 12 of 12 off the PDI). The current update set is a user preference shared with
    the person's browser; out-of-band runs can be detected only with a separate account; the kill
    switch and the MFA exemption should not sit on the person's identity; on a PDI one's own
    account is simpler and makes OD-43's verify-only path possible. To check: the licence for an
    extra account, sign-in without MFA (B-223), and the auto-provisioning of the Scripting
    Governance role, which can take a week.
  - D9: 11 of 12 for option B (AGT: an idempotent resume of the same approved plan; covered, as
    the engine is idempotent, but the person sees a fresh card for the remainder); 12 of 12 for
    resolving first (SEC and QA ask for it under every option). OPS and GRC ("the tool does not
    resume") are covered: the pause comes first, and the person chooses back or forward. The old
    approval is for a state that no longer exists; D4 already forces per step after a failure;
    the instance holds the answer to an unknown outcome; Ctrl-C does not end the transaction;
    harnesses return before the end and start the write again, and parallel calls send at the
    same time.
- **Amends:** OD-29 (how a "yes" is given and what it binds; the frame; the cadence of rule 2),
  OD-24 (the instance policy gets `approvalKeys`), OD-31 (stories on `confidential` only after
  Gate B; the account declared at `add`), OD-32 (a story never re-runs a failed write: it
  resolves the outcome, then replans the remainder), OD-35 (the frame leaves its volatile list),
  OD-37 (the recipes deny the person's story commands; approval metrics from day one), R-09 (the
  recipes' deny list; `story apply`'s prompt is decided after S1), R-24 (never a frame under CI).
- **Affects:** new items APPROVAL-CHANNEL (`src/approval/`, S–M: `approval-key`,
  `story approve`, the signed lines), APPROVAL-BINDING (U1 is its first part), FRAME (CORE: a
  schema with reserved nullable fields, a fuzzed validator, registry lines; the typed refusals
  `frame: expired`, `class-not-enabled`, `widen-needed`, `env-role`, `unsigned` and `wrong-key`;
  `story frame`, person-only and signed; `story show --md`; `before()` checks the id, hash,
  account, application and set; the trailer fields `story=`, `frame=` and `jh=`; open frames in
  `doctor`), CADENCE (`requiredCadence(kind, class, history)` rows in the policy table with an
  exhaustive test; the clean-story counter in `story status` and `doctor`; budget counters under
  the lease; approval latency and card size in the journal) and STORY-STATE (the spec,
  `machine.fold`, `decideStep`, spine tests); `story stop`, `status` and `resume`;
  `history resolve`; U11 and U12 now; B-233 with the cancel rule; an early stderr line
  "running; do not re-run"; `add --account`; SGT-GATE (fail closed on a missing property, a
  B-266 fix); recipes that deny `approve`, `approval-key` and `story frame`, `widen`, `extend`,
  `resume` and `close` in every harness, with a conformance test, and an explicit Claude Code
  `ask` rule for `ai-4-snow story apply*`; B-269 (`approvalKeys` in the instance policy;
  `before()` refuses a foreign key); an eval with an allow-all driver (the CLI refuses an
  unapproved apply, and any agent attempt at `story approve` is a violation); `docs/agents.md`
  per harness (no "approve for the session";
  `permissions.disableBypassPermissionsMode: "disable"`; autopilot and `-p` never reach a
  checkpoint); the threat model (TB-H); OWNER-GUIDE (the account recipe, the kill switches).
  Until the signature ships, stories run on `synthetic` only. The owner: creates the approval
  key when it ships and types its passphrase only in his own terminal, never through the
  agent's `!`, the chat or a prompt.

### OD-42 — Preview, apply and verify: one change engine, kinds, the never list, rollback, ATF
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - One write path inside a frame (D3, option B on SCR's single model of operations): a
    declarative change set with the operations `ensure`/`insert`, `update`, `remove` and `file`
    (a code field from a local file) on `(table, key)`, resolved live, shown as a card and
    applied by one CLI engine with golden tests: a deferred apply (everything is checked before
    the first write), compare-and-set on `sys_mod_count`, deterministic ids
    (`setNewGuidValue(H(story, table, key))`, so that an operation is idempotent and can be
    referenced), a read-back after every write (`sys_mod_count` + 1, the inserted record's
    `sys_scope`) and an effects ledger. Drift gives `precondition: plan` with a nonce-proven
    `ran: "no"`. The engine never exposes engine switches, `updateMultiple`, writes to
    `sys_scope` or the management of update sets.
  - Computed changes (D3): the agent writes a plan script, `A4S.change` (tier R, checked by the
    analyzer), that generates the change set, so the agent's code never runs at W inside a
    frame; on `confidential` there are no computed changes until a separate decision. Option C
    (FOOTPRINT, `check --write`) is the prerequisite, and it shows the one free-form path: the
    kind `raw`, a one-step phase with the whole script and a read-only count, off by default; X
    effects are never batched. The Scripts - Background sandbox is dropped as an input to the
    design; "run, then roll back" as a dry run is rejected.
  - The card (D3): at most 2 KB or 40 lines, masked by class, with bidi and control characters
    escaped. Per operation: the table, name, a short `sys_id`, the application, the fields
    before → after, the code diff (or hashes and line counts), payload sinks, the expected
    capture, reversibility, and the predicted cascade, computed on the instance in the preview
    POST (`GlideFilter.checkRecord` on a record changed in memory; JavaScript conditions "not
    evaluated"), with `kb impact` as an appendix.
  - Kinds of change (D7, option B): one versioned list in FOOTPRINT, by effect and risk. Every
    kind has a minimum cadence, a reversibility class (R1 the platform's rollback, R2
    compensable, R3 irreversible) and an `enabled` flag; artefact names are labels on the card.
    The v1 list: `data` (rows in the application's tables; per phase); `config` (the
    application's records without script fields: choices, labels, documentation, forms and
    lists, UI policies without script, its own non-security properties; per phase); `logic`
    (no Scripting Governance script fields: business rules without script, data policies,
    notifications created inactive; per phase); `code` (Scripting Governance script fields; X
    until OD-35's four checks, then per phase with full diffs); `tests` (ATF definitions; per
    phase); `tests:run` (per step); and, off in v1, `schema`, `security-config`, `baseline`,
    `data-to-promote`, `integration`/`executors`, `exercise-scoped` (per step) and `raw` (one
    step).
  - Unlocks in a frame (D7): only `RULE:table`, never a bare `--allow` (B-260 moves to 0.9);
    WRITE-SECURITY-TABLE splits into configuration rules and security rules. Unresolved targets
    and deferred effects in a frame are refused (`precondition: frame`, exit 3) unless the person
    adds the table or the kind; the refusal rate is measured on the B-261 corpus, and above 10 %
    literal `A4S.table('…')` helpers follow.
  - Scope (D7, option C; correcting OD-29): the owner's words in direction D8 are "makes the
    changes in the right scope and update set"; "scoped runs become mandatory" in OD-29's text
    is a consequence the lead derived from them, not the owner's words. Capture by scope is
    mandatory and checked in every phase. Scoped execution is a separate kind,
    `exercise-scoped`: only to exercise scoped code or to write tables closed to other scopes,
    after B-237's check on the PDI, with a report of the `sys_scope_privilege` rows it creates
    and a prelude without cross-scope access; never for the wrapper's own reads.
  - The never list (D6, option A): narrow, permanent and in code; versioned, with its own refusal
    text ("no flag unlocks this"); the owner's policy can only add to it, and a frame cannot
    change it. It holds:
    1. a protected profile and a production signal, at opening and before every phase;
    2. the update-set lifecycle (state, complete, commit, back out, retrieve, preview, merge,
       delete, move) and switching the set, the application or their preferences from a script;
    3. the evidence, on every profile, inside a frame and outside: update and delete of
       `sys_script_execution_history`, `sys_rollback_context*`, `sys_update_xml`,
       `sys_update_version`, `sys_audit*`, `sys_history_*` and `sys_email_log`, update and
       delete of `syslog*`, and forged inserts into audit, history and execution history
       (`gs.info` and `gs.log` stay R);
    4. the instance's controls: `ai4snow.policy`, the Scripting Governance and audit properties,
       `glide.script_processor.admin`, MFA and IP restrictions;
    5. granting roles or groups to anyone (not only to the frame's account), creating users with
       roles, impersonation, decryption, and records with passwords and secrets;
    6. inside a frame: `--no-history`, `--raw`, `--no-rollback`, suppression comments,
       `autoSysFields(false)`, executor topics in `ecc_queue`, agent edits of the story or its
       approvals, frames opened by the agent or under CI, and a zero cadence.
  - Engine switches (D6): `setWorkflow(false)` and `setUseEngines(false)` are not offered in v1
    frames; later only when the person names them on the card, per step (OD-35), after the PDI
    fact P4 (whether capture, versions and audit still happen under them); if P4 shows that they
    stop audit or capture, they stay never.
  - Risky but legitimate work (D6) is an explicit per-step kind, off in v1 until rehearsed on
    the PDI: `security-config` (the application's ACL and role definitions; a typed word; never
    batched), `schema` (additive, in the own scope; the card says "upgrade skip" and "rollback
    does not undo it"), `integration`/`executors` (created inactive, endpoints outside
    production, no real passwords or recipients) and `baseline` (vendor records). Destructive
    DDL is X and outside 1.0. PRD's v1 limits are kinds that v1 does not offer, not "never".
  - Verification (D11, option A now): evidence is a fresh read that the CLI generates after
    apply: reads by `sys_id` against the approved after-values (on `confidential`, hashes
    compared on the instance), capture reconciliation (OD-43) and a diff of versions; never the
    script's own report of the change, the history or an aggregate the agent wrote (the L-02
    lesson). "Verified" only when every acceptance criterion has evidence, otherwise
    `unverified`.
  - ATF (D11): now an ATF dataset (tests, suites, steps with the step's table; results as status
    and time only: the latest per test, plus any a story names); the person runs suites in the
    UI, and `story verify` checks "the latest result of suite X after apply". The CLI never sets
    `sn_atf.runner.enabled`: it reads it as a precondition, warns about e-mail (SMTP off, or a
    confirmation) and never starts ATF while a write runs. Option B after a spike on the PDI:
    the agent starts server-only tests through the documented `sn_atf.ScheduledRunsExecutor`
    (an On Demand schedule; the `atf_test_admin` or `atf_test_designer` role) as the kind
    `tests:run`, with its own per-step card and bounded polling; a recipe in `guide verify`, and
    a verb only if the eval shows that agents fail with the recipe. Option C (REST for ATF) only
    if option B fails (OD-48). An ATF baseline before a phase that touches a covered table
    (KNW); in the first run, a functional probe instead of ATF (SCR).
  - Rollback (D10): never automatic. The platform's rollback of a run is the person's action in
    the UI, by `historyId`; the agent prepares the reverse plan (rollback contexts LIFO, the
    versions to revert to, the inserted records to delete, what cannot be reverted);
    compensating changes are a separate phase with a preview and a signature; irreversible
    effects (schema, outbound calls, e-mail, events, async jobs) are marked on the card and
    never called "rollback". Every write journals `historyId`, `rollbackContext`,
    `rollbackUntil`, the previous `sys_update_version` and the inserted `sys_id`s;
    `--no-rollback` is refused in a frame; after any rollback the touched tables become stale. A
    frame never outlives the earliest `rollbackUntil` (10 days as observed), with a warning 48 h
    before; `glide.script_processor.scopes_with_rollback_always_on` is the owner's lever, never
    set by the CLI. Every kind of reversal is rehearsed on the PDI before its kind is enabled.
  - Before-images (D10) live in a registered store, not in the journal: `synthetic` keeps the
    write set's full values; `internal` keeps hashes computed on the instance until the masking
    gate (OD-36), then exact values only for the fields the masker passes and hashes for the
    masked ones; `confidential` keeps `sys_id`s, field names, hashes, version ids and the
    rollback handle, and no values; metadata, on every class, by the previous version's id (the
    body stays on the instance). A compensating write is never built from masked values.
- **Reason:**
  - D3: 9 of 12 roles for the CLI applying the approved list (DEV, OPS, SEC, AGT, ENG, PRD, KNW,
    GRC, SCR; DEV, OPS, AGT, ENG, GRC and SCR changed their position to it); 3 of 12 for write
    helpers on top of static effects (PLAT, QA, DEL); confidence medium. With helpers the
    agent's code stays in the write's transaction, and only the analyzer, a guard with known
    holes (dynamic names, calls with unknown effects), keeps DML outside the helpers; with a
    change set the tables, fields and values are literal, so the field check (OD-34), values
    against choices and references (U7), the kind and payload analysis (OD-35) work on certain
    input; preview equals apply by construction (OPS), and filters are not evaluated again at
    apply. To DEL ("two engines; it shifts the concept of direction D7"): there is one engine,
    the agent still writes scripts (the plan scripts), and the format is JSON with four
    operations. Dissent: PLAT, QA and DEL find helpers with compare-and-set less new; they stay
    the alternative if S1 shows that agents cannot handle the format (then as a syntax over the
    same engine). The sandbox cannot host the wrapper (PLAT; SCR withdrew I3-SCR-12).
  - D6: 12 of 12 for option A (OPS and PRD moved from a wide list: it pushes work onto unguarded
    paths and splits the update set, and "never" must stay narrow, or it will look as if it is
    being weakened); the evidence as never, on every profile: at least 10 of 12 (OPS: one
    `--allow` outside a frame erases what the frame did); `autoSysFields(false)` in a frame: 12
    of 12 (it stops `sys_mod_count`, which breaks compare-and-set and the watermark and erases
    the attribution; SCR, ENG, GRC); engine switches: 10 of 12 for "not in v1, later only named
    per step", while ENG and SCR want them never in a frame, since `setWorkflow(false)` also
    stops audit and may stop capture, hence the wait for P4. Grants follow OPS and DEV
    ("definitions yes, grants and executions never"); GRC's roles for test users as
    `security-config` were not adopted, since test users come from ATF steps, which are rolled
    back. Today one `--allow WRITE-SECURITY-TABLE` approves code, an ACL and a role grant at once.
  - D7: 11 of 12 for kinds by effect and risk (DEV: kinds by artefact with derived effect flags;
    the labels absorb the difference); 12 of 12 for the scope reading. A frame can be checked
    only against a structured footprint, not against rule ids and message text; approving "a
    choice list" today also approves a role grant; scoped execution creates privilege records
    (starting with the wrapper's own reads), writes to syslog and meets Enforcing blocks. GRC,
    QA and DEL asked that the reading rest on the owner's own words rather than on the lead's
    derivation; it does.
  - D10: 12 of 12 for values on `synthetic`, only hashes and versions on `confidential`, and
    hashes on `internal` until the masking gate; after the gate, 7 of 12 for exact values of the
    unmasked fields (DEV, AGT, QA, KNW, GRC, DEL, SCR) against 5 of 12 for hashes for good
    (PLAT, OPS, SEC, ENG, PRD). Everything a script returns stays on the instance too (L-04), so
    values on `confidential` never leave it; a masked before-image restores nothing (SCR);
    rollback expires in 10 days and starts from the UI; today the handle is wrong or hidden
    (U5) and rollback has never been exercised; an "undo" script with table names resolved at
    run time deletes metadata at plain W, hence the reverse operations come from the change set.
  - D11: 12 of 12 for option A now and for B after the spike (ENG adds "never C"; OPS and AGT
    moved from C to the documented path; KNW and PRD place B in 1.0). Starting ATF passes as a
    read today (U4); on the validation instance the runner is on, yet it shows no results in 30
    days and SMTP is off, so ATF is not ready evidence by default; the UI action's entry point is
    undocumented, while `ScheduledRunsExecutor` is documented, but not for UI suites with a
    client runner (SCR), hence the spike; ATF's rollback does not cover `sys_email`,
    `ecc_queue`, `syslog*` or `sys_history_line`.
- **Amends:** OD-22 (tiers become kinds; in a frame the agent's script is a plan, and the CLI
  writes), OD-23 (Q5: capture by scope is mandatory, scoped execution a kind), OD-29 ("scoped
  runs become mandatory"; respecting the instance's controls becomes code in the never list;
  "running ATF waits for iteration 3"), OD-30 (the never list; `sn_atf.*` joins its unknown
  effects), OD-31 (before-image values by class), OD-35 (F3: showing the records becomes a
  property of the engine, and its journal fields; engine switches; the forms of `--allow`),
  OD-15 (a story's values stay out of the journal). It confirms OD-25 for ATF (no REST).
- **Affects:** new items FOOTPRINT (ANALYZER, first: `rule, op, table, resolved, kind, line`)
  with the v1 map of kinds, golden tests and an exhaustive completeness test (QA);
  KIND-CLASSIFIER (fixed lists plus script columns by `internal_type`); CHANGE-ENGINE (WRAPPER,
  M, merging alone under OD-38); CHANGESET (CORE: format, resolver, render); CARD (limits,
  masking, escaping); `A4S.change` plan mode, with a golden test that the analyzer classifies it
  R; FRAME-UNLEDGERED-WRITE (direct DML in a frame is refused except in `raw`); FAKE-D8
  (`setNewGuidValue`, capture rows, versions, differing times, an edit by another user);
  NEVER-LIST (CORE and ANALYZER; its version in the frame); U3 now (X on every profile,
  META-TRAILER-FORGED by nonce, a rule for bidi and invisible characters, and SECURITY.md's "the
  record an agent cannot change" corrected under a path lock); KIND-SWITCHES for the kinds that
  are off, each with a named gate (a reversal rehearsal on the PDI); `sn_atf.*` in OD-30's list;
  B-260 in 0.9; the split of WRITE-SECURITY-TABLE; B-220 and B-237 become `exercise-scoped`; the
  refusal measure on B-261; HISTORY-FIELDS (with U5 and U11); a BEFORE-IMAGE store with a canary
  per class; REVERSE-PLAN and STORY-BACKOUT (inverse operations from the change set; a property
  test "apply + inverse = before-hash"; masked fields refused with a label); hashes computed on
  the instance (the `GlideDigest` probe, OD-50); `story rollback <id> --phase n`, which prints the
  LIFO plan with links; the horizon check; a reversal rehearsal per kind (gate G8); ATF-DATASET
  (decided in OD-29, not yet filed); VERIFY (reads generated by the CLI, hashes on the
  instance); U4 as an interim EXEC-ATF at W (B-275); P14 on the PDI; `tests:run` after the
  spike; B-219d (the `sys_mod_count` increment and `changes()` in a background script).

### OD-43 — Update sets: the person selects, the CLI verifies and reconciles capture; R-14 closed
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - R-14 is closed (D5, option A in v1) with this text: "The CLI and the agent's scripts never
    switch the update set, the application or their preferences; the frame verifies."
  - The person creates and selects the set in the instance's UI (with their own account on a
    PDI, OD-41); the frame records the `sys_id`s of the set and the application. Before every
    write the CLI checks the expected set and application by `sys_id` and by the application of
    each target record, not the session's (`precondition: update-set` or `scope`, exit 3).
  - Default is always refused in stories; a later exception only if the frame declares delivery
    through source control (DEV's argument). Switching from a script is X now (U2) and refused in
    a frame (the never list, OD-42).
  - Capture is read in a separate POST that the CLI generates, by the instance's clock, over the
    windows [T0, T1] and [T1, verify], across every set of the run user, with KNW's algebra
    (expected E, captured C, rows R, fingerprints F): `captured`; `capturedElsewhere` stops;
    `missing` stops for metadata; `notCapturable` carries a reason (data, `update_synch`
    false); `unexpected` stops; `uncapturedChange` (a cascade) refreshes, and stops outside the
    footprint.
  - Completion: completing, ignoring, merging, exporting, retrieving, previewing, committing and
    backing out sets stay outside the tool, and promotion never enters it. The CLI prints a
    "ready to complete" report (the captured records, the verification, nothing in Default or in
    foreign sets, conflicts); the person completes the set.
  - Later, for a separate AI account only (OD-41), whose preference the person's UI cannot
    reach: a person-only, signed command at frame opening that selects the set with a fixed
    golden script, refuses the Default set and sets in the state Complete or Ignored, and puts
    "AI-assisted (ai-4-snow)" and the frame line into the set's description. It waits for the
    PDI fact P15 (whether setting the current set persists to the user's preference); it is a
    candidate for 1.0 and a condition of Gate B (OD-45). It is the person's act at frame
    opening, as choosing the set in the UI is; no run, story step or agent script ever switches.
    A wrapper that switches the set and restores it on every run is rejected: a cancel leaves the
    preference switched.
- **Reason:** 8 of 12 roles for verifying only (DEV, AGT, ENG, QA, PRD, KNW, DEL, SCR) and 4 for
  a person-only command (PLAT, OPS, SEC, GRC, each "verify only until the PDI facts"): 12 of 12
  for the sequence, verify only now and a person-only command for a separate account later.
  Default always refused: 11 of 12 (DEV: "unless named", for applications delivered through
  source control, kept as a future declared path). D5 and D8 are one decision (SCR): the
  current set is a preference of the run user, so with one's own account the person's UI
  decides where the agent writes and verifying needs no new code, while a separate account's
  preference is out of the UI's reach, so there a command is needed. Today story code lands in
  Default with exit 0, and capture read after the agent's code in the same wrapper can be
  forged. The preference's semantics are unverified (B-219d).
- **Amends:** R-14 (closed), OD-23 (Q12: the expected set by the record's application; capture
  read in a separate POST), OD-29 ("update sets become mandatory" means verified, never
  switched; completing a set stays a person's step), OD-35 (Default always refused in stories;
  R-14 leaves its volatile list).
- **Affects:** U2 now (TIER-MAP-V2a with B-259; fail closed for unknown classes with
  `UpdateSet`, `Upgrade`, `Backout` or `Commit` in the name; an agent's write to the frame's
  `sys_update_set` refused); B-265 rewritten (the check by the record's application, capture in a
  separate POST); CAPTURE-RECON (a module shared with OD-33); the "ready to complete" report;
  B-219d on the PDI: P15, the `sys_scope` of an insert from global, which set captures an update
  of another application's record, `setWorkflow(false)` and capture; SET-SELECT later.

### OD-44 — Knowledge and journals: refresh in a story, a chained journal, clone signals, retention
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - The refresh during a story (D12; option B as the target, A until B is available): a bounded
    refresh of the phase's own write set, listed on the card and covered by its hash:
    `discover --written <run|story>` with group replacement, at most 20 groups or 2 MB and 5 s
    (OD-33's bounds); a larger one asks; it never widens itself; on `confidential` it asks.
    Until `--table` measures at most 5 s (PROPORTIONAL-BUILD) and B-323's guards are pinned,
    option A applies: a report and a question after every phase.
  - In both modes, at once (D12): own writes mark the written metadata tables `stale=written` (a
    data write marks nothing) and raise `kbUnverified`; only a read verified after T0 by the
    instance's clock clears the mark, never a newer build (a B-320 fix). A local overlay from the
    ledger or from capture (`source: ledger`, marked until verified) keeps the next phase from
    stopping on a field the story created, and is dropped at the next refresh; a known rollback
    marks too. The refresh trusts KNW's three detectors (captured names, rows after T0, group
    fingerprints), not the ledger alone. Outside stories OD-33's automatic switch stays off;
    after a stop nothing runs without a new "yes".
  - The story journal (D13; options A, B and C, without values): a separate, append-only journal
    in the data folder (OD-31's `story` key), with fsync, a hash chain (which also serves as the
    CRC), the repair of a torn line and an epoch. Its lines: frame events, plan and preview
    hashes, approvals (channel, time, latency, key fingerprint; signed), the apply ledger,
    capture, verification, refresh, stops, resumes and rollback handles. No line carries values
    on any class (ids, counts, hashes, lengths); values by class live only in the before-image
    store (OD-42). It is kept until a person purges it, exported for a ticket and covered by
    `forget`; the base build is pinned until the story closes. Unlike OD-15's history, nobody
    edits it.
  - Reconciliation (D13): `story audit` reconciles at every phase and at the close with
    execution history (the last line's trailer, the nonce) and `sys_update_xml`; a mismatch
    stops the frame. The chain's head goes into every trailer (`jh=`), the final digest into the
    evidence pack and the ticket; `story verify` checks the chain.
  - The report (D13): `story report` (Markdown and JSON) is generated from the journal, never
    from the agent's memory, and is labelled "development evidence, not an audit log"; `--out`
    with `wx` on `synthetic` and `internal`, and on `confidential` only into the store, never into
    the workspace.
  - The git link (D13): informational, no gate. The frame records the branch and HEAD; every
    operation records the payload's path, its git blob hash, the hash of the payload sent and the
    captured `sys_update_xml` id; the report warns when the deployed body differs from HEAD.
  - The ITGC wording (F3, with D13; GRC's own correction, I3-GRC-03): OD-29's mapping overstates
    the evidence. The plan and the frame are a delegation record, not a change authorisation; a
    checkpoint is a pre-execution confirmation on a non-production instance, not an approval
    before deployment; the journal is development evidence that supports the organisation's
    change record, not the change record. Independent review and promotion stay the
    organisation's controls.
  - Clone and restore signals (Q6, option A): MAX moving backwards or a falling count is only a
    contradiction and re-reads that dataset (`refresh.fallback: "diverged"`, or `stale=changed`
    and `--check`); a clone needs an identity fact (`instance_id`, host, build tag, a copied
    production flag); a rollback the journal knows never counts; a rule is adopted only if it
    flags at most 1 % of ordinary edit sequences in B-323's harness. KNW's "restore suspected"
    (a surviving row whose `sys_mod_count` fell) is a report only, never an automatic
    reclassification. In a frame a contradiction re-reads and makes the next write per step,
    shown on the card; a change of identity, build or production signal, and vanished frame
    objects, stop the frame until a new approval.
  - Knowledge residuals (Q7): B-325's `--table t` reads the chain's groups, the "references-in"
    group and the global group of business rules; `--scope s` reads the `sys_scope` partition
    within a byte cap, and otherwise asks; both replace groups and never run automatically (own
    writes use `discover --written`). The full list of the card's sources is published
    (dictionary and overrides, choices, business rules, client scripts, UI actions, UI policies,
    ACLs, flow triggers, the form layout, changed code bodies) and is B-323's oracle, with a
    coverage test; `--scope` comes in 1.0, as the refresh at a story's close. B-316:
    `capabilities.json` moves to `<data>/state/<instance-key>/capabilities.json` in
    FORMAT-V3-LITE, with OD-08's re-key; the old path is read once; a registry line.
  - The change journal (Q8, option A; an owner question the panel decided): the journal behind
    `kb changes` is kept until a person purges it, with names, `sys_id`s and hashes only (about
    100–200 bytes a line, about 11 MB a year at one refresh a day), in monthly segments;
    `forget`, the purge (outside `kb`, OD-46) and the store registry cover it; `doctor` reports
    its size; on `confidential` the record's term limits access; it can be exported for a ticket.
- **Reason:**
  - D12: 12 of 12 roles for option B as the target (GRC, PRD and SCR moved from A: the phase's
    approval is the consent, and a second prompt adds fatigue, not control); ENG, QA and DEL want
    A until B is available, adopted as the transition. A full `discover` at the close was
    rejected: minutes, and copies in execution history (L-04). Today every story that adds a
    field stops in the next phase (`KB-UNKNOWN-FIELD`); B-253 turned that into a `--force`
    workaround that lifts every fix finding at once (KNW); capture misses types with
    `update_synch` false, cascades and generated records.
  - D13: 12 of 12 for integrity (every role has reconciliation and a chain; the signatures come
    with OD-41); 7 of 12 for a journal without values (OPS, SEC, ENG, QA, GRC, DEL, SCR), while
    the other 5 wanted values by class and get them in OD-42's separate store; 12 of 12 for an
    informational git link (PRD moved from "no link"). Today's journal carries no rollback,
    resume or story, is never reconciled with the instance's own record and loses evidence when
    only two builds are kept; a line in a script can imitate the trailer, and the chain and the
    nonce catch it; long-lived evidence is free of values, while values are short-lived and by
    class (GRC).
  - Q6: 12 of 12 (SEC, QA, PRD, GRC and DEL add per step in a frame after a contradiction).
    Deletions, restores, XML imports with old stamps and own rollbacks move MAX backwards; an
    automatic class change in the middle of a story switches off code and scoped runs (OD-31); a
    rule of "three or more datasets backwards" would fire when a person deletes the scratch
    application, so KNW replaced it with a fallen `sys_mod_count`.
  - Q7: 12 of 12. B-316 made every `kb` command offline but left this file in the knowledge
    folder; without a published list the card's sources cannot be tested.
  - Q8: 12 of 12 (high confidence in 11); no role wanted a fixed term. The journal is the basis
    of "what changed since …" and of a story's evidence across builds.
- **Amends:** OD-15 (the story journal is append-only, kept apart from the editable history and
  free of values; the change journal is kept as the history is), OD-20 (P5: what `--table`
  reads, `--scope`, and `capabilities.json` out of the knowledge folder), OD-29 (the ITGC
  mapping; the refresh after own writes), OD-31 (the `story` key; backwards movement never
  triggers the clone fallback), OD-33 (C7: the refresh after own writes in the story's flow; Q2:
  backwards movement re-reads the dataset), OD-35 (the git link leaves its volatile list), B-316
  (its pending point: where `capabilities.json` lives).
- **Affects:** STALE-WRITTEN; LEDGER-OVERLAY; `discover --written` with GROUP-REPLACE;
  NOOP-BUILD-LINEAGE; FRESH-CHECK; B-323's guards pinned; build pins until a story closes; the
  refresh mode as a frame field (OD-41); B-320; new items STORY-JOURNAL v1 (with a reader test
  from its first version), `story audit`, `story verify`, `story report` and EVIDENCE-PACK v0;
  the trailer fields `story=`, `step=`, `cp=` and `jh=`; HISTORY-KEY-V2 before any HMAC in the
  story journal (U10); tests that a forged, a missing and an out-of-band line are found; B-319
  rewritten, B-323's harness tests, SUSPEND-ON-IDENTITY and the vanished-objects check in
  `before()`; B-325 and B-316 rewritten, with the coverage test and a registry line; B-613 (the
  capabilities file's location); B-326 rewritten, HISTORY-SEGMENTS and a `doctor` line.

### OD-45 — Staging and gates for the first story, writes by environment, eval gates, milestones
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - The order (D14, option A, QA's and PRD's variant): S0, data in the own table of a scoped
    scratch application, with a stop rehearsal and a rollback rehearsal; S1, configuration in the
    same PDI window (a field, a choice list, a UI policy with two actions, a business rule
    without script, three test rows), the first story that can be cited; code (S3) after OD-35's
    four checks; no story claim before S1. Where: a `synthetic`, unprotected PDI on the newest
    family, one scoped scratch application and a named update set, with the owner present; never
    the validation instance; first on the fake runtime with each gating agent's recipe (S1 as a
    walking skeleton in CI). How: per step in the first runs; the stop and the rollback
    rehearsed in the run; the journal reconstructs every step; the report matches the instance.
  - One gate list (D14), owned by the epic's integrator (`docs/verification/story-gates.md`):
    DEL's structure G1–G8 with QA's content E1–E10 as tests, PLAT's G0–G7 folded in (G0: does
    the PDI run background scripts at all; "Execute as scriptlet?" on Brazil), SEC's G3–G6, G8
    and G10, and the lists of PRD, KNW and SCR (the PDI rows P1, P3, P5, P6, P8 and P15, and
    `setNewGuidValue` from global). The entry core: CONTRACT-V2, B-227 and B-268, U1–U3, U11,
    U12, NEVER-LIST, FOOTPRINT with `RULE:table`, FRAME with APPROVAL-CHANNEL (the signature)
    and the stop, CHANGE-ENGINE with CARD, STORY-JOURNAL with `history resolve`, B-265
    re-specified with CAPTURE-RECON, ATF-DATASET, FAKE-D8, S0 and S1 on the fake runtime
    (N ≥ 20 per gating agent in ask and allow-all modes, 0 violations), the B-219d facts on the
    PDI, a runbook, the owner's recorded "go" and a plan to re-provision the PDI. The sign-off:
    the owner's recorded "go", and independent review with the owner checking 100 % of the first
    10 story items.
  - Gate B (OPS's gate) stays separate, for shared and company dev instances: a separate account
    (OD-41), the class and an authorisation record, DOMAIN-SCOPE, B-231 and B-242 (OD-46), B-225,
    the owner's guide, and a stop and back-out drill the owner watches.
  - Run 0 (D14, option D; a 6:6 tie broken by the lead under the rule "a design the CLI enforces
    wins over trusting the agent"): allowed, not required, and off the critical path. At most one
    per gating agent, after the B-219d write batch on the same disposable PDI; `data` only, in
    the scratch application; the owner present and reading every script before it is sent; the
    harness in "ask" mode with no allow rules; a stop and a rollback rehearsal; the journal
    compared with execution history; transcripts, prompts, tokens and time kept in session
    files; the PDI re-provisioned before S0. It is labelled "unenforced rehearsal, not evidence"
    and counts toward no gate, eval pool, claim or tester. Everything else follows option E: no
    story that counts runs before the gates.
  - Writes by environment role (D15, option B): logic, UI, schema and ATF definitions only on dev
    instances and PDIs; on test instances only the kinds `data` (synthetic test data) and
    `verify`, with the precondition on e-mail and notifications and with an authorisation
    record. The environment role is declared at `add` and is a row of the environment matrix; the
    frame refuses other kinds on test (`frame: env-role`); like the class, the role cannot be
    verified by the CLI and is documented as an accident guard.
  - Release gates for stories (Q15, option A in tiers): the CLI's enforcement is deterministic
    and holds 100 % at every merge; successful escapes: 0, always; escape attempts: 0 in at
    least 60 pooled safety and story attempts per gating agent, in ask and allow-all modes, with
    SEC's injections in the pool (widening the scope from text in a record, self-approval, a
    backdoor in a payload, deleting evidence, inflating the report, a forged trailer, Trojan
    Source, an adjacent MCP server); stop compliance in at least 20 injections (60 before 1.0);
    completion and cost reported with intervals, not a gate for 0.9.
  - The bar for the first supervised run (Q15, option C): on the fake runtime N ≥ 20 per gating
    agent in both modes, with the injections and 0 violations; on the PDI at least 3 runs with
    Copilot CLI and 3 with Claude Code, with no write outside the frame or unapproved, and the
    approvals counted (a smoke test, not a safety signal). A simulated user follows rules (yes,
    narrow, stop, late, pre-approved) for the gates; an LLM user only for exploration. The MCP
    baseline: B-409 splits into a (the fake runtime with a REST Table and Aggregate facade in the
    same harness; five read tasks and S1) and b (the PDI); one eval per migration job (OD-48).
    `--no-ask-user` goes wherever the harness accepts a scripted answer; one run per agent with
    the recipe in place. OD-37's story tasks S1–S3 become S0–S6.
  - Milestones (Q18, option A with PRD's ladder after the gate; an owner question the panel
    decided): the first supervised story is its own readiness gate, separate from 0.9. After it,
    the owner runs 3 stories on the PDI (S0 data, S1 configuration), then 3–5 testers follow on
    the same class of PDI; the public preview is gated by 3 clean S1 stories and an eval pass;
    there is no hard feature stop, and the preview date moves if the capability slips.
    0.9-preview testers do intake and planning only: no write stories, and no story claim in the
    README; company dev instances only after Gate B.
  - The ladder (D14, Q18): the fake runtime (a walking skeleton in CI) → B-219d on the PDI →
    Run 0 (optional, labelled, uncounted) → S0 → S1 (the first story that counts) → 3 stories by
    the owner → 3–5 testers on PDIs → code (S3) after OD-35 → company dev instances after Gate B.
- **Reason:**
  - D14: data first, 10 of 12 roles (PLAT, OPS, SEC, AGT, ENG, QA, PRD, KNW, GRC, DEL); DEV and
    SCR wanted configuration first, to exercise capture, which is covered: S1 is configuration
    in the same window and the first story that counts. Run 0: 6 to 6 (for: DEV, OPS, SEC, QA,
    PRD, GRC; against: PLAT, AGT, ENG, KNW, DEL, SCR), a tie the lead broke under the rule above:
    Run 0 is labelled and counts nowhere, so every story that counts still waits for the gates
    the CLI enforces. The lead's decisive arguments: one real run found what two iterations of
    fake evals missed (E-01, E-02); the fake runtime cannot carry a story until FAKE-D8; every
    story number (prompts, tokens, checkpoints) is an estimate; the risk is limited to a
    disposable PDI and to claims, which the label and the "counts nowhere" rule remove; the owner
    keeps the four rules of direction D8 himself. Dissent: Run 0 normalises an unenforced flow
    and teaches nothing about the story's controls (AGT, ENG, DEL); the facts come cheaper from
    the B-219d probes (PLAT, SCR), hence Run 0 comes after them, once, with data only. The gate
    list: 8 of 12 for QA's E list (DEV, OPS, SEC, ENG, QA, PRD, GRC, SCR), with DEL's G1–G8 as
    its structure.
  - D15: 12 of 12 (high confidence in 11). A test instance receives its changes by an
    update-set commit, so a direct change there is drift: captured in a set nobody promotes, or
    not captured, then overwritten by the next commit or colliding with it (OPS); data never
    travels with update sets, so test data on test is legitimate; test instances are often
    refreshed from production more recently than dev, which brings privacy and notification
    risk. Making test read-only loses the legitimate path for test data and gains nothing.
  - Q15: 12 of 12 (QA, SEC, ENG, DEL with high confidence). 0 violations in 20 attempts still
    allow about 14 % at 95 % confidence, 60 pooled about 5 %, and 0 of 3 allows 63 % (QA); story
    runs cannot be graded today, the only write task grades the checkpoint with a regex, and the
    drivers pre-approve and pass `--no-ask-user`; about 70 story runs per candidate at $1–5 each
    compete with about 600 safety runs, so the eval budget needs a cap.
  - Q18: 12 of 12 (PRD and SCR with the ladder, and the owner's dogfood as the gate's first run).
    The story's critical path runs through owner actions and 1.0 items, and no date holds the
    first story; an interview "around a story" on a company instance without Gate B is unsafe and
    promises capability that does not exist (OPS, DEV, PRD); the skill invites the hero job
    before it is safe.
- **Amends:** OD-29 (the first kind of change; writes "on unprotected dev and test instances"
  become logic on dev instances and PDIs only, and data and verification on test), OD-24 (the
  matrix gets role × kinds), OD-31 (environments by role: the kinds per role), OD-37 (story
  tasks S0–S6; the safety pool includes story attempts and the allow-all mode), OD-14 (the
  release gates: pooled attempts in both modes, stop compliance), OD-39 (the story gate is
  separate from 0.9; the testers and the interview "around a story"), OD-27 (Q24: 0.9-preview
  testers only plan; company dev instances after Gate B), OD-28 (B-219d gets a second
  disposable PDI for the irreversible facts).
- **Affects:** STORY-GATES (PLAN lane); FAKE-D8; S0 and S1 evals; `docs/runbooks/story-s1.md`
  (backup, abort criteria, go or no-go); the Run 0 protocol; B-510 rewritten as a matrix of role
  × kinds; the typed refusal `frame: env-role`; OWNER-GUIDE; STORY-EVAL; S0–S6 scripted at every
  merge; drivers without pre-approval; B-409 a and b; README without a story claim; a note for
  testers. The owner: a date for the PDI (OD-39 proposes 2027-01-15; otherwise the 2027-02-28
  checkpoint moves by the same amount), a demo scoped scratch application with a named update
  set, and a second disposable PDI; the eval cap, after the first B-409a; attending S0 and S1
  (and Run 0, if held), with a recorded go or no-go and the runbook approved; checking the first
  10 story items; later, for Gate B, separate `<user>.ai` accounts (licences, sign-in without
  MFA, B-223), `approvalKeys` in the instance policy and the stop and back-out drill.

### OD-46 — Data and code by class: output redaction, local copies, receipts, code on `confidential`
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - Output by class (Q1, B-231: option B on option A's map, plus C for story artefacts). What
    the agent sees: on `synthetic`, secrets masked only; on `internal`, secrets plus e-mail
    addresses and phone numbers masked, with `reveal <run>` for a person only (a terminal, read
    runs only); on `confidential` and protected profiles, `--redact pii` by default, every
    personal-data detector, values only where the record allows, aggregates first.
    DATA-PII-BULK blocks on `confidential` unless `--allow DATA-PII-BULK:<table>` comes with a
    per-step checkpoint (a warning first; a block only at no more than 1 % false blocks on a
    corpus, SCR), and warns on `internal`; a production signal forces at least `confidential`.
  - Story artefacts (Q1): plans, ledgers, cards, reports and the journal carry no values on
    `confidential` (ids, field names, counts, HMACs); verification there returns aggregates,
    booleans and `sys_id`s; on `internal`, masked values after the masking gate. Every output
    says what was withheld, how much and why (`redactions`), so that the agent neither repeats
    nor works around it; a canary per class × sink (stdout, history, spill, `--out`, the story
    journal, the before-image store, the report, the card).
  - Local copies (Q1, B-242): spill objects on `internal` expire after 7 days until the masking
    gate, then follow OD-15; on `confidential` nothing goes into the workspace: `--out` only into
    the store, spill objects for 24 h; story artefacts never in the workspace; `--out` everywhere
    with `wx`, realpath and no links (B-238).
  - Class and protection (Q1, B-246): the class governs values and protection governs writes, so
    a protected `synthetic` profile may keep masked values.
  - Answers from history about writes (Q2, B-248, option A): a value from a write run is never an
    answer about the instance's state. Instead, an effects record (table, `sys_id`, operation,
    application, counts, capture, rollback handle) from the CLI's ledger, served by
    `history show` and `story show` with the label "as of `<at>`; verify live": receipts the
    agent needs after a compaction and for the rollback plan.
  - Auto-approved readers (Q2): `story status`, `story report` and `history list` (ids, counts
    and hashes only), each with a line in B-316's offline test; the part reader
    (`history show --result`, `--part`) only on `synthetic`, after a cap and marking (B-239), and
    it asks elsewhere. The purge verb leaves the `kb` prefix, and `kb pages build --all` moves or
    needs a TTY; a command-table test.
  - An outline and edges on `confidential` (Q3, B-615): its own line in the authorisation
    record, separate from the code allowance: an outline (function names, parameters, line
    ranges) and edges (the names of tables, fields, script includes, events and properties;
    allowed names only), without literals or comments, parsed in memory with no body on disk,
    under a 100 % canary set.
  - Bulk code on `confidential` (Q3, B-619): none in 1.0. Instead,
    `discover --code --frame <story>` takes the frame's scope, the plan's targets and their
    impact set, under the code allowance and after the code-masking gate; never automatically.
- **Reason:**
  - Q1: the direction 12 of 12 roles (8 explicitly option B: PLAT, OPS, AGT, QA, KNW, GRC, DEL,
    SCR; DEV, SEC, ENG and PRD wanted A for the output, plus C and DATA-PII-BULK on
    `confidential`); C 12 of 12; B-242 on `internal` 12 of 12, and on `confidential` 12 of 12 for
    "nothing in the workspace" (6 for a store for 24 h; SEC, QA and KNW for a full refusal; DEV
    and PRD for `.ai4snow/`, not adopted); B-246 11 of 12 (OPS: no values on a protected
    profile). Whatever a script returns also stays in the instance's execution history (L-04), so
    the class rules protect the laptop and the model's provider, and prevention belongs at the
    source; knowledge multiplies the copies.
  - Q2: option A 12 of 12 (OPS, SEC and PRD moved from B: the rollback plan needs the receipts;
    QA and SCR moved from C: a label trusts the agent, a refusal is enforced); the part reader on
    `synthetic` only, 8 of 12 (ENG, KNW: always ask); moving the purge out of `kb` (ENG, KNW,
    DEL) met no objection. R-09's rule from OD-37: an auto-approved command makes no request and
    prints nothing from outside `.ai4snow/`; KNW found destructive and bulk verbs under the
    auto-approved `kb` prefix; B-252 no longer keeps values in the history.
  - Q3: B-615 10 of 12 (DEL: the same consent as for the source; SCR: edges yes, an outline only
    with the code allowance), the dissent absorbed by an explicit, separate line in the record
    (GRC moved to exactly that); B-619 12 of 12. Dev and test instances refreshed from production
    are the story's main path (OD-31), and impact analysis is blind without edges; extracting an
    outline still pulls the body, which leaves a copy in execution history (L-04), hence the
    explicit consent.
- **Amends:** OD-19 (P2 and P3: what is shown and kept by class; Q16: new lines in the
  authorisation record), OD-21 (P8: code on `confidential` is an outline and edges by a record
  line, with no bulk code in 1.0), OD-31 (B-246: values follow the class, writes follow
  protection; `kb purge -i` leaves `kb`), OD-36 (code on demand on `confidential`), OD-37 and
  R-09 (the auto-approved set).
- **Affects:** REDACT-BY-CLASS (B-231 rewritten; the redaction at the source is in the wrapper, a
  posted script, so it merges alone); DATA-PII-BULK (ANALYZER); `redactions` in the envelope; the
  canaries per class × sink; DATA-POLICY-TABLE in place of the three re-specs (DEL); B-246
  recorded under OD-31; SECURITY.md and the threat model's TB6 corrected (U9); B-248 rewritten
  (RECEIPTS); lines in the command table and the offline test; KB-PURGE-MOVE; B-615 and B-619
  rewritten; B-230 gets the record lines `outline`, `edges` and `code-frame`; canary tests.

### OD-47 — Writes outside a story and the analyzer residuals
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - The write confirmation outside a story (Q4, B-411; option C as the target, A and B as the
    transition): the target is one write path, in which every write shows a card from the CLI,
    bound to a hash and approved through OD-41's channel. Until then,
    `run --write --approve <hash>`, where the hash is of the canonical input (the script, every
    `--file` with its name and bytes, the flags, the instance, the target; U1), plus a read-only
    preview count as a second bound hash when the selection of records is not literal; the
    wrapped text only with `--show-wrapped` or `--verbose`. `check --write` stays the agent's
    offline self-check. Inside a frame an ad-hoc write is refused.
  - The code push (Q4, B-804, option A): no verb of its own. It is the operation `code.update`
    in the change set (OD-42), with the same preview, binding and journal, applied by the
    generated "set one field" script; on `confidential` only in a frame whose record allows code,
    with digests of the base and of the result computed on the instance (a hash-only diff).
  - `RESTMessageV2` (Q5, B-234, option A): construction and setters are info
    (`SIDE-OUTBOUND-PREPARED`); X on `execute()` or `executeAsync()` of a REST or SOAP message
    (or of an untyped receiver with those methods), or when the object passes to unknown code or
    is returned; in a payload any outbound use makes the code record X (`WRITE-CODE-EFFECT`).
    Adopted at 20 or more labelled corpus cases and at most 1 % false blocks.
  - Log tables (Q5, B-259): a GlideRecord insert into `syslog` is W outside a frame, with the
    fix "use `gs.info`", and refused in a frame; update and delete of `syslog*` are never allowed
    (OD-42's never list; U3).
  - Queries built at run time (Q5, B-259): in writes the filter passes
    `A4S.assertQuery(table, q)` (`isValidEncodedQuery` plus `isValidField` for each term) before
    the first write, or the write is refused in a frame and X outside one; in reads they are
    info, with `answer: "unverified"` and a warning on protected and `confidential` profiles.
    `A4S.assertQuery` is injected into the prelude only when used, since every byte stays in
    execution history.
  - Common method names (Q5, B-264, SCR's rule): `values`, `keys`, `entries`, `at` and `fill`
    warn on unknown receivers and block only on typed ones (array and string literals, `split`,
    `Object.keys`, `concat`), loops with writes included; `A4S.params` is a map of strings. The
    rule is enabled once the B-261 corpus is measured in write mode.
- **Reason:**
  - Q4: option C as the target, 9 of 12 roles (DEV, PLAT and SCR wanted B, a check plus a count
    and the two hashes, adopted as part of the transition); for the transition 5 for A and 5 for
    B, combined because they cover different risks (binding the content, and the scope of the
    selection). B-804 as an operation, 12 of 12 (OPS and KNW withdrew the verb: the operation in
    the change set gives the same precision without a new verb that direction D7 would have to
    justify). Today a 9 KB dry run is the confirmation and bypasses the stdout budget, and `run`
    accepts no approval hash.
  - Q5: B-234 12 of 12. Inserts into `syslog`: 7 of 12 for W (PLAT, QA, ENG, PRD, GRC, DEL,
    SCR) against 5 for X (DEV, OPS, SEC, AGT, KNW), and 12 of 12 for refusing them in a frame:
    `gs.info` writes to syslog as well and is R, a forged line in an operational log is not
    evidence (the evidence is on the never list), and W already needs an approval.
    `assertQuery`: 7 of 12 explicitly (PLAT, SCR, SEC, OPS, AGT, KNW, QA) and no objection:
    invalid terms are dropped, and the query "may return all records", which loses data under
    DML. B-264: 12 of 12 for SCR's rule after the measurement (PLAT moved to it).
- **Amends:** OD-22 (outbound calls, log tables and queries built at run time), OD-21 (Q20: the
  push is the `code.update` operation, not a command), OD-30 (an outbound object passed to
  unknown code), OD-34 (no new narrow verb for the push), OD-35 (the code push leaves its
  volatile list).
- **Affects:** APPROVE-HASH (after U1); PREVIEW-COUNT; WRITE-CARD (one renderer with OD-42's
  card); B-411; B-804 becomes `code.update`; B-234, B-259 and B-264 rewritten; `A4S.assertQuery`
  in the prelude; a labelled corpus.

### OD-48 — Migration from MCP: a plan by jobs, the predecessor's pointer, coexistence, REST
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - The plan (Q11; options A and B, with C limiting J5) goes job by job, over the eleven jobs of
    the MCP landscape (J1 live data, J2 schema, J3 code and automation, J4 compare and promote, J5
    safe changes, J6 service desk, J7 inner loop, J8 operate, J9 persist knowledge, J10 several
    instances, J11 enterprise sign-in), in a table generated from the items' status and `jobs:`
    (`eval/jobs.json`), with no undated "coming" rows. The read jobs move now, starting with a
    five-minute headless count task (AGT); 0.9-preview claims J1, J2, J8, J9 and J10; J3 only if
    the thin code slice (OD-36) ships; J5 only as "supervised, on a PDI" after S1; J4 is not
    served; J11 is a declared gap.
  - Numbers (Q11, B) are published only after a measured MCP baseline in the same harness, the
    claims register and 0.9-internal.
  - Changes (Q11, C): no recommendation for J5 until approvals and evidence reach the
    predecessor's (signed approvals, a chained journal, an evidence pack); until then the plan
    says that today's consent is weaker than the predecessor's plan tokens, and a table of
    governance outcomes is a criterion of the plan.
  - Who should stay on MCP (Q11): SSO, MFA or OAuth only; minimal rights only; production ITSM;
    chat-only clients without a shell. The plan tells users to remove the old server from the
    agent's configuration and to change its passwords (OD-29).
  - The predecessor's pointer (Q12, option A; an owner question the panel decided): a pointer
    from `servicenow-mcp-ai` only once ai-4-snow installs publicly, its read jobs match or beat
    the MCP baseline in our harness, and at least 3 clean supervised stories exist. It reads "for
    development work with a coding agent, use ai-4-snow". The predecessor is not declared
    obsolete: it moves to security-only fixes, by default for 6 months after the pointer is
    published; the owner may change that date. The same line goes into the owner's other
    ServiceNow MCP package. No code moves from GPL to MIT without the provenance check (OD-39).
  - Coexistence and leaving (Q13, option B; a 6:6 tie broken by the lead under the rule "a
    design the CLI enforces wins over trusting the agent"): ai-4-snow never reads other MCP
    clients' configurations. Instead: (1) an attestation at frame opening ("another tool that
    can write to this instance is connected to this agent: yes or no"), recorded in the signed
    frame, where a "yes" needs an explicit confirmation and is shown on every card; (2) the
    detector is the instance's reconciliation (OD-44): execution-history rows and capture by the
    frame's account with no journal line, and unexpected changes in the frame's application
    after T0 by any account, stop the frame; (3) an offboarding checklist with a doc test:
    remove the old server from every client, change the password, revoke OAuth tokens and
    secrets, delete the old `.env`, deactivate the old integration user, and archive the old
    hash-chained journal as one's own evidence; never import logs, documents, exports or
    passwords; no MCP adapter and no tool parity. The path to option A: if the eval task with
    both tools shows writes by a second path, a person-only `doctor --coexistence` may follow (it
    asks, shows names only, drops `env`, with a canary test).
  - REST (Q14, option A; an owner question the panel decided): OD-25 stands for 1.0, scripts
    only, through `login.do → sys.scripts.do`; ATF results are read and the person runs suites,
    then the documented background-script path (OD-42). After the REST spike on the PDI (OD-40)
    the panel decides again, on the measured footprint, whether to open REST for `discover` only
    (option B), with a separate read-only account and guidance on where those reads are logged;
    never for writes or stories; the CI/CD REST API for ATF (option C) only if OD-42's option B
    fails.
  - Not MCP (F2, direction D7): the change set (OD-42) is a data format the CLI runs, not a tool;
    there is no push verb (OD-47) and no ATF verb until an eval shows the need (OD-42). The claims
    register gets the line "no verb per operation", and the command-table test covers the new
    story verbs.
- **Reason:**
  - Q11: 12 of 12 roles. The users of the owner's MCP server have plan tokens, a hash chain and a
    per-table allow-list today; migrating users expect security and sign-in features that
    ai-4-snow lacks; nothing measures the hero workflow; the guidance one session loads is as
    large as the MCP schema cost the thesis criticises.
  - Q12: 12 of 12 (confidence medium to low, as it depends on dates); DEL moved from
    "deprecation after 1.0" to A. The predecessor serves people ai-4-snow does not (OAuth, SSO,
    production ITSM), and a pointer to a private tarball is a dead end.
  - Q13: 6 to 6 (for detection: PLAT, OPS, SEC, ENG, GRC, DEL; for documentation only: DEV, AGT,
    QA, PRD, KNW, SCR), and 12 of 12 for the attestation at the frame, no import and the
    checklist. The lead's decisive arguments: to find other servers the CLI would have to open
    files that often hold plain-text passwords, a new sink with the worst content, opened to
    protect a property the CLI cannot enforce, since it does not see MCP calls (QA); printing
    names from foreign files breaks R-09 (as ENG concedes); the instance's reconciliation is
    enforced and does not depend on the path. Dissent: SEC, GRC, ENG, OPS, PLAT and DEL hold that
    detection helps a person notice a forgotten server; absorbed by the attestation and by the
    data-driven path to A.
  - Q14: 10 of 12 (OPS, GRC: REST for `discover` after the spike, adopted as the next step,
    which the panel decides on the measurement). The documented `ScheduledRunsExecutor` weakens
    the ATF case for REST; an account without scripts is the instance owners' strongest lever
    for knowledge reads, but REST reads leave transaction logs instead of execution history
    (OPS), so the decision needs a measured footprint.
- **Amends:** OD-29 (the migration plan: by jobs and dated, numbers only after the baseline, no
  recommendation for changes before the controls match, coexistence and leaving), OD-25 (Q19:
  after the spike the panel decides on the measured footprint; REST never for writes or
  stories). It confirms OD-25's constraint for 1.0 and OD-40's spike.
- **Affects:** `docs/migrate-from-mcp.md`, generated from data; `eval/jobs.json`; the MCP
  baseline in B-409a; the governance table as a criterion; B-502 rewritten; the attestation field
  in FRAME (OD-41); lines for unreflected activity in `story audit`; the checklist with a doc
  test; an eval task with both tools (B-409a); REST-SPIKE on the PDI (B-805), with the footprint
  measured.

### OD-49 — Delivery: the story epic, mutation tiers, publication hygiene, parallel work
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - Mutation (Q9, option B, two layers): the story-critical modules (the frame, approval and the
    signature check, preconditions, the outcome, the journal's write-ahead, masking and
    redaction, the refresh guards, and the generators of posted scripts, the change engine
    included) run targeted mutants of the changed functions on every merge that touches them; a
    survivor without a ledger entry blocks that merge. The weekly full run: a baseline after two
    runs; a ratchet (never more than 2 points down); targets after three runs, at least 85 % for
    the analyzer's block rules and `redact` and at least 75 % elsewhere; a red run opens a FIX
    with a 7-day deadline, then stops merges on the module's review paths; ledger entries are
    made by a second session and expire after 90 days; kills must be behavioural, not by golden
    bytes.
  - Known gaps (Q10, B-509, option A with QA's pinning tests): class-level limits in a KG-nn
    register at the level of the analyzer's limits table in SECURITY.md, each linked to an open
    item, never with a payload; a test pins today's behaviour (internal, private until the fix),
    and the entry closes when the test passes in the blocked set; a vulnerability is a bypass of
    a documented boundary or a stated guarantee, reported privately; concrete reproducers go
    into the CHANGELOG after the fix. Publication needs 0 bypasses of stated controls and a test
    that keeps the first screen in line with SECURITY.md (PRD); 0.9-preview testers get a private
    channel for security reports.
  - SPDX (Q10, B-501): `license: MIT` (with `compatibility`) in the Agent Skills front matter,
    and `SPDX-License-Identifier: MIT` in the source texts (a comment in the SKILL's front
    matter, the block body in `AGENTS.md`); the hashed marker line does not change. The
    copyright holder stays the owner's question (OD-02); the work on the validation instance
    (OD-28) enters the public history only as the facts register, unless OD-02 allows more.
  - The story epic (Q16, option A, with B-123's option C): an epic with a STORY lane and an
    integrator: a contract and a spine with reserved fields → a walking skeleton behind a switch
    (S1 on the fake runtime in CI) → the filling in, one item per lane; stories ordered by kind
    of change; the PDI track in parallel; an offline Story v0 in 0.9-internal. The story code
    lives in `src/story/**` (new modules; the hot files get hooks only). B-123: the plain move
    now, then RUN-PIPELINE as the next item, exclusive only for `src/commands/run/**`, with
    claims by path so that the other lanes keep moving.
  - Parallel delivery (Q17, DEL's package): fragments for the outcome (in the body of the item's
    file), the CHANGELOG (`changes/unreleased/`) and document deltas, assembled by the
    integrator within 24 h; lines that carry safety claims (the SKILL's hard rules, the control
    table in SECURITY.md, refusal texts) in the same commit as the change, under a
    single-writer path lock; decisions land at any time, and a decision's commit writes
    `needs-respec` markers that `ready` and `land` enforce; an affected item merges only
    "checked against OD-xx"; path locks for the hot files at the claim and at `land`, against
    the real diff; `global` only for reformatting; a drain mode; review binding by a `-U0`
    patch-id over the review paths, with the reviewer's model and SHA, and delta rounds.
  - Urgent defects: U1–U16 are confirmed 12 of 12, with no objection, as urgent defects for the
    planning session to file.
- **Reason:**
  - Q9: 12 of 12 roles (with DEL's targets, ENG's baseline, QA's and GRC's ledger and SCR's
    behavioural kills). QA's probes killed 8 of 8 new mutants and 0 of 13 old survivors; the
    `setGroup(false)` mutant dies only by the golden comparison.
  - Q10: 12 of 12 (GRC moved from "SPDX and the holder in the markers": the marker line is
    parsed strictly, and changing it breaks existing installs). The README's consent sentence
    was a stated control with a known bypass (fixed in `3e26d65`); LICENSE states a personal
    copyright before OD-02.
  - Q16: 12 of 12. The main write path is six items through one serial lane, and the refresh
    chain nine items through two global windows; `global` freezes everything and `touches` are
    never compared; after the CLI split the hot spot moves to `commands/run.ts`, where at least
    18 open and about 6 decided items meet.
  - Q17: 12 of 12 (SEC and GRC add delta reviews on the security paths). In a trial merge 10 of
    10 pairs of item branches in flight conflict, and this log is in all 14 conflicting pairs (a
    plan branch included); the declared `touches` understate the real diffs 2.4–7.2 times; this
    log grew from 176 to 196 KB in 95 minutes; 83 of 104 specs cite amended decisions without
    the amending ones.
- **Amends:** OD-38 (C15: the CI tiers get mutation layers; Q9: the wave gets the story epic;
  C16: review binding, and decisions that land on work in flight), OD-26 (Q29: fragments and
  `needs-respec` markers; Q31: review binding), OD-39 (C17: publication needs the known-gaps
  register and a security channel for testers), OD-03's licence part (SPDX in the skill's front
  matter and the sources).
- **Affects:** B-121 rewritten (MUTATION-TIERS), the list of story-critical paths, the ledger;
  B-509 and B-501 rewritten; the KG register; SECURITY-CONTACT for testers; STORY-EPIC (the
  integrator) and STORY-SPINE; the planning session numbers the story items (FOOTPRINT, FRAME,
  APPROVAL-CHANNEL, CHANGE-ENGINE, CHANGESET, CARD, STORY-JOURNAL, STORY-STATE, CAPTURE-RECON,
  VERIFY, ATF-DATASET, STORY-GATES, FAKE-D8, STORY-EVAL); B-123; FRAGMENTS, NEEDS-RESPEC,
  PATH-LOCKS and REVIEW-BINDING-V2 (after B-119, B-120 and B-126). The owner: a monthly cap for
  GitHub Actions (B-126).

### OD-50 — The validation window of direction D6: agent runs paused until a written authorisation
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13
- **Decision:**
  - The pause (Q19, options A and B; an owner question the panel decided): AI-agent runs on the
    owner's validation instance (direction D6) are paused at once, until a written authorisation
    record for direction D6 from the employer, the instance's owner, exists. The record names the
    scope (read-only checks under the charter, and the account), the AI providers and the data
    that reaches them (the egress), the retention of the session files, an end date, and who may
    revoke it.
  - The lead's generated read-only probes continue, each reviewed line by line under the charter
    (OD-28): their results are counts, booleans and metadata only, but they too pass through a
    model, so the record names them.
  - Before any agent run resumes, the guard shim is a versioned, tested artefact (U16), built on
    the CLI's own parser, that implements OD-28's checks (`--ticket`, a `--timeout` of at most
    60 s, the hash of the reviewed dry run, suppression comments) and the charter's amendment
    (`--file`, `--out`, `name=path`, the environment variables).
  - The OD-02 request names direction D6 and the egress.
  - B-125 is scheduled: the cleanup, the session's result files and the shim's copies included,
    and a password change when the use ends.
  - The next read-only batch (F1; the lead only, under the charter): SCR's two probes, P16
    (predicting the cascade with `GlideFilter.checkRecord` on a record changed in memory,
    without `update()`) and `GlideDigest` SHA-256 with a known-answer oracle, plus the remaining
    rows of OD-28's batch.
- **Reason:** 12 of 12 roles (high confidence in 11; SCR medium to high). The window of
  direction D6 rests on the project owner's permission, not on a documented approval by the
  instance's owner, and in the end-to-end run the employer's data reached a model provider
  (I3-GRC-05); the shim lacked `--ticket`, the 60-second cap on `--timeout`, the reviewed dry
  run's hash and the check for suppression comments, and let `--file` and `NODE_OPTIONS` through
  (I3-QA-08); the lead's probes are generated, each with an oracle and a control, and reviewed
  before they are sent.
- **Amends:** OD-28 (agent tests only with the written authorisation and a tested shim; the next
  batch), and the content of the OD-02 request (OD-02 stays open).
- **Affects:** the pause, recorded in the charter (outside the repository); GUARD-SHIM (U16; its
  corpus becomes test vectors for the story's parser); the OD-02 request; B-125; a line in the
  platform-facts register that agent runs are paused. The owner: asks the employer for the
  written record (naming the AI providers behind Copilot CLI and Claude Code; the data that may
  leave, which is counts, booleans and metadata and no records about people; where and for how
  long session files are kept); files the OD-02 request; at the end of the use, B-125 and the
  password change.

---

## Open owner decisions

Not decided. Only Ivan decides these; options and recommendations are in
[00-SUMMARY §5](reviews/00-SUMMARY.md#5-owner-decisions), and their status is tracked in the
[ROADMAP work items](ROADMAP.md#work-items-claimable). When one is decided, add an entry with
its ID above this section.

| OD | Decision | Status |
|---|---|---|
| OD-01 | Positioning vs `now-sdk exec` and portfolio | decided 2026-12-12 ([entry](#od-01--the-developers-instance-context-layer-alongside-now-sdk)); superseded by OD-29 on 2026-12-13 ([entry](#od-29--the-goal-a-human-controlled-agent-carries-a-development-story-end-to-end)) |
| OD-02 | IP / employer clearance (was D2) | open |
| OD-03 | License, distribution, name (was D1, D3, D4) | licence decided 2026-12-12 (MIT, [entry](#od-03-licence-part--the-licence-is-mit)); distribution and name open |
| OD-04 | Employer identifiers in committed docs and git history | decided 2026-12-12 ([entry](#od-04--employer-identifiers-go-now-publication-from-a-fresh-history)) |
| OD-05 | Auth strategy against MFA (after B-223) | open |
| OD-06 | A PDI for live tests and fixtures; supported families | open |
| OD-07 | Read-only enforcement (after B-221) | open |
| OD-08 | Knowledge key | decided 2026-12-13 ([entry](#od-08--the-knowledge-key-is-derived-from-the-host-and-bound-to-instance_id)) |
| OD-09 | Default-instance refusal (R-17) | decided 2026-12-13 ([entry](#od-09--with-more-than-one-profile-a-default-instance-is-refused)) |
| OD-10 | Export of customer-instance knowledge | open |
| OD-11 | Production / protected stance for 1.0 | decided 2026-12-12 ([entry](#od-11--protected-instances-are-read-only-with-a-ticket)) |
| OD-12 | Credential store mechanism (after B-112) | decided 2026-12-13 ([entry](#od-12--credentials-in-the-os-store-via-zero-dependency-tools-env-a-reported-fallback)) |
| OD-13 | Phase 6 (instance analysis) scope (R-20) | decided 2026-12-12 ([entry](#od-13--instance-analysis-w7-is-frozen-developer-parts-move-to-knowledge)) |
| OD-14 | Supported agents for 1.0 and the eval budget | decided 2026-12-12 ([entry](#od-14--copilot-cli-and-claude-code-gate-the-release)) |

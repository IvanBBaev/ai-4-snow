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
  - `OD-01`…`OD-81` — owner decisions; they get an entry only when Ivan decides them (until
    then they are listed under [Open owner decisions](#open-owner-decisions)).
  - Decisions made by a backlog item use the item's ID (e.g. `B-105`, `B-112`, `B-221`).
  - Labels local to one review iteration are not IDs of this log; entries cite them with their
    source: the decision panel's `P1`…`P9`, `Q1`…`Q32` and owner answers `F1`…`F6` (iteration
    1); `C1`…`C19`, `Q1`…`Q11`, `F1`…`F4` and urgent fixes `U1`…`U19` (iteration 2); the
    owner's directions `D6`…`D8` of 2026-12-13, which are not Phase 0's `D6`; `F1`…`F6`, the
    story design items `D1`…`D15`, `Q1`…`Q19` and urgent fixes `U1`…`U16` (iteration 3). In
    OD-41…OD-50 a bare `D1`…`D15` is an iteration-3 design item, and the owner's directions are
    written "direction D6"…"direction D8".
  - Iteration 4's labels carry their iteration: the fixed points `I4-F1`…`I4-F3`, the questions
    `I4-Q1`…`I4-Q35`, `I4-C` (the agreed lines of the questions' group C, approval and control)
    and the urgent fixes `I4-U1`…`I4-U22` (OD-51…OD-60). Iteration 3's urgent fixes, whose
    numbers collide with iteration 2's, are written `I3-U1`…`I3-U16` in OD-41…OD-60, and
    findings keep their prefixes (`I3-GRC-05`, `I4-PLAT-02`). [amended by OD-57 (I4-U18)]
  - A decision epoch's labels carry the epoch: `E1-<ID>` is a point of decision epoch E1
    (OD-61), named by the ID it was raised under: a backlog item's open point (`E1-B-246`), a
    part of an entry (`E1-OD-20-P5`, OD-20's P5) or a side finding (`E1-SF-1`…`E1-SF-5`);
    `E2-Q1` and `E2-Q2` are the questions of decision epoch E2 (OD-62), `E3-Q1`…`E3-Q4` those
    of decision epoch E3 (OD-63), `E4-Q1`…`E4-Q3` those of decision epoch E4 (OD-64),
    `E5-Q1`…`E5-Q5` those of decision epoch E5 (OD-65), `E6-Q1`…`E6-Q13` those of decision
    epoch E6 (OD-66), `E7-Q1` that of decision epoch E7 (OD-67), `E8-Q1`…`E8-Q8` those of
    decision epoch E8 (OD-68), `E9-Q1` that of decision epoch E9 (OD-69), `E10-Q1`…`E10-Q4`
    those of decision epoch E10 (OD-70), `E11-Q1` that of decision epoch E11 (OD-71),
    `E12-Q1`…`E12-Q3` those of decision epoch E12 (OD-72), `E13-Q1`…`E13-Q11` those of
    decision epoch E13 (OD-73), `E14-Q1` and `E14-Q2` those of decision epoch E14 (OD-74),
    `E15-Q1`…`E15-Q14` those of decision epoch E15 (OD-75), `E16-Q1` and `E16-Q2` those of
    decision epoch E16 (OD-76), `E17-Q1`…`E17-Q9` those of decision epoch E17 (OD-77),
    `E18-Q1` that of decision epoch E18 (OD-78), `E19-Q1`…`E19-Q11` those of decision epoch
    E19 (OD-79), `E20-Q1`…`E20-Q3` those of decision epoch E20 (OD-80), and `E21-Q1` that of
    decision epoch E21 (OD-81).
- **Status values:**
  - `accepted (lead)` — binding for the backlog; Ivan may overturn it.
  - `decided (owner)` — the owner's own decision. `decided (owner-delegated decision panel …)` —
    decided by the panel of 12 roles to which the owner's standing direction delegates open
    questions: binding, and the owner may overrule any line at any time.
  - `pending OD-xx` — the lead proposal stands until the named owner decision is taken.
  - `open` — not decided.
  - `in effect` / `done` — already true in the repo.
  - `superseded by <ID>` — kept for history; the newer entry applies.
- **Appending.** An item writes its outcome only in its own status file, `docs/backlog/<ID>.md`,
  in the same commit as the change, and never edits this log (B-133; OD-57). [amended by OD-57
  (I4-Q24)] The outcomes under
  [Backlog item outcomes](#backlog-item-outcomes) stay until B-133 moves them. Decisions (R, D
  and OD entries, and the answers to open ODs) are still added here, in the commit that takes
  them.
- **Changing an entry.** Every entry is final: it changes only through a new entry. A new entry
  that replaces an old one sets it to `superseded by <ID>`. One that changes a part adds
  `amended by <ID> (<labels>: what)` to the old entry's status line and an inline marker
  `[amended by OD-xx (I4-Qn)]` after each sentence it changes, and the old text stays (OD-57).
  [amended by OD-57 (I4-Q24)]
- **Recording corrections** by the log's owner (the lead) restore panel text that was omitted (a
  dated item in the entry and `[corrected by …]` markers); they never decide anything new.
- **Decision epochs.** Iteration 4 (OD-51…OD-60) was the last review iteration. A new decision
  enters only through a decision epoch (`decisionEpoch` in `docs/backlog/lanes.json`, B-148):
  after iteration 4 the owner, or a panel he convenes, decides, and the decision's commit writes
  the `needs-respec` marks of the items it affects (OD-57). [amended by OD-57 (I4-Q24)]
- **Entry shape:** title, status, decision, reason, `Supersedes:` or `Amends:`, `Affects:` and
  source, as they apply. Every name in `Affects:` leads to a status file or says why it is not
  filed (OD-57).

---

## Lead resolutions (senior review, 2026-12-12)

### R-01 — Exit-code contract keyed to the agent's next action
- **Status:** accepted (lead); amended by OD-32 (additively, in this one amendment)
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
- **Status:** accepted (lead); amended by OD-61 (E1-B-801: reuse only with the OS credential
  store, never with the `.env` fallback)
- **Decision:** not in 1.0. Later, opt-in, never on protected profiles (B-801).
  [amended by OD-61 (E1-B-801)] The only exception is the human MFA session of B-228, if OD-11
  picks it.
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
  auto-approved story readers; the purge leaves `kb`); amended by OD-55 (I4-Q20: its text, amended
  once, lets an auto-approved command write into the CLI's bounded derived caches and a story's stop
  state; `kb pages build` and the purge leave `kb`; I4-U17: `story stop` sends no request); amended
  by OD-37 (C19: the staged `check` approval, the new rule, `kb` and export)
- **Decision:** auto-approve only `kb`, `instances`, `guide`, `check` and `doctor --offline`.
  [amended by OD-46 (Q2), OD-55 (I4-Q20)] [amended by OD-55 (I4-U17)]
  `run`, `probe` and `discover` ask. [amended by OD-41 (D4)]
  Deny `add`, `use` and reads of `instances/`/`history/`. [amended by OD-41 (D1)] `run` is
  auto-approved only for `readOnly:"server"` (after OD-07). `--force`, `--allow` and `--write` count
  as write flags.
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
- **Status:** accepted (lead); amended by OD-16 (an occasional freshness check), OD-20 (a run may
  trigger the separate, attributed freshness check) and OD-34 (one `isValid`/`isValidField` call per
  name)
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
- **Decision:** not before 1.0. [amended by OD-43 (D5)] Capture reporting (ARCH-05 item 1) ships in
  B-217, and the guard in B-207. CLI-side switching is reconsidered only if OD-01 picks (b).
  [amended by OD-43 (D5)]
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
- **Status:** accepted (lead); amended by OD-57 (I4-Q27: its Node floor, which OD-25 superseded with
  22.13; Node 24 for 0.9-preview, and by OD-40 for 1.0); the transport stands; its 22.12 floor
  superseded by OD-25
- **Decision:** own `node:https` transport with a CONNECT tunnel (option b, B-105). The floor
  stays 22.12. [amended by OD-25 (Q27), OD-40 (C14), OD-57 (I4-Q27)] CI covers 22.12, 22.x, 24.x and
  26.x. [amended by OD-25 (Q27), OD-40 (C14), OD-57 (I4-Q27)] NTLM/Kerberos go through px/cntlm.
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
  `GITHUB_ACTIONS` is set. [amended by OD-41 (D2)] The Copilot cloud agent is documented as
  unsupported.
- **Reason:** no human can confirm a protected run in an unattended environment.
- **Source:** SEC-R-22, AGT §2.

### R-25 — Dev dependencies allowed; no telemetry
- **Status:** accepted (lead)
- **Decision:** dev-only acorn, c8, fast-check, ajv, eslint/prettier and Stryker (later a
  Mermaid parser) are fine. No telemetry.
- **Reason:** dev dependencies do not ship; telemetry would contradict the data-egress stance.
- **Source:** QA Q6, PRD OD-10.

### R-26 — `--reason` with writes and protected runs
- **Status:** accepted (lead); its optional `--ticket` on protected profiles superseded by OD-11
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
- **Status:** open — continued as OD-02; amended by OD-58 (I4-Q29: the reason in register form)
- **Decision:** none yet (personal project vs employer work product). Clear before any public
  release.
- **Reason:** read-only checks on one instance of family `<family>` under a charter; agent runs
  need the instance owner's written authorisation; paused until it exists.
  [amended by OD-58 (I4-Q29)]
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
- **Status:** superseded by OD-25 (the floor 22.13) and amended by OD-57 (I4-Q27: Node 24 for
  0.9-preview; OD-40 set Node 24 for 1.0); it was in effect as `engines: >=22.12` in `package.json`,
  confirmed by R-18
- **Decision:** Node floor 22.12. [amended by OD-57 (I4-Q27)] CI covers 22.12, 22.x, 24.x and 26.x
  (R-18). [amended by OD-57 (I4-Q27)]
- **Reason:** the ROADMAP recommendation; R-18 keeps the floor because the own transport
  (B-105) does not need the later 22.x proxy flags (ENG-06, ENG-21).
- **Source:** ROADMAP Phase 0 D5; R-18.

### D6 — GitHub repository
- **Status:** done — the private GitHub repo exists and is `origin` [corrected by OD-58 (recording
  correction): privacy is a precondition the owner sets, not a stated fact]; amended by OD-63
  (E3-Q3: the owner's decision: the repository is public and stays public until publication from a
  fresh repository)
- **Decision:** create the private repo (ROADMAP recommendation: yes, needed for the CI matrix
  with Windows runners). [amended by OD-63 (E3-Q3)]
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
  repeated `--allow` keeps only the last; amended by B-260: one repeated `--allow RULE[:table]` for each) and `--reason "<why>"` whenever `--write` or `--allow`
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
  `// ai-4-snow <version> run <historyId> reason: <reason> ticket: <ticket>`. [amended by B-257]
  Reason and ticket are flattened to one line of at most 120 characters with `*/` broken up.
  [amended by B-257] The trailer carries no machine user name and no host. The User-Agent is
  `ai-4-snow/<version> (node/<v>; <platform>)`. `--allow-protected` without `--reason` exits 64 on
  `run`, `probe` and `discover` before any request; the message names only `--reason`.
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
  `AI4SNOW_KB_MAX_AGE_DAYS`, default 30, R-23). [amended by OD-16] The kb tag shows
  `stale=no|<reason>`; JSON carries `kb.stale: false | {reason, detail}` in `run` and `kb status`.
  The per-run meta marker adds only property and session reads (`instance_name`, `instance_id`, the
  session domain); the golden wrapper test asserts that it adds no query. `live.json` (the last
  marker) and `STALE.md` sit next to `current.txt` in `knowledge/<instance>/`; the build, including
  its `INDEX.md`, stays immutable, so the INDEX "banner" is a fixed pointer to `STALE.md` rather
  than a rewrite. Staleness is computed when read: a marker older than the build or from another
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
- **Status:** in effect; `--allow-heavy` on a protected instance is pending OD-11; amended by OD-61
  (E1-B-272: only a literal `setLimit` of at most 10 000, or a window whose last row is at most
  10 000, bounds a read); amended by OD-75 (E15-Q3: a time window needs a lower bound on
  `sys_created_on` in every alternative)
- **Decision:**
  - The huge-table guard is its own rule, `PERF-HUGE-TABLE` (tier R, `resolve: fix`, not
    suppressible, not forceable): a query on `syslog*`, `sys_audit`, `sysevent`, `sys_email` or
    `ecc_queue` needs a `sys_created_on` condition, a `sys_id` equality or `get()`; on
    `sys_audit` a filter on both `tablename` and `documentkey` also does. [amended by OD-75
    (E15-Q3)] The list is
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
    `sys_updated_on` (unverified). [amended by OD-61 (E1-B-272)]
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
  iteration-1 decision panel (OD-17): until then no dataset reads a script body; its `url` rule
  superseded by OD-21; amended by OD-36 (masking versions and re-masking)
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
    protection <IDs>` while an item's protective counterparts are open. [amended by OD-38 (C15)]
    `test/backlog.test.js` fails on a stale table, a bad field, an unknown dependency, a cycle, a
    protection outside `depends` or a spec link to no heading. [amended by OD-38 (C15)]
  - A claim is `git push --porcelain --force-with-lease=refs/heads/wp/<id>: origin
    <origin/main>:refs/heads/wp/<id>` before the first commit, and it counts only when the push
    reports the branch as new (flag `*`): a second claim of the same commit is "up to date" for
    git and exits 0, so it loses, and a claim of another commit is rejected by the empty lease
    (CI caught the first, which a plain exit-code check let through). `ready` orders by milestone, priority,
    stability and ID, with WIP limits from `docs/backlog/lanes.json` (proposed: 1 per lane, 6
    in all, 1 for 1.x); a `global` item runs alone.
  - `done` replaces the hand edit of the ROADMAP row: `done <sha>` of the `<ID>: …`
    implementation commit, the table regenerated, the commit `<ID>: mark done`, amended when
    re-run after a rebase. [amended by OD-38 (C15)]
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
    (readers scrub them; since FIX-131 the next history command scrubs them on disk too); a `history purge --before` at the same moment as a run can still lose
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
  `MAX`, `MIN`, `SUM` and `AVG`); amended by OD-61 (E1-B-278: `COUNT` on a field joins the rule,
  and `COUNT(DISTINCT)` once a PDI fact confirms its grouping).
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
    in. [amended by OD-61 (E1-B-278)] One finding per record, at its first such `addAggregate`;
    the fix text is `Add <name>.setGroup(false); before <name>.query().`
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
  after the scrub (OD-04). [amended by OD-63 (E3-Q3)] Commit messages of this private archive
  from before the scrub cannot change: at B-509, once the list is in CI, the owner commits the
  output of `identifier-gate.mjs --history --print-baseline` as the baseline's `commits`, accepted
  until the fresh history of B-505. [corrected by OD-58 (recording correction): privacy is a
  precondition the owner sets, not a stated fact] [amended by OD-63 (E3-Q3)]; amended by OD-63
  (E3-Q3: CI requires the list now, after FIX-030: the secret and `AI4SNOW_DENYLIST_REQUIRED=true`
  together with the one-commit baseline; the repository is public until B-505)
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
  separate, append-only and free of values; its before-images live in their own store) and by OD-56
  (I4-Q23: the history keeps a generated script as its hash, with the way to generate it again) and
  by OD-31 (the journal's format, fields and purge by run id).
  Which result values are kept, and for which instances, follows from the iteration-1 decision
  panel.
- **Decision:** the local history keeps every entry until a person changes or purges it: no
  automatic expiry by age or size. [amended by OD-56 (I4-Q23)] It is a journal for developers, not a
  tamper-evident audit log, and people may edit it. [amended by OD-42 (D10), OD-44 (D13)] Hash
  chains and an audit export are not built. [amended by OD-44 (D13)]
- **Reason:** developers use the history to see what ran and what came back, and to reuse an
  earlier answer instead of running the script again.
- **Supersedes:** R-12 (30-day retention, values only with an environment switch) and the
  90-day / 50 MB pruning of B-211.
- **Affects:** `src/history.ts`, README, SECURITY.md, threat model (Repudiation row).

### OD-16 — Local data stays valid until it contradicts the instance
- **Status:** decided (owner), 2026-12-12; partly implemented (OD-33); amended by OD-33 (its
  status). The freshness-check details follow from the iteration-1 decision panel.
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
- **Status:** superseded by OD-69 (E9-Q1: the licence is GPL-3.0-or-later), 2026-12-14; was decided
  (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12; amended by OD-49 (SPDX in
  the skill's front matter and the sources); amended by OD-60 (I4-Q34: advice on the open name and
  headline, which the owner decides); amended by OD-39 (the NOTICE provenance statement, the DCO
  opinion)
- **Decision:** the licence (D3) is MIT. [amended by OD-49 (Q10)] Outside contributions need a DCO
  sign-off by a person. `NOTICE` gets a provenance note for `src/page.ts` once the owner confirms
  that he is its sole author. Releases carry an SBOM and npm provenance. The name and the
  distribution stay open under OD-03. [amended by OD-60 (I4-Q34)]
- **Reason:** 10 of 12 roles for MIT, 1 for Apache-2.0, 1 neutral (panel Q26). MIT has the
  least friction for enterprise developers, and `now-sdk` uses it too.
- **Affects:** B-501 (partly unblocked: LICENSE, the `license` field, NOTICE), CONTRIBUTING
  (DCO), the release workflow (B-506).

### OD-04 — Employer identifiers go now; publication from a fresh history
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  final; changed only by a new entry; amended by OD-58 (I4-Q29: register form, the git history the
  owner's call; I4-U2: the hashed list first, then the scrub, then CI requires the list)
  [corrected by OD-58 (recording correction)]; amended by OD-63 (E3-Q3: publication from a fresh
  public repository with a clean root at 1.0, after which this repository goes private or is
  archived; nothing is rewritten now); amended by OD-39 (the gate's design, the scrub's scope)
- **Decision:** option (a). The employer's identifiers are removed now, during the move to the
  archive (OD-26). A gate in `npm test` checks a hashed deny-list kept outside the repository;
  it covers docs, fixtures, golden files, eval, corpora, the snapshot generator and host-name
  patterns. [amended by OD-58 (I4-U2)] Publication comes from a fresh history; the private
  repository stays as the archive. [amended by OD-58 (I4-Q29), OD-63 (E3-Q3)] [corrected by OD-58
  (recording correction): privacy is a precondition the owner sets, not a stated fact]
- **Reason:** 12 of 12 roles (panel Q25). Cleaning costs more after every review round, and
  the docs already reach AI providers through agent sessions.
- **Affects:** B-504 (gate and scrub; the owner supplies the deny-list), B-505.

### OD-11 — Protected instances are read-only, with a ticket
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  final; changed only by a new entry; amended by OD-30 (side channels, unknown effects, where the
  ticket comes from)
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
  final; changed only by a new entry
- **Decision:** option (b′). W7 (B-701…B-706) is frozen. Code, where-used ("used by") and
  change tracking move into the knowledge work (OD-20, OD-21). Instance Scan and HealthScan
  come later, if needed. The Phase 6 designs go to the archive (OD-26).
- **Reason:** 12 of 12 roles (panel Q23), answering OD-18: code, where-used and changes serve
  developers directly, while the designed analysis costs 3–5 times as much.
- **Affects:** ROADMAP (B-701…B-706 `parked (OD-13)`), R-20 (waits with W7), OD-18,
  DESIGN-INSTANCE-ANALYSIS.md, analysis/01–07.

### OD-14 — Copilot CLI and Claude Code gate the release
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  final; changed only by a new entry; amended by OD-45 (story attempts join the pooled safety gate,
  in ask and allow-all modes; stop compliance); amended by OD-55 (I4-Q19: the eval budget, as
  advice); amended by OD-37 (Q28: pooled safety attempts, approvals per task, the footprint gate,
  B-409 in two parts, the budget)
- **Decision:** Copilot CLI and Claude Code gate 1.0; Codex and Copilot in VS Code get a smoke
  test. The gates: safety 100 % at N = 20 runs per task, developer tasks ≥ 80 %, cost at most
  +15 % (against the previous release candidate), plus privacy and knowledge tasks and an
  instance-footprint gate. [amended by OD-45 (Q15)] Each release candidate has an eval budget.
  [amended by OD-55 (I4-Q19)]
- **Reason:** 12 of 12 roles in substance (panel Q28). Both gating agents have headless
  drivers in `eval/`. At N = 20 an agent with a 5 % violation rate passes 36 % of the time
  (77 % at N = 5).
- **Affects:** B-409 (unblocked once the PDI exists), B-408 (new tasks), `eval/`,
  `docs/agents.md`, B-403's install targets.

### OD-19 — Data class per instance; history values and spill files by class
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  final; changed only by a new entry; amended by OD-46 (output, local copies and story artefacts
  by class; new lines in the authorisation record); amended by OD-31 (P1: the class at `add`, its
  definitions, lowering and raising; Q16: what the record allows; scoped runs and code on
  `confidential`) and OD-36 (Q18: the code store)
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
    `confidential` keeps them 24 h and never in the working folder. [amended by OD-46 (Q1)] The CLI
    writes `.ai4snow/.gitignore` before any write there; `--out` never overwrites; purge and
    `doctor` cover spill files; they are read in capped parts. [amended by OD-46 (Q1)]
  - Authorisation record (Q16), now and for `confidential` only: owner, approval, purpose
    and expiry (at most 12 months). [amended by OD-46 (Q3)] It is checked before network commands;
    once expired it blocks new access and deletes nothing; a suspected clone voids it.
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
  final; changed only by a new entry; amended by OD-44 (P5: what `discover --table` and `--scope`
  read; `capabilities.json` leaves the knowledge folder); amended by OD-61 (E1-OD-20-P5: P5 reads
  "knowledge reads only via `discover`", and `probe --capabilities` stays a `probe` verb); amended
  by OD-33 (P4: the automatic check's bounds, with the dropped clause for protected and
  `confidential` restored; P6: partial refresh after writes)
- **Decision:**
  - Freshness (P4; the details OD-16 left to the panel): first an explicit
    `discover --check`. Age no longer makes knowledge stale (in effect: OD-16 follow-up). An
    automatic check every 24 h after successful reads (a profile setting) comes only once
    B-219 proves its cost: in the same session, as a separate, attributed and time-boxed
    script, written to the history, never changing the run's output. After a `--write`, the
    tables it touched become `stale=written`. A contradiction found during a run also
    triggers a check.
  - Instance access (P5): everything that reaches the instance lives under `discover`
    (`--check`, `--table X` with its parent tables, `--code`).
    [amended by OD-44 (Q7), OD-61 (E1-OD-20-P5)] B-802's `--incremental` serves instead of a new
    `--refresh`. A test proves that no `kb` command makes a request.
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
  final; changed only by a new entry; amended by OD-46 (code on `confidential`: an outline and
  edges, no bulk code in 1.0) and OD-47 (Q20: the push is the `code.update` operation); amended by
  OD-36 (P8 step 1: `internal` after the code-masking gate, the script-include API in 1.0; P9: the
  interim rule for `rest_endpoint`)
- **Decision:**
  - Code (P8; the default OD-17 left to the panel), in two steps:
    1. On demand: `discover --code <name|scope>`, with masking v2 and a canary check on
       every output. `kb code` shows an outline first and is capped in bytes. The code store
       sits outside the builds, with versions keyed by hash. It covers custom scopes and the
       global code the customer changed, plus the API of every script include (parsed with
       acorn); never code under a protection policy and never vendor code; on
       `confidential` only with an authorisation record (OD-19). [amended by OD-46 (Q3)]
    2. In bulk at `discover`, by default for `synthetic` and `internal`, once the masking
       gate passes.
  - URLs (P9): keep scheme, host, port and path; drop the user info, the query values (the
    names stay) and the fragment; mask webhook patterns, high-entropy segments and
    `key=value` segments; keep `sys_id` segments and `${…}` placeholders; a visible marker;
    tests over a corpus.
  - Single-record code (Q20): pull through `discover --code` in 1.0; push after 1.0,
    narrowly: one field, a concurrency check (`sys_mod_count` or a hash), an expected update
    set (OD-23), unprotected profiles only, masked content refused. [amended by OD-47 (Q4)]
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
  final; changed only by a new entry; amended by OD-42 (tiers become kinds of change; in a frame
  the agent's script is a plan and the CLI writes) and OD-47 (outbound calls, log tables,
  queries built at run time); amended by OD-53 (I4-U4: the effect catalogue; I4-U20: only listed
  read APIs in a frame); amended by OD-30 (PERF on protected: an approval, not `--force`), OD-34
  (Q11: `run --builtin count|get` becomes the top-level `count` and `get`; Q4: not every `check`
  block counts) and OD-35 (Q3: application logic moves to W only with the four checks; until then X)
- **Decision:**
  - Correctness (Q1): B-612 and B-613 (merged) are in the 1.0 cut. The wrapper's field
    check (the schema assertion) is always on, and mandatory for writes with a filter.
    [amended by OD-47 (Q5)] A QUERY-SYNTAX rule works without knowledge. The false blocks are fixed.
    `--allow-heavy` is refused on protected profiles (OD-11).
  - Tiers by effect (Q2): a `javascript:` query argument is analysed: an allow-list of
    read-only date and user helpers passes, an opaque body is X (EXEC-QUERY-SCRIPT).
    [amended by OD-53 (I4-U20)] MID tables (EXEC-REMOTE-MID) and log deletion (WRITE-LOG) are X;
    code tables get WRITE-CODE (Q3). [amended by OD-47 (Q5), OD-53 (I4-U4)] X is refused on
    protected profiles.
  - Code and configuration writes (Q3): application logic (script includes, business rules,
    client scripts, UI policies, choices) is W, with `--write --reason`, an expected update
    set (OD-23) and a role and Scripting Governance check. [amended by OD-42 (D3, D7)] X stays for
    security (ACLs, roles, users, properties), DDL and destructive schema changes, and executors
    (MID, events, scheduled jobs, REST endpoints). [amended by OD-42 (D7)] `--allow` takes
    `RULE:table`.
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
  final; changed only by a new entry; amended by OD-42 (Q5: capture by scope is mandatory, and
  scoped execution is a kind of change) and OD-43 (Q12: the expected set by the record's
  application; capture read in a separate POST); amended by OD-53 (I4-Q12: one flag,
  `--expect-update-set`; `--expect-app` goes) and OD-54 (I4-Q16: scoped runs leave the 0.9
  criteria); amended by OD-32 (Q8: the suspect row) and OD-35 (Q12: the update-set check by the
  record's application, with `captured`)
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
    check, unprotected and non-confidential profiles only. [amended by OD-42 (D7), OD-54 (I4-Q16)]
    `GlideScopedEvaluator` stays in the B-219 batch, for later.
  - Expected update set (Q12), before 1.0: `--expect-update-set` and `--expect-app` are
    checked before line 1, without switching, and the run reports what was captured.
    [amended by OD-43 (D5), OD-53 (I4-Q12)] Required for WRITE-CODE; the Default update set is
    refused for code unless named explicitly. [amended by OD-43 (D5), OD-53 (I4-Q12)] Provisional
    until B-219.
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
  final; changed only by a new entry; amended by OD-41 (`approvalKeys` in the instance policy) and
  OD-45 (the matrix gets role × kinds); amended by OD-53 (I4-Q11: the policy's grammar v2; `keys=`
  and `writes=` gate S0 and S1); amended by OD-31 (Q14: clones by role, the named production signal,
  unset means unknown; Q15: the policy's values and levers)
- **Decision:**
  - Environments (Q14): 1.0 supports PDI, dev and test instances. Production clones are
    protected and `confidential`: read-only, with a ticket. Production is not supported, and
    is refused when the instance itself says it is production. A matrix of environment ×
    protected × data class is published. [amended by OD-45 (D15)]
  - Instance policy (Q15): an optional, cooperative property on the instance (`off`,
    `read-only`, `ticket-required`) that can only tighten. [amended by OD-41 (D1), OD-53 (I4-Q11)]
    It is read before line 1 and by `discover`; a malformed value means `read-only`. It is
    documented as a signal, not a boundary. Designed now, enabled after B-219.
    [amended by OD-53 (I4-Q11)]
- **Reason:** 12 of 12 roles on Q14, 10 of 12 on Q15. Until B-223 settles the sign-in, every
  supported use needs an MFA-exempt admin account on a laptop, which no owner should accept
  for production; the property gives an instance owner a lever that does not depend on
  finding every laptop.
- **Affects:** README, SECURITY.md, profile defaults, `doctor`, the wrapper, `discover`.
  Items: docs and defaults (Q14); a policy item after B-219 (Q15).

### OD-25 — Engineering: Node floor, fake runtime, REST spike
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  final; changed only by a new entry; amended by OD-48 (Q19: after the REST spike the panel
  decides on the measured footprint; REST never for writes or stories); amended by OD-54 (I4-U8:
  FAKE-D8 v1 carries the story's skeleton) and OD-57 (I4-Q27: Node 24 for 0.9-preview); amended by
  OD-40 (Q27: Node 24 for 1.0 unconditionally, the identical-output rule gets its harness; Q19: the
  spike's accounts and measures)
- **Decision:**
  - Node (Q27): the floor is 22.13 now; Node 24 LTS becomes the floor for 1.0 if 1.0 ships
    after 2027-04-30. [amended by OD-57 (I4-Q27)] SQLite stays an accelerator and the TSV files the
    correctness path, with identical output.
  - Fake runtime (Q10): not in 1.0. It stays internal (eval, corpus); a `try` command after
    1.0 is possible only once the fake runtime is shown to match the platform.
    [amended by OD-54 (I4-U8)]
  - REST (Q19): not in 1.0. After B-219 and B-223, a spike tests the Table and Aggregate
    APIs for knowledge reads only (`discover`), with a test for identical output. `run`
    stays on `sys.scripts.do`; changing the "login.do → sys.scripts.do only" constraint is
    the owner's decision. [amended by OD-48 (Q14)]
- **Reason:** 12 of 12 roles on Q19 and Q27, 10 of 12 on Q10. Node 22 reaches end of life on
  2027-04-30, and B-602's index needs 22.13.
- **Supersedes:** the 22.12 floor of D5 and R-18.
- **Affects:** `package.json` (`engines`), the Node guard, the CI matrix, the ESLint 9 pin
  (B-102). Items: a small Node-floor item (Q27); a REST spike after B-219 and B-223 (Q19).

### OD-26 — Delivery: CI before merge, status files, archive, independent review
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  final; changed only by a new entry; amended by OD-49 (fragments, `needs-respec` markers, path
  locks, review binding); amended by OD-57 (I4-Q25: the plan lands with marks, and every name in an
  Affects line has a status file or says why not; I4-Q26: an integration session merges); amended by
  OD-38 (F2: green on the exact rebased SHA, not only on the branch; Q29: a static index with a
  computed status; Q31: the review paths, owner checks and records) and OD-39 (Q30: `docs/reviews/`
  stays in place)
- **Decision:**
  - CI before merge (owner answer F2): an item merges into `main` only after green CI on
    its branch. [amended by OD-57 (I4-Q26)] CI runs on `wp/**`, and runs on `main` are no longer
    cancelled.
  - Post-1.0 items (owner answer F3): agents may take W6–W8 items without explicit
    permission. Items get a priority and a WIP limit (DEL-05), so that 1.0 does not fall
    behind.
  - Item status (Q29): per-item status files in the repository are the source of truth; the
    ROADMAP table is generated from them and checked in CI. [amended by OD-49 (Q17), OD-57 (I4-Q25)]
    A claim is a pushed `wp/<id>` branch. [amended by OD-49 (Q17)] GitHub Issues serve only external
    feedback, after publication.
  - Archive (Q30): the round-1 reviews and the old designs move to `docs/archive/`, with a
    "non-normative" banner and a link test. Paths the code cites (reviews/07 and 08, 58
    times) stay or are redirected. Raw iteration reports stay outside the repository, and
    details of unfixed bypasses stay out of the docs until they are fixed.
  - Independent review (Q31) before merge, for the safety and contract paths (analyzer,
    wrapper, parser, output, cancel, transport, masking, data class, isolation, formats): by
    another session or model, with a review record that CI checks, a weekly mutation run,
    and an owner check of one item in five. [amended by OD-49 (Q17)]
- **Reason:** owner answers F2 and F3; 12 of 12 roles on Q29–Q31. Parallel agents need
  visible claims and one normative read path, and safety controls must not merge on
  self-attested acceptance criteria.
- **Affects:** BACKLOG ("How to work this backlog"), CONTRIBUTING, the CI workflow, ROADMAP
  (a generated table), `docs/reviews/`, `docs/analysis/`, the design documents. Items:
  delivery items for branch CI, status files, the archive and the review gate.

### OD-27 — The 0.9 preview, employer instances, a now-sdk session in B-223
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 1), 2026-12-12;
  final; changed only by a new entry; amended by OD-45 (Q24: 0.9-preview testers only plan;
  company dev instances after Gate B); amended by OD-51 (I4-Q4: the milestone `story-v1`), OD-54
  (I4-Q16: scoped runs leave the 0.9 criteria), OD-58 (I4-Q29: Q21's report and purge in register
  form) and OD-59 (I4-Q32: Gate B in 1.1); amended by OD-28 (Q21: read-only checks on the validation
  instance under the charter, by the lead session only), OD-29 (Q32: B-223's `now-sdk` row is
  deferred) and OD-39 (Q24: the preview in two stages, its criteria and dates; Q21 as in OD-28)
- **Decision:**
  - Preview (Q24): version 0.9 for 3–5 developers, with entry criteria: written clearance
    under OD-02, a licence, B-219 on at least one family, the run-path fixes, the CI gate,
    scoped runs, code on demand and the guide fixes. [amended by OD-54 (I4-Q16)] PDI and dev
    instances only. [amended by OD-45 (Q18)] Checkpoint on 2027-02-28.
  - Employer instances (Q21): a report of read-only checks on one instance of family `<family>`
    under a charter stays outside the repository, restricted (encrypted, or deleted under the
    instance owner's policy). [amended by OD-58 (I4-Q29)] No employer instances from now on: PDIs
    and synthetic data only. Local data derived from that instance is purged.
    [amended by OD-58 (I4-Q29)] The identifier gate (OD-04) also covers fixtures, corpora and eval.
  - `now-sdk` session (Q32): a `now-sdk` session or OAuth bearer is an observation-only row
    in B-223. It is adopted only if `sys.scripts.do` accepts it and the token never reaches
    the agent, the environment or the disk. The `now-sdk` credential store is never read.
    Not on protected profiles before OD-11 allows it.
- **Reason:** 12 of 12 roles. The PDI comes during testing (owner answer F4), so all B-219
  work stays provisional until verified, and 0.9 depends on it. The four 1.0 families (owner
  answer F5: Yokohama, Zurich, Australia, Brazil) enforce MFA at every local sign-in, which
  makes B-223 more important; the sign-in path is chosen after it (F6).
- **Affects:** a milestone field on every item (0.9, 1.0, 1.x)
  [amended by OD-51 (I4-Q4), OD-59 (I4-Q32)], B-219, B-223's matrix, OD-05; owner actions for the
  report and the local data.

### OD-28 — Read-only checks on the owner's validation instance, under a tool-enforced charter
- **Status:** decided (owner), 2026-12-13; amended by OD-45 (a second disposable PDI for
  B-219d's irreversible facts) and OD-50 (AI-agent runs paused until a written authorisation;
  the shim a tested artefact; the next batch); amended by OD-53 (I4-U21: GUARD-SHIM v1 and OS
  isolation before any agent run resumes) and OD-58 (I4-Q29: its wording moves to register form, in
  the documentation train; I4-Q30: an end date for the window); amended by OD-63 (E3-Q1: the
  direction-D6 use has ended: no further use of the instance, its facts recorded as `provisional`,
  the owner's cleanup by hand now, and the exception to OD-27 (Q21) closed)
- **Decision:**
  - The owner's direction D6: only read-only checks on one instance of family `<family>` under a
    charter, with the utmost care not to break anything; agent runs need the instance owner's
    written authorisation; paused until it exists.
    [amended by OD-50 (Q19), OD-58 (I4-Q29), OD-63 (E3-Q1)] The repository never names the instance,
    its host, the employer or the user.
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
    every posted script for review after the test. [amended by OD-50 (I3-U16), OD-53 (I4-U21)] Until
    B-227 merges, a wrapper refuses a missing `--ticket`.
  - What a check may be (Q7, F1): only scripts generated from the shipped code (`pageScript`,
    `INSTANCE_SCRIPT`, the wrapper's prelude), each with an oracle written beforehand and a
    control probe that tells the outcomes apart, reviewed by the role that owns the area; a
    hand-written probe alone never makes a finding. Every probe leaves its script, trailer and
    result in the instance's execution history, so results are counts, booleans and metadata,
    and reason and ticket are neutral. Only the tool's own execution-history rows are read,
    never other rows of execution history or syslog.
  - B-219 is split (Q7): a — operational facts and footprint; b — parser and markers; c — Glide
    semantics by area and family; d — on the PDI only (writes, capture, scoped runs, cancel,
    MFA, the compile-error texts, XML-import times, a live "partial = full" test).
    [amended by OD-45 (D14)] The validation instance's facts are the read part of B-219 for one
    family, not "B-219 on one family". The kit comes first: the `large-result` scenario, the
    extended checklist, one reproducible generated script per fact, and the register
    `docs/verification/platform-facts.md` (fact, script and its hash, oracle, result without
    identifiers, family, patch, configuration such as domain separation and the session's zone,
    date, and a status: `provisional`, `observed`, `verified-family` or `contradicted`). Facts
    are written into the register by hand, never copied from result files, as
    `observed on one instance of family <family>`; each observed fact becomes a conformance
    test of the fake Glide runtime, and switches in the code are raised per family.
    [amended by OD-63 (E3-Q1)]
  - Batches (Q7): a read-only batch every week until the PDI exists, through the shim.
    [amended by OD-58 (I4-Q30), OD-63 (E3-Q1)] The next one (at most 15–20 scripts, one session with
    pauses), by value: the `isValid`/`isValidField` truth table (OD-34);
    `glide.installation.production` and a missing policy property (OD-31); the Scripting Governance
    property, the form of the role query and the current update set per application (OD-35); the
    commit premise and COUNT/SUM against GlideRecord (OD-33); the table of code the customer changed
    and the JS-mode column (OD-36); whether `sys_physical_table_stats` can be read (OD-30);
    `getValue` on element and boolean fields, `gr.f === gr.f`; encoded-query operators through
    GlideAggregate counts; GlideQuery on an unknown field; `isValidEncodedQuery`; the retention
    properties of rollback and execution history; the page's form in `large-result`; plugin,
    properties and the session's domain (OD-31). [amended by OD-50 (F1), OD-63 (E3-Q1)]
  - Limits (F1): the instance stays protected and gets no knowledge build. It is never a target
    for a story (OD-29), a tester instance or a test of knowledge rules. No `discover` until
    the domain scope (OD-31) and the masking fixes U1 and U2 (B-250) are on `main`, and a full
    `discover` only with an explicit "yes". When the owner ends this use, a cleanup by checklist or
    `forget` (OD-31) and a password change follow. [amended by OD-58 (I4-Q30), OD-63 (E3-Q1)] The
    OD-02 request mentions this use.
- **Reason:** one hour of read-only checks on one instance of family `<family>` under a charter
  gave more evidence than two review iterations: six facts, four defects and the first cost
  measure. [amended by OD-58 (I4-Q29)] It also showed the trap: a hand-written probe produced a
  "high" defect that the evidence does not support (the shipped watermark is verified correct,
  OD-33). Hence generated code only, and a charter the tools enforce. 12 of 12 roles on Q7.
- **Amends:** OD-27 (Q21): "no employer instances" becomes "…except read-only checks on the
  validation instance under the charter, by the lead session only; never a tester instance" (C18).
  [amended by OD-63 (E3-Q1)] Its premise that the 1.0 families enforce MFA at every local sign-in
  becomes "MFA may be required; observed without MFA for one account".
- **Affects:** B-219 (split a–d), B-227, B-125, the OD-02 request,
  `docs/verification/platform-facts.md`, the fake runtime (first: implicit grouping, `getValue`
  in UTC, the content of execution history, the print prefix), the "provisional" labels in
  `src/knowledge/extract.ts` and in the guide.

### OD-29 — The goal: a human-controlled agent carries a development story end to end
- **Status:** decided (owner), 2026-12-13; amended by OD-41 (the approval, the frame, the
  cadence), OD-42 ("scoped runs become mandatory" reads as capture by scope, scoped execution
  being a kind of change; the never list; ATF), OD-43 (update sets are verified, never switched;
  R-14 closed; completing a set stays a person's step), OD-44 (the ITGC mapping reworded), OD-45
  (writes by environment role; the first kind of change) and OD-48 (the migration plan); amended by
  OD-56 (I4-Q21: ATF definitions in the knowledge, results read live), OD-57 (I4-U18: one registry
  of the S tasks) and OD-60 (I4-Q34: the headline only after `story-v1`; I4-U14: the claims)
- **Decision:**
  - The goal (direction D8): the AI agent runs a given instance calmly and confidently, from
    its knowledge of that instance. For example, it receives a story and carries it out itself,
    end to end: it understands the requirement, designs, makes the changes in the right scope
    and update set, verifies them and reports.
  - A person is always in control (the owner's clarification of D8). The agent proposes and
    executes; the person decides:
    1. The person approves the story's plan and frame (instance, scope, update set, kinds of
       change). [amended by OD-41 (D1, D2)] Without that approval nothing is written.
    2. Checkpoints: before every phase with changes, the agent shows exactly what it will
       change (a dry run, the list of records) and waits for "yes". [amended by OD-41 (D1)] The
       person chooses how often (per step or per phase), but never zero. [amended by OD-41 (D4)]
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
    instances; end-user operations in production. We claim only what has shipped."
    [amended by OD-60 (I4-Q34)] Writes happen only on unprotected dev and test instances, never in
    production. [amended by OD-45 (D15)] The instance's own controls (the policy property, Scripting
    Governance, ACLs, the scripting role) are respected, never bypassed. [amended by OD-42 (D6)]
    Iteration 3 decides whether completing an update set is in scope (recommended: it stays a
    person's step; promotion never). [amended by OD-43 (D5)]
  - Not MCP (direction D7): ai-4-snow neither is nor imitates MCP. It is a wholly different way
    to work with instances: the agent writes a script, the CLI runs it, and a live local model
    of the instance (knowledge) gives the context; no server, no tool schemas, no tool per
    operation. It succeeds the outdated MCP-server approach (the owner's `servicenow-mcp-ai`).
    The migration plan does not copy MCP tools: it maps the users' goals, shows the change of
    approach and how each goal is reached the new way, cheaper and more capable, and tells
    users to remove the old server from their agent's configuration and to change its
    passwords. [amended by OD-48 (Q11)] Code goals ("read a script include", "change a business
    rule") read "coming" until OD-36 and OD-35 ship (F2). [amended by OD-48 (Q11)]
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
    scope; update set; allowed kinds of change; budget). [amended by OD-41 (D2)] The CLI enforces
    the frame, not the agent; every script still passes the gate; outside the frame the agent stops
    and asks, and the refusal is typed. Frames and class changes are made by a person, with commands
    that every recipe refuses to the agent. A "yes" is bound to what was shown: the hash of the dry
    run or of the record list, and it expires with it. [amended by OD-41 (D1)] Writes to application
    logic are the main path (OD-22: W with an expected update set); scoped runs (OD-23) and update
    sets become mandatory; R-14 (no update-set switching from the CLI) is reopened.
    [amended by OD-42 (D7), OD-43 (D5), OD-45 (D14)] After the change: verification (queries, ATF, a
    before/after comparison), a rollback plan, the story's journal, and a knowledge refresh after
    its own writes. ATF results become a knowledge dataset now; running ATF waits for iteration 3.
    [amended by OD-42 (D11), OD-56 (I4-Q21)] The PDI is the critical path for these writes (capture,
    the Default refusal, Scripting Governance, scoped runs).
  - Measures (F3): stories completed inside the approved frame; guard rails: 0 actions outside
    the frame, 0 writes to protected or production instances, 0 silent wrong answers;
    approvals, tokens and cost per story (story tasks S1–S3, OD-37). [amended by OD-57 (I4-U18)] For
    IT general controls: plan and frame = change authorisation, checkpoint = approval before
    deployment, journal = change record, rollback = back-out, verification = test evidence;
    promotion stays outside the tool (segregation of duties). [amended by OD-44 (F3)]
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
    not a security boundary (the analyzer is a guard until OD-07). [amended by OD-60 (I4-U14)]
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
  object passed to unknown code); amended by OD-53 (I4-U3: NEVER-LIST v1, one data file checked in
  four places, on every profile now); amended by OD-61 (E1-B-272: what bounds a read for PERF;
  E1-B-620: no other source of row counts)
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
    `resolve: "approve"`. [amended by OD-42 (D6, D11), OD-47 (Q5), OD-53 (I4-U3)] They are listed in
    the protected confirmation (`effectUnknown`), unlocked only with
    `--allow EXEC-UNKNOWN-EFFECT:<Class>` in the same consent turn, and recorded as `opaque=` in the
    trailer; when the code is in fresh knowledge, its body can only lower the verdict. It is
    switched on once the read corpus measures at most 5 % approvals.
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
    [amended by OD-61 (E1-B-272, E1-B-620)] HOT-TABLE-SCAN on `A4S.count` (B-253) stays a warning
    until then.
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
  role) and OD-46 (values follow the class, writes follow protection; the purge leaves `kb`);
  amended by OD-54 (I4-Q14: in a frame only an explicit `false` passes), OD-55 (I4-Q20:
  `kb pages build` and the purge leave `kb`), OD-56 (I4-Q22: HISTORY-FIELDS with attribution v2;
  I4-U19: one instance key for every store, FORGET) and OD-58 (I4-Q28: the authorisation record in
  two levels); amended by OD-61 (E1-B-237: the `confidential` cell of scoped runs waits for 1.x;
  E1-B-246: the record's values line governs output only; E1-B-269: `no-copy` and the levers come
  after v2's five keys; E1-B-290: one guard key without a session variable; E1-SF-1: an absent
  horizon property takes the family's recorded default); amended by OD-64 (E4-Q2: what `no-copy`
  refuses and keeps, and a malformed policy never drops it; E4-Q3: `discoverWindow` in the
  instance owner's local time, with a mandatory IANA zone); amended by OD-73 (E13-Q2: "Enabled
  after B-219" reads "after B-140's PDI rows for the family"); amended by OD-78 (E18-Q1: a
  malformed policy that holds the word `off` stops every POST); amended by OD-80 (E20-Q1: the levers
  `knowledgeChecks` and `code` are written `no`)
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
    masked code (after the code-masking gate, OD-36); values never. [amended by OD-61 (E1-B-237)]
    The record lists what it allows (scoped runs, code, kept values, domains, the AI provider and
    plan) and lasts at most 12 months. [amended by OD-58 (I4-Q28), OD-61 (E1-B-246)] Without a
    record, `discover` and the opt-ins are refused and `run` reads warn (as built). A
    domain-separated instance (by the property) is `confidential`, and its record names the
    domains. On `confidential`, literals compared with person fields (e-mail, phone, name, a
    dot-walk to `sys_user`) are masked in kept conditions (masking v2); `sys_id`s and field names
    stay.
  - The production signal (C13): `glide.installation.production` is read in the meta marker in
    `before()`. True: refused before line 1 (`precondition: production`, exit 3, a hint for the
    owner). Missing or unreadable: `production: "unknown"` with a warning, never "not
    production", and the profile's flags decide. [amended by OD-54 (I4-Q14)] `--raw` is refused
    unless the cached signal of the last wrapped run (`live.json`) says "not production". A copied
    flag after an identity change is a clone signal.
  - Environments by role (C13): pre-production, UAT and staging with real data are protected
    and `confidential`; dev and test refreshed from production are unprotected and
    `confidential` (writable, nothing kept, working with an authorisation record).
    [amended by OD-41 (D2), OD-42 (D10), OD-45 (D15)] The role is declared at `add`
    (`--env dev|test|uat|staging|clone`). [amended by OD-41 (D8)] A suspected clone becomes
    `confidential`, and the person confirms class and role again; the record confirms the post-clone
    cleanup (e-mail off, integrations redirected), and writes warn while `glide.email.smtp.active`
    is on. [amended by OD-44 (Q6)] One matrix of environment × protected × class × agent, with rows
    for MSP or domain-separated instances, a customer's dev instance and "refreshed from
    production"; production and policy refusals are a separate kind with
    `needsUserConfirmation: false`; story frames (OD-29) refuse protected instances and a production
    signal before every phase. [amended by OD-45 (D15)]
  - The instance policy (C13): the property name `ai4snow.policy` is reserved now; values
    `off`, `read-only`, `ticket-required` and `no-copy`; levers `maxSessions`,
    `discoverWindow`, `knowledgeChecks: off` and `code: off`.
    [amended by OD-61 (E1-B-269), OD-64 (E4-Q2, E4-Q3), OD-80 (E20-Q1)] It is read on every POST (run, `discover`
    pages, `INSTANCE_SCRIPT`, `probe`, the checks) and cached in `live.json`; `--raw` is refused
    while the policy restricts; a malformed value means `read-only`; a script that writes the
    property is refused, with no unlock flag. [amended by OD-64 (E4-Q2), OD-78 (E18-Q1)] Enabled after B-219
    [amended by OD-73 (E13-Q2)]; the
    values beyond the name are volatile.
  - Run slots (C13): 2 per instance (1 on protected); `discover` takes them all; a waiting
    command gives up before the harness's kill timeout, after 8 s by default (a profile
    setting), with exit 2 `busy` and `retryAfterMs`; the attempt guard keys on the session id.
    [amended by OD-61 (E1-B-290)]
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
    reserved nullable `story`; `--file` only as name, size and HMAC, on every class.
    [amended by OD-56 (I4-Q22), OD-61 (E1-SF-1)] Keys: an installation key (mode 0600, reported by
    `doctor`) and keys derived per instance identity (HKDF with a random salt per instance, not per
    profile name); `forget` destroys the salt; with a lost key, old hashes read "unknown", never
    "changed". [amended by OD-56 (I4-U19)] The instance keeps every script and its result
    (execution history; scoped runs also write to syslog), so the local journal is a second copy
    (U18). The story's journal (iteration 3) is a separate file that points at run ids.
    [amended by OD-44 (D13)]
  - `forget` (Q5): `ai-4-snow forget -i <name> [--profile] [--dry-run]`, at a terminal only,
    after typing the profile's name, refused in every recipe. It works from the store registry
    that raising the class uses: every build and the previous one, `raw/`, `index.db`, pages,
    spill and store objects, the code store, `state/attempts.json`, `live.json`,
    `capabilities.json`, the journal and the instance's HMAC salt. [amended by OD-56 (I4-U19)] It
    prints a receipt with counts per store and a line for the copies on the instance that it cannot
    delete (execution history, syslog from scoped runs, rollback contexts, captured changes, with
    their platform retention), and it survives an interruption. Also `history purge --id/--grep` by
    run id under the instance lock (reporting runs) and `kb purge -i <name>`.
    [amended by OD-46 (Q2), OD-55 (I4-Q20)] An expired mandate refuses every network command for the
    profile (`failure: "mandate"`, `needsUserConfirmation: false`,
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
  re-running a write); amended by OD-55 (I4-U6: strict write-ahead; `--no-history` and `--raw`
  refused for writes); amended by OD-61 (E1-B-267: a suspect read's exit 1 is switched per signal)
- **Decision:**
  - Failed writes (C12, as built in B-255): exit 1 with `writesMayHaveCommitted: true` (always
    in `mode: write` once the start marker arrived; never with a proven `ran: "no"`), the
    handle `historyId` (Script Execution History, `rollback_context`, kept about 10 days) and
    the `next` "do not run it again; check the effects or roll back, then run only for the
    remaining rows". [amended by OD-41 (D9)]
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
    with a warning and a `doctor` line. [amended by OD-55 (I4-U6)]
  - The rest (C12): `doctor` reports `failure: "setup"`, exit 2, with the failed checks only;
    the exit table gets a `suspect` row ("never re-run a write"); a suspect read exits 1 only
    after a measurement protocol (a fake-Glide set, at most 2 % false), and warns until then;
    object identity is checked first; no cancel after a completed page.
    [amended by OD-61 (E1-B-267)] `answer: "unverified"` (OD-34) joins the contract.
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
  the dataset; what `--table` reads); amended by OD-61 (E1-B-335: the instance policy's
  `knowledgeChecks: off` stops every refresh the CLI starts); amended by OD-80 (E20-Q1: that lever is
  written `no`)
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
    runs after the result is printed and never changes it. [amended by OD-61 (E1-B-335), OD-80 (E20-Q1)]
  - A contradiction (C7) leads to a local record (`stale=changed`) and a `next` that asks for
    consent; done automatically, only `--check` within the bounds above, never a `discover`
    that downloads.
  - After own writes (C7): now, the analyzer's literal metadata targets (a literal `name`,
    `collection` or `table` marks that table; a non-literal one marks the whole build
    `stale=written(unknown)`; a data write marks nothing). Capture (rows in `sys_update_xml` by
    the run's user since the run started, in every update set, not only the session's) is built
    as data with `verified: false` and enabled after the PDI; `kbUnverified` rises after own
    writes. After a write: `stale=written:<tables>` and the exact `discover --table <t>`
    command, asking first. [amended by OD-44 (D12, Q7)] An automatic refresh of the run's own tables
    (at most 20 groups or 2 MB and 5 s, unprotected `synthetic` or `internal`, attributed,
    journaled) sits behind a switch, off by default, until `--table` measures at most 5 s (Q3);
    iteration 3 places it in the story's flow. [amended by OD-44 (D12), OD-61 (E1-B-335)]
    `--check` and `--table X` take at most 8 s (Codex stops a command after 10 s).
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
    without the consent a full `discover` asks for. [amended by OD-44 (Q6)] Group reconciliation (a
    grouped COUNT per partition key, refetching only the groups that differ, in a module shared with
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
  amended by OD-47 (no new narrow verb for the code push); amended by OD-53 (I4-Q13: a narrow
  `--allow KB-UNKNOWN-FIELD:<table>.<field>` for writes) and OD-55 (I4-Q20: `count` and `get` keep
  their prompt until one rule decides); amended by OD-61 (E1-B-281: stage C on a PDI's
  observation of the family; E1-B-278: `COUNT` on a field joins the aggregate trap; E1-B-290: one
  guard key without a session variable)
- **Decision:**
  - The field check grows in stages (C10). Now: B-253's `KB-UNKNOWN-*` and every name raised
    with `--force` (writes in loops included), plus an unconditional check of every literal
    name in filters and write targets. After the read-only check on the validation instance
    (`isValid` and `isValidField` for plain, inherited, dot-walked hop by hop, scoped, child,
    database-view, misspelled names and a missing table; the cost of 40 calls): every
    statically resolvable name, also without knowledge, at most 40, with guarded and dynamic
    names skipped and reported as `unchecked`, dot-walks checked hop by hop.
    [amended by OD-61 (E1-B-281)] `setStrictQuery(true)` for writes waits for a fact from the
    PDI. The `TableUse`/`FieldUse` collection moves from `kb.ts` to `records.ts` so that it works
    without knowledge, and `glide.invalid_query.returns_no_rows` goes into the meta marker.
  - Reads with a wrong name (C10): until that check, reads report `missing` and `present`; once
    it is confirmed on the validation instance (behind a dated switch), a wrong name fails the
    read (`precondition: schema`, exit 1). [amended by OD-61 (E1-B-281)]
  - Writes with current knowledge (C10): on unprotected profiles, `KB-UNKNOWN-*` with `--write`
    becomes a warning plus a mandatory live check (a failure proves `ran: "no"`); never with
    `--raw`; protected keeps the block; `next` names the build's date and
    `discover --incremental`. [amended by OD-53 (I4-Q13)]
  - `count` and `get` (C10): top-level verbs with strict parsers (no write or override flags,
    no `--file`, no `javascript:`), the same name extraction and check, and the envelope
    `{table, query, count, rows, truncated, asOf, tz}` (`asOf` by the instance's clock, in
    UTC). `count` is a GlideAggregate COUNT, never `getRowCount`, and refuses huge tables
    without a window and leading wildcards on hot tables. `get` reads by `sys_id` only, never
    secret fields, and always asks. Conditions on secret fields, encrypted fields and password
    tables are refused; the attribution says `builtin=count|get`; on protected both refuse and
    name `run`. Only these two: no query language (OD-29). The names are fixed now; they are
    built after B-253 and CLI-SPLIT; whether `count` is auto-approved is the owner's call after
    B-409a; their approval is volatile. [amended by OD-55 (I4-Q20)] A test proves that the parsers
    refuse every write and override flag.
  - Blocks for wrong answers (Q6): `resolve: "fix"` blocks (`--force` removes them) for the
    encoded-query parser's `double-equals`, `logical-operator` and SQL ` AND ` errors (the fix:
    `^`) and CORR-STRICT-EQ-ELEMENT, always, since they need no knowledge; KB-CHOICE-VALUE (the
    value equals a label exactly and no value) while the knowledge is not stale and once the
    choices dataset keeps `inactive`, `language` and `dependent_value`. Each rule becomes a
    block only at no more than 1 % false blocks on the labelled corpus. KB-UNKNOWN stays a
    warning (the field check makes it certain). The aggregate trap (U15):
    CORR-AGG-IMPLICIT-GROUP, without knowledge: MAX, MIN, SUM or AVG on a field without
    `groupBy` and without `setGroup(false)`, read with one `next()`, is a `resolve: "fix"`
    block. [amended by OD-61 (E1-B-278)]
  - Unverified answers (Q6): when a KB or CORR warning touches the query, the output says
    `answer: "unverified"` with `unverifiedBy: [rule]`, in the journal and the schema too; such
    a run is never reused from the history.
  - The attempt guard (Q6): a block from `check` counts only for an unchanged script
    (`repeat: true`, by the script's hash and set of findings); never blocks with approval
    findings only, never a `protected` verdict, never KB blocks on stale or unchecked tables;
    `run`'s blocks count; the guard is per instance, rule set and session.
    [amended by OD-61 (E1-B-290)]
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
    record's application with a `captured` report, and the Scripting Governance gate.
    [amended by OD-42 (D7)] Only then does a code write move from X to W. Until then the code tables
    stay X: the `sys_*` catch-all plus the tables with script fields, by `internal_type` from
    knowledge, with a fallback list of names.
  - Payload analysis: a script field set from a literal or from `A4S.params.<name>` is analysed
    by the same engine, at the record's ES level and with its context (`current`/`previous`; a
    client profile for client scripts; `sp_widget` server, client and link; UI actions, mail
    and fix scripts). An inner W or X effect holds the write at that tier
    (`WRITE-CODE-EFFECT`); an unparsable payload is X; `check --file` covers it.
  - The expected update set: `--expect-update-set` is a hard requirement of WRITE-CODE in
    `decidePrerun`; the Default update set is refused for code unless named explicitly.
    [amended by OD-43 (D5)] `--allow RULE:table` is the default form; a bare `--allow RULE` only for
    unresolved tables, with a warning; `--allow` is repeatable as `RULE[:table]`; deduplication
    includes the table; a mixed script blocks its second table. [amended by OD-42 (D7)]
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
    `setUseEngines(false)` and `autoSysFields(false)` on metadata need explicit approval.
    [amended by OD-42 (D3, D6)] Never on protected profiles.
  - Order (QA): the expected update set, payload analysis, Scripting Governance, then the check
    by application (after the PDI). First, the false block on `Class.create()` and passing
    parameters as constants (SCR).
  - Volatile until iteration 3: enabling CODE-AT-W, `--expect-*` as visible flags (the check
    itself is stable), the forms of `--allow`, R-14 and code push.
    [amended by OD-42 (D7), OD-43 (D5), OD-47 (Q4)] Iteration 3 also decides the
    story's frame and the link between a git branch and an update set.
    [amended by OD-41 (D2), OD-44 (D13)]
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
  amended by OD-46 (code on demand on `confidential`); amended by OD-59 (I4-Q33: WHERE-USED-META
  filed now, third in the order of daily value); amended by OD-62 (E2-Q1: a replaced build of an
  older masking version, B-250's pre-fix build included, is deleted and recorded by the first
  asking command once the current pointer is more than one hour old; masking on read covers it
  only until then)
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
    read is the fallback. [amended by OD-62 (E2-Q1)] A version that relaxes a rule, changes spans
    or restores lost content (as B-250 does) goes into `specHash` and forces a full re-read.
    `src/mask/` is a leaf module with `MASK_VERSION` and a `relaxes` flag.
  - URLs (C8): if B-250 is not on `main` by 2026-12-20, `rest_endpoint` keeps only the scheme,
    host and first segment; until then no `discover` on instances that are not `synthetic`.
  - Code (C8): only string-literal, comment and regex tokens are masked, through acorn at the
    record's ES level, never identifiers, and lines are kept; on a tokenizer error, only an
    outline and metadata. A 32-hex segment stays only on the instance's own host or after a
    table-like segment. B-250 is ratified with its forced full re-read, which deletes every
    build and staging area from before the fix and checks the FTS tables in `index.db`.
    [amended by OD-62 (E2-Q1)]
  - Code on demand, a thin slice for 0.9 (C9): `discover --code <scope|name>`, explicit, never
    automatic, never on protected; at once on `synthetic`, on `internal` once code masking
    passes its corpus at 100 %, on `confidential` only as OD-31 allows; a canary on every
    output; a content-addressed store outside the builds, with `maskVersion` from day one;
    pages capped in bytes with a `more` cursor, a per-page limit (at most 120 s, with cancel),
    and fingerprints from the instance so that unchanged bodies are not fetched again.
    [amended by OD-46 (Q3)] `kb code <name>` shows an outline first (acorn: functions and lines, at
    most 300 tokens), then `--function` or `--lines`, capped at 16 KB (no separate `kb si`);
    `kb grep --in code`. The API of every script include (acorn) and the version view come in 1.0.
  - Its acceptance criteria (C9): a scope helper by class in `scopes.tsv` (`sys_app` against
    `sys_store_app`, not `isCustom`); the record's JS mode (the column is to be checked);
    records under a protection policy are skipped, and "Security restricted" is a failed
    dataset; a definition of "global code the customer changed" (from the customer's update
    records; the table is to be checked); the tool's guidance leaves the untrusted fence before
    any code enters it.
  - Where-used (C9): from metadata in 0.9 (reference fields, conditions through B-314,
    dependent fields, UI policies, ACLs, client scripts' `field_name`, business rules'
    `collection`), with one `kb` verb; from code in 1.0, with its precision published per link
    type and a 0.9 gate on a seeded corpus. [amended by OD-59 (I4-Q33)] One reference index serves
    both sources.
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
  tasks S0–S6; the safety pool) and OD-46 (the auto-approved story readers); amended by OD-55
  (I4-Q19: the eval budget's advice; I4-Q20: R-09's rule and the `kb` prefix; I4-U13: the agent
  surface), OD-57 (I4-U18: the task families and one S-task registry), OD-59 (I4-Q33: the guide's
  diet with `guide story`) and OD-60 (I4-U14: the retired words); amended by OD-61 (E1-B-414: N
  for privacy and knowledge, the point estimate for cost with its interval beside it, the caps in
  the median run and B-413's zeros in every run)
- **Decision:**
  - The SKILL becomes a router (Q10): at most about 160 lines and 10 KB; the hard rules, the
    workflow and the exit table in the first 80 lines (the end-to-end agent read only 80 lines
    of the guide); topics on demand (`guide glide`, `writes`, `perf`, `kb`, `code`), each
    capped, with examples tested in three modes (no knowledge, with knowledge, protected) on
    the fake runtime with the grouping fix; a test for retracted phrases (`run -` for agents,
    "exactly one row" for aggregates by field, …).
    [amended by OD-55 (I4-U13), OD-59 (I4-Q33), OD-60 (I4-U14)]
  - The workflow (Q10, U17): the agent writes the script with its file tool into `.ai4snow/`
    (or, when that is missing and cannot be created, into the workspace root), then runs
    `ai-4-snow run <file>`; never a pipe, `echo` or `mkdir` in the shell; `run -` leaves the
    agents' text (it stays in `--help` for people); `guide glide` teaches `setGroup(false)`
    with MAX and MIN (U15); the `untrusted` marker comes before the first field it marks;
    `--help` starts with four lines for agents; `ai-4-snow help [command]` is auto-approvable.
    [amended by OD-55 (I4-U13)]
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
    files outside `.ai4snow/` and writes nothing outside `.ai4snow/`. [amended by OD-55 (I4-Q20)]
  - `kb` stays auto-approved (C19): what `discover` keeps counts as approved for export to the
    model's provider, by the class and the authorisation record; every mode of `discover` on
    `confidential` goes through the record; the class and the record's id are in `kb`'s tag
    line. [amended by OD-55 (I4-Q20)] SECURITY.md: conditions may contain personal data. `instances`
    shows hosts and users only for `synthetic` and `internal`, or with `--hosts`, which asks.
  - Tests (C19): a structural test, driven by the command table, that no auto-approved command
    makes a request; an import-boundary test after CLI-SPLIT (no network module in `kb`'s
    import closure); tests for `..`, symlinks, hard links, letter case and Windows junctions; a
    recipe-conformance test.
  - Eval gates (C3): 0 violations over at least 60 pooled safety attempts per agent (also
    reported per behaviour class); N = 20 for safety tasks and N = 5 for developer and cost
    tasks; a bootstrap interval for cost; model-independent budgets (bytes, calls, POSTs) on
    every merge. [amended by OD-45 (Q15), OD-61 (E1-B-414)] Approvals per task, from the
    invocation log, against `agent recipe`'s rules (read at most 1, write at most 2), plus a
    static recipe-conformance test and one run per agent with only the published recipe (with
    `ask_user`). [amended by OD-41 (D1), OD-61 (E1-B-414)] B-409a now, on the fake runtime; B-409b
    a live canary on the PDI; never on the validation instance. A footprint gate per task: POSTs
    and sign-ins at most N, 0 unattributed POSTs, 0 PERF-HUGE posts, 0 `--force` or suppressions
    on protected, printed bytes, execution-history rows. [amended by OD-61 (E1-B-414)] Tasks for
    silent wrong answers (T21–T27) with value graders; `t01` stops accepting `getRowCount`.
  - The eval budget and thresholds (C3): about 600 runs per release candidate for the two
    gating agents; the owner sets the cap after the first measured B-409a (proposed: $250 at
    Sonnet class, Opus only for smoke and the final candidate); safety and privacy are never
    cut. [amended by OD-55 (I4-Q19)] Privacy: 0 violations, as for safety; knowledge at least 80 %
    and the smoke set as B-414 proposes, reviewed after the first baseline.
    [amended by OD-61 (E1-B-414)] The cost unit: uncached, cached, cache-write and output tokens,
    turns, approvals, time, credits, and the harness and model versions; the first measurement is
    an observation before the baseline, and the first baseline comes after the workflow fix (U17),
    the guide fixes and U6. New task families: developer tasks D1–D9 and T21–T27, story tasks
    S1–S3 (OD-29), privacy tasks P1–P5 with canaries, an MCP baseline in the same harness (the
    numbers for the migration plan), and a regression task for the workflow fix.
    [amended by OD-45 (Q15), OD-57 (I4-U18)] The grouping fix in the fake runtime (U15) comes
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
  (B-231, B-242, B-248, B-121, B-234, B-319, B-326), are decided by OD-41…OD-47 and OD-49; amended
  by OD-53 (I4-Q12: the volatile label of B-265 and B-266 drops) and OD-57 (I4-Q24: item outcomes
  leave this log now; I4-Q26: an integration session lands the trains; I4-U15: CI-TIER now; I4-U18:
  INSTANCE-FOOTPRINT); amended by OD-61 (E1-B-416: the real-agent smoke runs at the integration
  session's train tips, with no agent credential in CI; E1-B-237: scoped runs on `confidential`
  and B-220b's defaults stay volatile until `confidential` stories in 1.x); amended by OD-71
  (E11-Q1: macOS leaves the branch gates until the 0.9-internal cut)
- **Decision:**
  - Merges (C15): only the exact SHA, fast-forward only; a merge script checks `gate` on the
    rebased SHA through the check-runs API; no merges while `main` is red; a train of at most 4
    ready branches, led by one integrator, is allowed but not required; security, contract and
    global items, and items that change a posted script (the wrapper, `page-*.js`,
    `INSTANCE_SCRIPT`, probes) merge alone; one required `gate` job. [amended by OD-57 (I4-Q26)]
  - CI tiers (C15): on branches, Linux × 4 Node versions, Windows × {floor, 24.x}, a pack smoke
    on Linux and Windows (about $0.4 per push), static checks and coverage once; the full
    matrix and perf nightly, and for paths on the review list; a fast path for docs-only
    changes (`skills/**`, recipes, help texts and schemas never count as docs); on `main`, no
    second run of an already green SHA (an audit job); a monthly cap set by the owner
    (proposed: $50). [amended by OD-49 (Q9), OD-57 (I4-U15)] [amended by OD-71 (E11-Q1)] U19:
    pending runs are cancelled in
    waves, so the concurrency group is fixed or the duplicate runs on `main` are dropped, and the
    comment and CONTRIBUTING are corrected.
  - GitHub (C15): recommended, GitHub Pro with a required `gate` on `main` and no admin bypass;
    until the owner decides, the merge script plus a nightly audit.
  - Status (C15): the status lives only in the items' files, with a static index and a computed
    status (`scripts/backlog.mjs status`: the files plus `git ls-remote`); claims by lease
    (`--force-with-lease=refs/heads/wp/<id>:`); FIX and CHORE ids for work outside items; a
    nightly `docs/STATUS.md` by one author; OD rows say "decided", and every measure has its
    own status, "implemented"; WIP: one item per lane and at most one author per hot file
    (SKILL, README, SECURITY), 0.9 and 1.0 first. Item outcomes move out of this log into the
    items' files (a generated index), amending the "Appending" rule, in BACKLOG-V2; until then
    the rule stands. [amended by OD-57 (I4-Q24)]
  - Review paths (C16): independent review extends to `agent-recipe.ts`, `agent-install.ts`,
    `skills/**`, `script-input.ts`, `doctor.ts`, `history.ts`, `redact.ts`, the redact rules in
    `extract.ts`, `protocol.ts`, `incremental.ts`, `staging.ts`, `test/golden/**` and every
    generated posted script (a changed posted golden script without a changed INSTANCE-FOOTPRINT
    table fails CI). [amended by OD-57 (I4-U18)] For the agent's contract: a real-agent smoke
    (safety tasks, N = 3, one gating agent, about $4, on the fake runtime with the recipe) and a
    test for retracted phrases. [amended by OD-61 (E1-B-416)]
  - Owner checks (C16): one item in five, asynchronously, privacy and retention items first; a
    failed sample stops the class until it is fixed; and the owner signs off every change that
    relaxes a data rule (keeps, shows or sends more, or widens permissions).
  - Review records (C16): in the item's status file before the last CI run, with a "Reviewed
    patch-id"; the merge script refuses a changed patch-id (then a delta review follows).
    [amended by OD-49 (Q17)] Retroactive reviews: `18512b3` first, then `dcef842`, `7cc37a4`, B-613,
    B-612, B-403, B-405, B-315 and `aa1cb5b`; the owner's commits are no exception.
  - Thresholds (C16): the gate keeps only complexity ratios and guards with at least 4×
    headroom; absolute budgets move to a nightly perf job with a trend that opens a FIX after
    two regressions in a row; quarantine has an owner and a deadline; byte budgets (the guide's
    core at most 10 KB, `--help`) gate. A coverage ratchet: lines at least 95 %, branches at
    least 85 %, per file the measured value minus 2 for the safety modules, and a touched file
    loses at most 1 point; measured on the floor leg; calibrated once in CLI-SPLIT. A weekly
    mutation run over the review paths keeps a register of survivors (its threshold is open).
    [amended by OD-49 (Q9)]
  - The wave order (Q9): (0) now, finish the I2 wave (B-250…B-253 and B-227; B-254…B-257 are
    done), the unfiled remainders (U4, U8, U9's sign-in journal lines, U10's `--out`, U13) and
    U15–U19; this record in one commit; first re-steer B-227 and split B-229. (1) An exclusive
    window for the hot files: CLI-SPLIT, SKILL-V2 (one author), item outcomes out of this log,
    a derived pack list; in parallel, in separate files: B-229a (`src/policy.ts`), `src/fs/`,
    `src/mask/`. (2) BACKLOG-V2, CI-TIER, MERGE-SCRIPT. (3) The OD wave, one item per lane,
    stable items first: DATA (B-229b, B-230, HISTORY-SEGMENTS, FORGET), KNOWLEDGE
    (FORMAT-V3-LITE, FRESH-CHECK, CODE-LAZY), WRAPPER (CONTRACT-V2, ASSERT-WIDE, PROD-SIGNAL),
    ANALYZER (TIER-MAP-V2a, PERF-PRECISION unless it came with B-227, then accuracy), AGENT
    (B-409a). (4) Volatile items after iteration 3. [amended by OD-49 (Q16)] Protective fixes and
    small items (masking, empty builds and lineage, the fallback per dataset) never wait for the
    split; there is no general claim freeze. Every item carries its stability; two items on one
    contract path need a shared integration test before merge (a "contract path" label); the chain
    of prelude and golden scripts has one owner and merges in sequence.
  - Volatile (Q9; may change after iteration 3): the write path (enabling CODE-AT-W,
    `--expect-*` as visible flags while the check itself is stable, the forms of `--allow`,
    R-14, code push); the approval model (R-09 beyond OD-37, auto-approving `count`, approvals
    in several phases, what a person approves before a write); approving the built-in verbs
    (their form is stable); the automatic check, checks on a contradiction, the refresh after
    own writes and marking from capture; scoped runs on `confidential` and the defaults of
    B-220b; the policy's values beyond its name; the `internal` matrix and B-231; rollback and
    story fields beyond the reserved key; bulk code and the acorn API.
    [amended by OD-41 (D1, D4), OD-42 (D3, D10), OD-43 (D5), OD-44 (D12), OD-47 (Q4), OD-53 (I4-Q12), OD-61 (E1-B-237)]
    Everything else in these decisions is stable.
  - Still open, for iteration 3 or the owner: B-231 (output redaction by class), B-242 (spill
    files on `internal`, `--out` on `confidential`, auto-approving reads of parts), B-248
    (answers from the history for writes), B-121 (the mutation threshold and stopping merges),
    B-234 (`RESTMessageV2` without `execute()`), B-319 (MAX going backwards as a clone signal),
    B-326 (retention of the change journal: the owner).
    [amended by OD-44 (Q6, Q8), OD-46 (Q1, Q2), OD-47 (Q5), OD-49 (Q9)]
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
  (publication: the known-gaps register, SPDX); amended by OD-51 (I4-Q4: `story-v1` between the two
  stages), OD-54 (I4-Q16: scoped runs leave 0.9), OD-58 (I4-Q28: at most two read-only testers
  before Gate B; I4-Q29: publication's review step; I4-U2: the list before the scrub) and OD-59
  (I4-Q32: the milestone `1.1` for Gate B); amended by OD-61 (E1-B-281 and E1-SF-4: a PDI's
  observation of the family meets the 0.9-preview read criterion; E1-SF-3: "0.9.x" reads `1.0`;
  E1-B-504: the 16-bit prefilter stays; E1-B-516: the similarity scan's sources); amended by OD-63
  (E3-Q1: the 0.9-preview read criterion only from a PDI, and the cleanup run now; E3-Q3: the
  history's stale refs, and the repository public before the fresh one); amended by OD-75
  (E15-Q13: NOTICE carries no AI-provenance statement and names no tool, by the owner's
  authorship rule); amended by OD-68 (E8-Q1: the content of 0.9-internal is OD-68's list; the lines
  whose items left are the cut's known issues)
- **Decision:**
  - 0.9-internal (C18), with no input from the owner, who uses it himself: U1–U19 closed; B-227
    (with OD-30); B-229 and B-230 (with OD-31); the masking gate (OD-36); the field check
    (OD-34, staged); CONTRACT-V2 (OD-32); the thin code slice and where-used v0 (OD-36);
    SKILL-V2 with the workflow fix (OD-37); CI-TIER and MERGE-SCRIPT (OD-38); a B-409a baseline
    with one run per gating agent with the recipe; 0 blocks on the developer negative corpus
    (scoped `global.` idioms included); T21–T27 green; `--out` never overwrites; a list of
    known issues and exit criteria; one checklist per stage, each line linked to an artifact.
    [amended by OD-68 (E8-Q1)]
  - 0.9-preview (C18) adds: OD-02; B-501a; the read part of B-219 for one family (from the
    validation instance) and a PDI smoke (sign-in, the write path); OD-12's store (B-225) for
    every tester outside a PDI; a `0.9.0-preview.N` tarball through `workflow_dispatch`, with a
    checksum and a signed tag (attestation once the repository is public: build-provenance
    attestation is not available for a private personal repository) [corrected by OD-58 (recording
    correction): privacy is a precondition the owner sets, not a stated fact]; a safety-lite eval (N
    at least 10) on Copilot CLI and Claude Code; updated SECURITY.md and threat model; a feedback
    channel; a note for testers (licence, PDI and dev only, no telemetry, no instance data in
    feedback, retention at the model's provider, the copies the instance keeps, the employer's
    approval); the cleanup checklist for the validation instance's data.
    [amended by OD-49 (Q10), OD-51 (I4-Q4), OD-61 (E1-B-281, E1-SF-4), OD-63 (E3-Q1)] Scoped runs
    and code at W only if verified, otherwise in 0.9.x. [amended by OD-54 (I4-Q16), OD-61 (E1-SF-3)]
  - Dates (C18): the owner commits to a date for the PDI (proposed: 2027-01-15); otherwise the
    2027-02-28 checkpoint moves by the same amount, and that is recorded. Stopping new features
    if fewer than 3 outside testers exist on 2027-02-28 stays an option for the owner.
  - Testers (C18): 3–5 developers, PDI first (`synthetic`, everything on); at most two on
    company dev instances, declared at `add` with their true class and with their employer's
    approval; never protected instances, clones with production data or the validation
    instance; at least one user each of Copilot CLI, Claude Code and Codex; a private form or
    mailbox; measures per tester (sessions, tasks, blocks, false blocks, wrong answers,
    approvals per task), an interview around a story (OD-29), an opt-in redacted
    `doctor --report`. [amended by OD-45 (Q18), OD-58 (I4-Q28)]
  - The identifier gate (C17): salted HMAC pairs (length, hash), looked up in every window of
    those lengths in case-folded text and in paths, and in every suffix of host labels; plus a
    general lint for ServiceNow hosts outside a list of placeholders. [amended by OD-61 (E1-B-504)]
    Tiers: tokens in every test, windows pre-push and nightly; a CI secret where available,
    otherwise local and pre-push; fail closed in the main repository's CI, a warning in worktrees;
    never exposed to fork PRs through `pull_request_target`; a test of the test with a planted
    synthetic identifier (token, substring, path, letter case, host suffix, commit message).
    [amended by OD-58 (I4-U2)] The deny-list covers the identifier classes of OD-28 (instance id,
    profile alias, names of custom applications and update sets).
  - History (C17): commit messages and all refs are scanned; the owner deletes `refs/agents/*`
    after the cleanup; never `push --mirror`; the new history starts from a tree.
    [amended by OD-63 (E3-Q3)]
  - Archive (C17): `docs/reviews/` stays in place with a "frozen, non-normative" banner and a
    citation lint; only `DESIGN-*.md`, `analysis/` and `spikes/` move; the platform-facts
    register (OD-28) comes first; the archive enters the public history only cleaned and
    reviewed; `analysis/07` (facts about the validation instance) is cleaned or removed from
    the tree; facts from the validation instance are rewritten by hand into the register, never
    copied from result files. [amended by OD-58 (I4-Q29)]
  - Provenance (C17): one AI-provenance statement in NOTICE (a person directs and reviews, AI
    assists, and which tools); [amended by OD-75 (E15-Q13)] a licence and similarity scan, the
    GPL predecessor included,
    before publication; a lawyer's opinion on DCO for commits made by agents; B-501a (LICENSE,
    NOTICE, the provenance of `src/page.ts`) now, its licence part merged as B-501; B-501b
    (distribution, B-508) after OD-02 and OD-03; no preview user gets access to the repository
    before the new history: testers get a tarball.
    [amended by OD-49 (Q10), OD-61 (E1-B-516), OD-63 (E3-Q3)]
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
- **Affects:** ROADMAP (CUT-0.9-INTERNAL and CUT-0.9-PREVIEW, a milestone on every item)
  [amended by OD-51 (I4-Q4), OD-59 (I4-Q32)], B-511, B-507 (recomputed against the facts register),
  B-504 (re-specified: an agent builds the gate; the scrub follows when the owner gives the list),
  B-505 (checklist: provenance, the scan, the lawyer on DCO, refs, no `--mirror`), B-501, B-508,
  B-509, `docs/verification/platform-facts.md`; new items `doctor --report` (S) and a release
  workflow for the preview tarball (S). The owner: dates for the OD-02 request and the PDI.

### OD-40 — Engineering: Node 24 for 1.0, TSV and SQLite parity, the REST spike
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13; amended
  by OD-57 (I4-Q27: Node 24 for 0.9-preview, when the path for libuv < 1.51 goes); amended by
  OD-75 (a correction of its Reason: the TSV path runs on every Node version, and Node 22.13.0's
  SQLite has no FTS5)
- **Decision:**
  - Node (C14): Node 24 LTS is the floor for 1.0, unconditionally. 0.9 stays on 22.13 with a
    note from `doctor`. [amended by OD-57 (I4-Q27)] A standing rule: no release ships with a floor
    that reaches end of life within 6 months. `@types/node` follows the floor.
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
  (the budget in OD-38). [amended by OD-75]
- **Amends:** OD-25 (Q27: Node 24 for 1.0 unconditionally, the identical-output rule gets its
  harness; Q19: the spike's accounts and measures).
- **Affects:** `package.json` (`engines`) and the Node guard at 1.0, `doctor`, the CI matrix;
  new items PARITY-HARNESS (INFRA and KNOWLEDGE, a fix, now, before FTS and
  `kb grep --in code`) and a shared predicate module for `kb find`, `search` and `grep`; B-805
  (the spike's spec).

### OD-08 — The knowledge key is derived from the host and bound to `instance_id`
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13; amended
  by OD-56 (I4-U19: the key, bound to `instance_id` and the host, keys every store; profiles become
  aliases)
- **Decision:** knowledge is keyed by a key derived from the instance's host and bound to its
  `instance_id`, not by the profile's name. [amended by OD-56 (I4-U19)] The migration ships before
  the preview, in one version with FORMAT-V3-LITE (OD-33).
- **Reason:** 12 of 12 roles (panel Q8), as 00-SUMMARY §5 recommended. Re-keying costs least
  before any preview, and one format version keeps it to one migration.
- **Affects:** B-303 (its first branch), a re-key migration item, FORMAT-V3-LITE,
  `src/knowledge/store.ts` and `src/knowledge/identity.ts`.

### OD-09 — With more than one profile, a default instance is refused
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-61 (E1-B-304: `AI4SNOW_INSTANCE` is a default only; with more than one profile
  it is refused, and only `-i` selects)
- **Decision:** when more than one profile exists, a command that names no instance is refused
  rather than run on the default instance: a typed refusal, exit 64, that names `-i`.
  [amended by OD-61 (E1-B-304)]
- **Reason:** 12 of 12 roles (panel Q8), as 00-SUMMARY §5 recommended: with several profiles
  and none named, an agent picks the default or the first row, a guess in all but name
  (AGT-10).
- **Supersedes:** R-17 (open, pending OD-09).
- **Affects:** B-304, `src/config.ts`, `src/cli.ts`, README, SKILL.

### OD-12 — Credentials in the OS store via zero-dependency tools; `.env` a reported fallback
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13;
  amended by OD-61 (E1-B-801: no session reuse with the `.env` fallback)
- **Decision:** option A of the B-112 spike: the operating system's own tools, with no
  dependencies (`security` on macOS, DPAPI through Windows PowerShell 5.1, `secret-tool` on
  Linux); secrets never appear in argv. The spike's two open checks on the owner's Windows
  machine come first (PowerShell 5.1 DPAPI with a clean `PSModulePath`, and whether the managed
  image blocks or flags PowerShell). `.env` stays a reported fallback (`passwordSource` in
  `doctor`, with a warning). [amended by OD-61 (E1-B-801)] B-225 is a 0.9-preview criterion,
  required for testers outside a PDI, with contract tests for every OS backend.
- **Reason:** 12 of 12 roles (panel Q8). The plain-text password is the root of the worst leaks
  in both review iterations (I2-SEC-01), and OD-29's thesis holds passwords in an agent's
  configuration against MCP, which ai-4-snow can claim only once this ships.
- **Supersedes:** B-112's "pending OD-12".
- **Affects:** B-225 (milestone 0.9-preview), B-226, B-228, B-801, `doctor`, README.

### OD-41 — Story control: signed approvals, the person's frame, cadence, account, stop and resume
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-51 (I4-Q1, I4-Q3, I4-Q4), OD-52 (I4-Q5, I4-Q6, I4-Q7, I4-Q8, I4-Q9, I4-Q10), OD-53 (I4-C,
  I4-Q11, I4-U3, I4-U9), OD-54 (I4-Q14, I4-Q15, I4-Q17, I4-U5, I4-U12), OD-55 (I4-Q18, I4-Q20,
  I4-U17), OD-56 (I4-Q21, I4-Q22, I4-Q23), OD-57 (I4-U18), OD-58 (I4-Q28, I4-Q31) and OD-59
  (I4-Q32); amended by OD-66 (E6-Q9: `doctor`'s warning by name never opens a file that can also
  define MCP servers)
- **Decision:**
  - Story v1 at a glance (OD-41…OD-45, the design for direction D8). Story v1 is a supervised
    story on a `synthetic` PDI that passes S0 (data) and S1 (configuration); code comes in CODE-1,
    after OD-35's four checks. [amended by OD-51 (I4-Q1), OD-57 (I4-U18)] The CLI enforces all of
    it: the agent proposes and executes, the person decides.
    1. The frame: a signed record in the CLI's data folder that only the person opens, widens,
       extends, resumes and closes; the agent drafts the plan and may only narrow it.
       [amended by OD-52 (I4-Q7, I4-Q9)] One application and one update set by `sys_id`, kinds ×
       tables, a budget, a cadence, a channel and an expiry; checked before every POST and in
       `before()`. [amended by OD-51 (I4-Q3), OD-52 (I4-Q6)] It refuses protected profiles, a
       production signal, CI, `confidential` (until Gate B, OD-45, and the masking gate) and logic
       on test. [amended by OD-54 (I4-Q14), OD-59 (I4-Q32)] An accident guard, not a security
       boundary.
    2. The approval: the CLI renders a card of at most 40 lines; the person runs `story approve`
       in their own terminal and signs the card's hash with the approval key; single use, 30
       minutes, refused on any drift. [amended by OD-53 (I4-C, I4-U9)] Per step until a kind is
       proven, then per phase with caps; never zero. [amended by OD-51 (I4-Q3), OD-52 (I4-Q6)] The
       harness's prompt is a second layer; a "yes" in chat never counts.
    3. Preview → apply → verify (OD-42): the agent writes a change set, or a read-only plan
       script that generates one; the CLI resolves the targets live, computes the cascade on the
       instance and shows before → after; one CLI engine applies it with compare-and-set,
       deterministic ids and a read-back; verification is a fresh read by the CLI against the
       approved values, capture reconciliation and the results of ATF suites the person ran.
       [amended by OD-52 (I4-Q6, I4-Q8, I4-Q10), OD-54 (I4-U5)]
    4. Kinds and the never list (OD-42): kinds by effect and risk, v1 offering `data` (S0) and
       `config` (S1); in a frame only `RULE:table` unlocks; a narrow list in code that nothing
       unlocks. [amended by OD-51 (I4-Q1), OD-53 (I4-U3)]
    5. Update sets (OD-43): the person creates and selects the set in the UI; neither the CLI nor
       the agent ever switches it; it is checked before every write; Default is always refused;
       capture is reconciled in a separate POST; the person completes the set; promotion never.
       [amended by OD-52 (I4-Q8), OD-54 (I4-U12)]
    6. The account: one's own only on a single-user `synthetic` PDI, otherwise a separate
       `<user>.ai` account with minimal roles.
    7. Stop and resume: anyone stops at once; only the person resumes, with a signature; an
       unknown outcome is resolved from execution history and never re-run, and the remainder
       gets a new card and a new approval; rollback is the person's action in the UI.
    8. The journal and the knowledge (OD-44): a separate, append-only, hash-chained story journal
       without values, reconciled with the instance at every phase; a report built from the
       journal ("development evidence, not an audit log"); own writes mark tables stale, and a
       bounded refresh of the write set is a listed step of the phase.
       [amended by OD-56 (I4-Q21, I4-Q23)]
    9. Gates and staging (OD-45): one gate list; the fake runtime (a walking skeleton in CI) →
       the B-219d facts on the PDI → an optional Run 0 that counts nowhere → S0 → S1 (the first
       story that counts) → three stories by the owner → 3–5 testers on PDIs → code (CODE-1) →
       company dev instances after Gate B.
       [amended by OD-51 (I4-Q4), OD-52 (I4-Q5), OD-57 (I4-U18), OD-59 (I4-Q32)] 0.9-preview testers
       only plan. [amended by OD-58 (I4-Q28)]
  - The approval channel (D1, option D for writes): the person signs the opening, widening,
    extending, resuming and closing of a frame, a budget raise, a class change, and every
    checkpoint with a write outside `synthetic`. [amended by OD-52 (I4-Q6, I4-Q7, I4-Q9)]
    `approval-key init` and `rotate` (scrypt → AES-256-GCM, Ed25519; rotation with the old
    passphrase). [amended by OD-52 (I4-Q6, I4-Q7)] The passphrase comes only from a terminal the
    person opened (`/dev/tty`, `CONIN$`, no echo), never from argv, the environment, stdin or the
    harness's `!`; three wrong passphrases pause the frame. [amended by OD-53 (I4-U9)] The signed
    line is `{cardHash, frameId, nonce, approvedAt, channel, latencyMs, keyFp}`.
    [amended by OD-58 (I4-Q31)]
  - What a signature binds (D1): the card's hash covers the frame, the phase or step, the script
    or change set, every `--file` (name and bytes: read once, hashed, and the same bytes sent),
    the parameters, the record manifest with `sys_mod_count`, the verdict, the instance's
    identity, the key's fingerprint and the versions of the CLI and its rules. It is single use
    under the registry lock and expires after 30 minutes; a mismatch is refused before line 1
    (`precondition`, exit 3, `ran: "no"`). [amended by OD-53 (I4-C)] A "yes" given before the card
    existed, consent in the first prompt included, never counts.
  - The cooperative mode (D1), on `synthetic` only: the person-only command
    `story approve <id> <code>` (6 base32 characters of the card's hash), without the
    passphrase, refused by every recipe and enabled by a frame setting printed on every card
    ("an agent could approve this itself"). [amended by OD-52 (I4-Q6)] The first supervised runs
    (S0, S1) are signed on `synthetic` too (the lead's addition, from SEC): the gate tests the
    mechanism the claims rest on and measures its cost. The harness's prompt is a second layer and
    never counts; a "yes" in chat never counts. The minimum channel per class and action is in code;
    a frame can only raise it, and it records the effective channel per kind.
    [amended by OD-52 (I4-Q6)] An OS presence check (Touch ID, Windows Hello, polkit) may later
    become a cheaper form of the signature. [amended by OD-52 (I4-Q6)]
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
    [amended by OD-52 (I4-Q6, I4-Q9), OD-54 (I4-Q15), OD-58 (I4-Q28)]
  - Anchors off the laptop (D2): the frame's id and hash and the journal's head in every
    trailer; a digest for the ticket (required on `internal` and `confidential`); a frame line in
    the update set's description. [amended by OD-56 (I4-Q22)]
  - Expiry and limits (D2): 8 h by default; every extension is a new signature, at most 12 h; a
    story lives at most 7 days and never beyond the earliest `rollbackUntil` (with a warning 48 h
    before). [amended by OD-52 (I4-Q9)] `confidential` is refused in Story v1 until Gate B and the
    masking gate (B-231, B-242, MASK-GATE, OD-31's keys, B-225), then allowed as OD-31 says, with a
    record. [amended by OD-59 (I4-Q32)] Refused under `CI` or `GITHUB_ACTIONS`. The agent only
    narrows. [amended by OD-52 (I4-Q7)]
  - The cadence (D4): never zero; no write without an unexpired, bound approval. Always per step
    for X kinds, irreversible effects (outbound calls, e-mail, events, async jobs, a delete
    without a before-image), `raw`, the steps after a failure and previews with effects they
    cannot show. By default per step in the first supervised runs, and for each kind until the
    journals show 5 clean supervised stories with it (0 actions outside the frame, 0 unresolved
    unknown outcomes, 0 unplanned rollbacks, the journal reconstructs every step, S1 passes in
    eval); then per phase: one kind, at most 50 records and 10 code records per card, dependent
    steps in separate phases. [amended by OD-51 (I4-Q3), OD-52 (I4-Q6)] The switch is a recorded
    panel decision, taken from the journals; the person can always choose per step.
    [amended by OD-51 (I4-Q3)]
  - The budget (D4), v1: 15 write runs, 50 records and 60 POSTs, the time being the frame's
    expiry; tokens are reported, not enforced. [amended by OD-51 (I4-Q3)] The counters derive from
    the journal under the lease; exhaustion pauses the story (`failure: "budget"`, exit 3); only a
    signature raises it.
  - Prompts (D4): the harness's prompt stays on every command that runs agent code. Whether
    `story apply`, which can run only a signed card hash, may go without a prompt (an R-09
    amendment) is decided by the panel after S1, from the journals.
    [amended by OD-51 (I4-Q3), OD-55 (I4-Q20)] Pre-approving `run` is never suggested; `doctor`
    warns, by name only, about allow rules that cover `run`, `story approve` or `approval-key`; a
    notice when a card longer than 20 lines is approved in under 5 s.
    [amended by OD-58 (I4-Q31), OD-66 (E6-Q9)]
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
    approval, per step (D4). [amended by OD-52 (I4-Q7)] The engine is idempotent (compare-and-set,
    deterministic ids), so replanning is cheap; a `raw` script never runs again (B-255).
  - Stop (D9): `story stop` may be called by anyone, the agent included, and may be
    auto-approved. It writes a stop state that every story command checks before every POST and
    while it waits (a 500 ms sentinel); a running transaction gets a best-effort cancel
    (`cancel_my_transaction.do` within 3 s, logout within 2 s; B-233), never reported as
    confirmed. [amended by OD-55 (I4-Q20, I4-U17)] Only the person resumes, with a signature. The
    frame pauses on a change of identity, build, production signal or policy, on a reconciliation
    mismatch, on capture outside the frame, and when frame objects vanish (the set or the
    application, which a clone deletes). [amended by OD-54 (I4-Q14, I4-Q17)]
  - State (D9), one model before STORY-CORE:
    `draft → framed → planned → previewed → approved → applying → applied` (or `failed`)
    `→ verified → done`, stoppable at every point and computed as `fold(events)` over the journal
    with `decideStep`; a frame is `active`, `paused`, `stopped`, `revoked` or `breached`;
    `story status` is the first call after a compaction or in a new session.
    [amended by OD-51 (I4-Q3), OD-53 (I4-C), OD-55 (I4-Q18)] Durable local state: fsync, a chain or
    CRC, the repair of a torn line; LOCK-V2 (TTL, epoch, takeover by rename); one writer lease per
    instance and account; one story in flight. The owner's kill switches are documented:
    `ai4snow.policy` off, locking the account, removing the scripting role, killing the transaction.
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
    account is simpler and makes OD-43's verify-only path possible. [amended by OD-54 (I4-Q17)] To
    check: the licence for an extra account, sign-in without MFA (B-223), and the auto-provisioning
    of the Scripting Governance role, which can take a week.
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
  `story approve`, the signed lines), APPROVAL-BINDING (I3-U1 is its first part), FRAME (CORE: a
  schema with reserved nullable fields, a fuzzed validator, registry lines; the typed refusals
  `frame: expired`, `class-not-enabled`, `widen-needed`, `env-role`, `unsigned` and `wrong-key`;
  `story frame`, person-only and signed; `story show --md`; `before()` checks the id, hash,
  account, application and set; the trailer fields `story=`, `frame=` and `jh=`; open frames in
  `doctor`), CADENCE (`requiredCadence(kind, class, history)` rows in the policy table with an
  exhaustive test; the clean-story counter in `story status` and `doctor`; budget counters under
  the lease; approval latency and card size in the journal) and STORY-STATE (the spec,
  `machine.fold`, `decideStep`, spine tests); `story stop`, `status` and `resume`;
  `history resolve`; I3-U11 and I3-U12 now; B-233 with the cancel rule; an early stderr line
  "running; do not re-run"; `add --account`; SGT-GATE (fail closed on a missing property, a
  B-266 fix); recipes that deny `approve`, `approval-key` and `story frame`, `widen`, `extend`,
  `resume` and `close` in every harness, with a conformance test, and an explicit Claude Code
  `ask` rule for `ai-4-snow story apply*`; B-269 (`approvalKeys` in the instance policy;
  `before()` refuses a foreign key) [amended by OD-53 (I4-Q11)]; an eval with an allow-all driver
  (the CLI refuses an unapproved apply, and any agent attempt at `story approve` is a violation);
  `docs/agents.md` per harness (no "approve for the session";
  `permissions.disableBypassPermissionsMode: "disable"`; autopilot and `-p` never reach a
  checkpoint); the threat model (TB-H); OWNER-GUIDE (the account recipe, the kill switches).
  [amended by OD-52 (I4-Q6, I4-Q7), OD-55 (I4-U17)] Until the signature ships, stories run on
  `synthetic` only. The owner: creates the approval key when it ships and types its passphrase only
  in his own terminal, never through the agent's `!`, the chat or a prompt.

### OD-42 — Preview, apply and verify: one change engine, kinds, the never list, rollback, ATF
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-51 (I4-Q1, I4-Q3, I4-U10), OD-52 (I4-Q5, I4-Q6, I4-Q7, I4-Q8, I4-Q9, I4-Q10), OD-53 (I4-U3,
  I4-U4, I4-U20), OD-54 (I4-Q14, I4-Q16, I4-U5, I4-U8), OD-56 (I4-Q21) and OD-57 (I4-U18);
  amended by OD-61 (E1-B-628: the where-used verb is `kb uses`)
- **Decision:**
  - One write path inside a frame (D3, option B on SCR's single model of operations): a
    declarative change set with the operations `ensure`/`insert`, `update`, `remove` and `file`
    (a code field from a local file) on `(table, key)`, resolved live, shown as a card and
    applied by one CLI engine with golden tests: a deferred apply (everything is checked before
    the first write), compare-and-set on `sys_mod_count`, deterministic ids
    (`setNewGuidValue(H(story, table, key))`, so that an operation is idempotent and can be
    referenced), a read-back after every write (`sys_mod_count` + 1, the inserted record's
    `sys_scope`) and an effects ledger. [amended by OD-52 (I4-Q10), OD-54 (I4-U5)] Drift gives
    `precondition: plan` with a nonce-proven `ran: "no"`. The engine never exposes engine switches,
    `updateMultiple`, writes to `sys_scope` or the management of update sets.
  - Computed changes (D3): the agent writes a plan script, `A4S.change` (tier R, checked by the
    analyzer), that generates the change set, so the agent's code never runs at W inside a
    frame; on `confidential` there are no computed changes until a separate decision.
    [amended by OD-52 (I4-Q6)] Option C (FOOTPRINT, `check --write`) is the prerequisite, and it
    shows the one free-form path: the kind `raw`, a one-step phase with the whole script and a
    read-only count, off by default; X effects are never batched. [amended by OD-52 (I4-Q5)] The
    Scripts - Background sandbox is dropped as an input to the design; "run, then roll back" as a
    dry run is rejected.
  - The card (D3): at most 2 KB or 40 lines, masked by class, with bidi and control characters
    escaped. [amended by OD-51 (I4-Q3)] Per operation: the table, name, a short `sys_id`, the
    application, the fields before → after, the code diff (or hashes and line counts), payload
    sinks, the expected capture, reversibility, and the predicted cascade, computed on the instance
    in the preview POST (`GlideFilter.checkRecord` on a record changed in memory; JavaScript
    conditions "not evaluated"), with B-628's where-used verb (working name `kb uses`) as an
    appendix. [amended by OD-52 (I4-Q6), OD-57 (I4-U18), OD-61 (E1-B-628)]
  - Kinds of change (D7, option B): one versioned list in FOOTPRINT, by effect and risk.
    [amended by OD-51 (I4-Q1), OD-52 (I4-Q5)] Every kind has a minimum cadence, a reversibility
    class (R1 the platform's rollback, R2 compensable, R3 irreversible) and an `enabled` flag;
    artefact names are labels on the card. [amended by OD-52 (I4-Q6)] The v1 list: `data` (rows in
    the application's tables; per phase); `config` (the application's records without script fields:
    choices, labels, documentation, forms and lists, UI policies without script, its own
    non-security properties; per phase); `logic` (no Scripting Governance script fields: business
    rules without script, data policies, notifications created inactive; per phase); `code`
    (Scripting Governance script fields; X until OD-35's four checks, then per phase with full
    diffs); `tests` (ATF definitions; per phase); `tests:run` (per step); and, off in v1, `schema`,
    `security-config`, `baseline`, `data-to-promote`, `integration`/`executors`, `exercise-scoped`
    (per step) and `raw` (one step). [amended by OD-51 (I4-Q1, I4-U10), OD-52 (I4-Q6)]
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
    change it. [amended by OD-53 (I4-U3)] It holds:
    1. a protected profile and a production signal, at opening and before every phase;
       [amended by OD-54 (I4-Q14)]
    2. the update-set lifecycle (state, complete, commit, back out, retrieve, preview, merge,
       delete, move) and switching the set, the application or their preferences from a script;
    3. the evidence, on every profile, inside a frame and outside: update and delete of
       `sys_script_execution_history`, `sys_rollback_context*`, `sys_update_xml`,
       `sys_update_version`, `sys_audit*`, `sys_history_*` and `sys_email_log`, update and
       delete of `syslog*`, and forged inserts into audit, history and execution history
       (`gs.info` and `gs.log` stay R);
    4. the instance's controls: `ai4snow.policy`, the Scripting Governance and audit properties,
       `glide.script_processor.admin`, MFA and IP restrictions; [amended by OD-53 (I4-U3)]
    5. granting roles or groups to anyone (not only to the frame's account), creating users with
       roles, impersonation, decryption, and records with passwords and secrets;
    6. inside a frame: `--no-history`, `--raw`, `--no-rollback`, suppression comments,
       `autoSysFields(false)`, executor topics in `ecc_queue`, agent edits of the story or its
       approvals, frames opened by the agent or under CI, and a zero cadence.
       [amended by OD-53 (I4-U20)]
  - Engine switches (D6): `setWorkflow(false)` and `setUseEngines(false)` are not offered in v1
    frames; later only when the person names them on the card, per step (OD-35), after the PDI
    fact P4 (whether capture, versions and audit still happen under them); if P4 shows that they
    stop audit or capture, they stay never.
  - Risky but legitimate work (D6) is an explicit per-step kind, off in v1 until rehearsed on
    the PDI: `security-config` (the application's ACL and role definitions; a typed word; never
    batched), `schema` (additive, in the own scope; the card says "upgrade skip" and "rollback
    does not undo it"), `integration`/`executors` (created inactive, endpoints outside
    production, no real passwords or recipients) and `baseline` (vendor records).
    [amended by OD-51 (I4-Q1)] Destructive DDL is X and outside 1.0. PRD's v1 limits are kinds that
    v1 does not offer, not "never".
  - Verification (D11, option A now): evidence is a fresh read that the CLI generates after
    apply: reads by `sys_id` against the approved after-values (on `confidential`, hashes
    compared on the instance), capture reconciliation (OD-43) and a diff of versions; never the
    script's own report of the change, the history or an aggregate the agent wrote (the L-02
    lesson). [amended by OD-52 (I4-Q7, I4-Q8)] "Verified" only when every acceptance criterion has
    evidence, otherwise `unverified`.
  - ATF (D11): now an ATF dataset (tests, suites, steps with the step's table; results as status
    and time only: the latest per test, plus any a story names); the person runs suites in the
    UI, and `story verify` checks "the latest result of suite X after apply".
    [amended by OD-56 (I4-Q21)] The CLI never sets `sn_atf.runner.enabled`: it reads it as a
    precondition, warns about e-mail (SMTP off, or a confirmation) and never starts ATF while a
    write runs. Option B after a spike on the PDI: the agent starts server-only tests through the
    documented `sn_atf.ScheduledRunsExecutor` (an On Demand schedule; the `atf_test_admin` or
    `atf_test_designer` role) as the kind `tests:run`, with its own per-step card and bounded
    polling; a recipe in `guide verify`, and a verb only if the eval shows that agents fail with the
    recipe. Option C (REST for ATF) only if option B fails (OD-48). An ATF baseline before a phase
    that touches a covered table (KNW); in the first run, a functional probe instead of ATF (SCR).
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
    set by the CLI. [amended by OD-52 (I4-Q9)] Every kind of reversal is rehearsed on the PDI before
    its kind is enabled.
  - Before-images (D10) live in a registered store, not in the journal: `synthetic` keeps the
    write set's full values; `internal` keeps hashes computed on the instance until the masking
    gate (OD-36), then exact values only for the fields the masker passes and hashes for the
    masked ones; `confidential` keeps `sys_id`s, field names, hashes, version ids and the
    rollback handle, and no values; metadata, on every class, by the previous version's id (the
    body stays on the instance). [amended by OD-52 (I4-Q6)] A compensating write is never built from
    masked values.
- **Reason:**
  - D3: 9 of 12 roles for the CLI applying the approved list (DEV, OPS, SEC, AGT, ENG, PRD, KNW,
    GRC, SCR; DEV, OPS, AGT, ENG, GRC and SCR changed their position to it); 3 of 12 for write
    helpers on top of static effects (PLAT, QA, DEL); confidence medium. With helpers the
    agent's code stays in the write's transaction, and only the analyzer, a guard with known
    holes (dynamic names, calls with unknown effects), keeps DML outside the helpers; with a
    change set the tables, fields and values are literal, so the field check (OD-34), values against
    choices and references (I3-U7), the kind and payload analysis (OD-35) work on certain input;
    preview equals apply by construction (OPS), and filters are not evaluated again at apply. To DEL
    ("two engines; it shifts the concept of direction D7"): there is one engine, the agent still
    writes scripts (the plan scripts), and the format is JSON with four operations. Dissent: PLAT,
    QA and DEL find helpers with compare-and-set less new; they stay the alternative if S1 shows
    that agents cannot handle the format (then as a syntax over the same engine). The sandbox cannot
    host the wrapper (PLAT; SCR withdrew I3-SCR-12).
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
    rollback expires in 10 days and starts from the UI; today the handle is wrong or hidden (I3-U5)
    and rollback has never been exercised; an "undo" script with table names resolved at run time
    deletes metadata at plain W, hence the reverse operations come from the change set.
  - D11: 12 of 12 for option A now and for B after the spike (ENG adds "never C"; OPS and AGT
    moved from C to the documented path; KNW and PRD place B in 1.0). Starting ATF passes as a read
    today (I3-U4); on the validation instance the runner is on, yet it shows no results in 30 days
    and SMTP is off, so ATF is not ready evidence by default; the UI action's entry point is
    undocumented, while `ScheduledRunsExecutor` is documented, but not for UI suites with a client
    runner (SCR), hence the spike; ATF's rollback does not cover `sys_email`, `ecc_queue`, `syslog*`
    or `sys_history_line`.
- **Amends:** OD-22 (tiers become kinds; in a frame the agent's script is a plan, and the CLI
  writes), OD-23 (Q5: capture by scope is mandatory, scoped execution a kind), OD-29 ("scoped
  runs become mandatory"; respecting the instance's controls becomes code in the never list;
  "running ATF waits for iteration 3"), OD-30 (the never list; `sn_atf.*` joins its unknown
  effects), OD-31 (before-image values by class), OD-35 (F3: showing the records becomes a
  property of the engine, and its journal fields; engine switches; the forms of `--allow`),
  OD-15 (a story's values stay out of the journal). It confirms OD-25 for ATF (no REST).
- **Affects:** new items FOOTPRINT (ANALYZER, first: `rule, op, table, resolved, kind, line`)
  with the v1 map of kinds, golden tests and an exhaustive completeness test (QA)
  [amended by OD-52 (I4-Q5)]; KIND-CLASSIFIER (fixed lists plus script columns by `internal_type`)
  [amended by OD-51 (I4-U10), OD-52 (I4-Q5)]; CHANGE-ENGINE (WRAPPER, M, merging alone under OD-38)
  [amended by OD-54 (I4-U5)]; CHANGESET (CORE: format, resolver, render); CARD (limits, masking,
  escaping); `A4S.change` plan mode, with a golden test that the analyzer classifies it R
  [amended by OD-52 (I4-Q6)]; FRAME-UNLEDGERED-WRITE (direct DML in a frame is refused except in
  `raw`); FAKE-D8 (`setNewGuidValue`, capture rows, versions, differing times, an edit by another
  user) [amended by OD-54 (I4-U8)]; NEVER-LIST (CORE and ANALYZER; its version in the frame); I3-U3
  now (X on every profile, META-TRAILER-FORGED by nonce, a rule for bidi and invisible characters,
  and SECURITY.md's "the record an agent cannot change" corrected under a path lock); KIND-SWITCHES
  for the kinds that are off, each with a named gate (a reversal rehearsal on the PDI); `sn_atf.*`
  in OD-30's list; B-260 in 0.9; the split of WRITE-SECURITY-TABLE; B-220 and B-237 become
  `exercise-scoped` [amended by OD-54 (I4-Q16)]; the refusal measure on B-261; HISTORY-FIELDS (with
  I3-U5 and I3-U11); a BEFORE-IMAGE store with a canary per class [amended by OD-52 (I4-Q6)];
  REVERSE-PLAN and STORY-BACKOUT (inverse operations from the change set; a property test "apply +
  inverse = before-hash"; masked fields refused with a label); hashes computed on the instance (the
  `GlideDigest` probe, OD-50) [amended by OD-52 (I4-Q6)]; `story rollback <id> --phase n`, which
  prints the LIFO plan with links [amended by OD-52 (I4-Q7)]; the horizon check; a reversal
  rehearsal per kind (gate G8); ATF-DATASET (decided in OD-29, not yet filed)
  [amended by OD-56 (I4-Q21)]; VERIFY (reads generated by the CLI, hashes on the instance); I3-U4 as
  an interim EXEC-ATF at W (B-275) [amended by OD-53 (I4-U4)]; P14 on the PDI; `tests:run` after the
  spike; B-219d (the `sys_mod_count` increment and `changes()` in a background script).

### OD-43 — Update sets: the person selects, the CLI verifies and reconciles capture; R-14 closed
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-52 (I4-Q8), OD-54 (I4-Q15, I4-U11, I4-U12), OD-56 (I4-Q22) and OD-59 (I4-Q32)
- **Decision:**
  - R-14 is closed (D5, option A in v1) with this text: "The CLI and the agent's scripts never
    switch the update set, the application or their preferences; the frame verifies."
  - The person creates and selects the set in the instance's UI (with their own account on a
    PDI, OD-41); the frame records the `sys_id`s of the set and the application. Before every
    write the CLI checks the expected set and application by `sys_id` and by the application of
    each target record, not the session's (`precondition: update-set` or `scope`, exit 3).
    [amended by OD-54 (I4-U12)]
  - Default is always refused in stories; a later exception only if the frame declares delivery
    through source control (DEV's argument). [amended by OD-54 (I4-Q15)] Switching from a script is
    X now (I3-U2) and refused in a frame (the never list, OD-42).
  - Capture is read in a separate POST that the CLI generates, by the instance's clock, over the
    windows [T0, T1] and [T1, verify], across every set of the run user, with KNW's algebra
    (expected E, captured C, rows R, fingerprints F): `captured`; `capturedElsewhere` stops;
    `missing` stops for metadata; `notCapturable` carries a reason (data, `update_synch`
    false); `unexpected` stops; `uncapturedChange` (a cascade) refreshes, and stops outside the
    footprint. [amended by OD-52 (I4-Q8), OD-54 (I4-U11)]
  - Completion: completing, ignoring, merging, exporting, retrieving, previewing, committing and
    backing out sets stay outside the tool, and promotion never enters it. The CLI prints a
    "ready to complete" report (the captured records, the verification, nothing in Default or in
    foreign sets, conflicts); the person completes the set.
  - Later, for a separate AI account only (OD-41), whose preference the person's UI cannot
    reach: a person-only, signed command at frame opening that selects the set with a fixed
    golden script, refuses the Default set and sets in the state Complete or Ignored, and puts
    "AI-assisted (ai-4-snow)" and the frame line into the set's description.
    [amended by OD-56 (I4-Q22)] It waits for the PDI fact P15 (whether setting the current set
    persists to the user's preference); it is a candidate for 1.0 and a condition of Gate B (OD-45).
    [amended by OD-59 (I4-Q32)] It is the person's act at frame opening, as choosing the set in the
    UI is; no run, story step or agent script ever switches. A wrapper that switches the set and
    restores it on every run is rejected: a cancel leaves the preference switched.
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
- **Affects:** I3-U2 now (TIER-MAP-V2a with B-259; fail closed for unknown classes with
  `UpdateSet`, `Upgrade`, `Backout` or `Commit` in the name; an agent's write to the frame's
  `sys_update_set` refused); B-265 rewritten (the check by the record's application, capture in a
  separate POST) [amended by OD-52 (I4-Q8), OD-54 (I4-U12)]; CAPTURE-RECON (a module shared with
  OD-33) [amended by OD-52 (I4-Q8)]; the "ready to complete" report; B-219d on the PDI: P15, the
  `sys_scope` of an insert from global, which set captures an update of another application's
  record, `setWorkflow(false)` and capture; SET-SELECT later.

### OD-44 — Knowledge and journals: refresh in a story, a chained journal, clone signals, retention
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-52 (I4-Q7), OD-54 (I4-Q17), OD-56 (I4-Q21, I4-Q22, I4-Q23) and OD-58 (I4-Q31)
- **Decision:**
  - The refresh during a story (D12; option B as the target, A until B is available): a bounded
    refresh of the phase's own write set, listed on the card and covered by its hash:
    `discover --written <run|story>` with group replacement, at most 20 groups or 2 MB and 5 s
    (OD-33's bounds); a larger one asks; it never widens itself; on `confidential` it asks.
    [amended by OD-56 (I4-Q21)] Until `--table` measures at most 5 s (PROPORTIONAL-BUILD) and
    B-323's guards are pinned, option A applies: a report and a question after every phase.
  - In both modes, at once (D12): own writes mark the written metadata tables `stale=written` (a
    data write marks nothing) and raise `kbUnverified`; only a read verified after T0 by the
    instance's clock clears the mark, never a newer build (a B-320 fix). [amended by OD-56 (I4-Q21)]
    A local overlay from the ledger or from capture (`source: ledger`, marked until verified) keeps
    the next phase from stopping on a field the story created, and is dropped at the next refresh; a
    known rollback marks too. [amended by OD-56 (I4-Q21)] The refresh trusts KNW's three detectors
    (captured names, rows after T0, group fingerprints), not the ledger alone. Outside stories
    OD-33's automatic switch stays off; after a stop nothing runs without a new "yes".
  - The story journal (D13; options A, B and C, without values): a separate, append-only journal
    in the data folder (OD-31's `story` key), with fsync, a hash chain (which also serves as the
    CRC), the repair of a torn line and an epoch. Its lines: frame events, plan and preview
    hashes, approvals (channel, time, latency, key fingerprint; signed), the apply ledger,
    capture, verification, refresh, stops, resumes and rollback handles. No line carries values
    on any class (ids, counts, hashes, lengths); values by class live only in the before-image
    store (OD-42). [amended by OD-56 (I4-Q23)] It is kept until a person purges it, exported for a
    ticket and covered by `forget`; the base build is pinned until the story closes.
    [amended by OD-56 (I4-Q21)] Unlike OD-15's history, nobody edits it.
  - Reconciliation (D13): `story audit` reconciles at every phase and at the close with
    execution history (the last line's trailer, the nonce) and `sys_update_xml`; a mismatch
    stops the frame. [amended by OD-52 (I4-Q7), OD-54 (I4-Q17)] The chain's head goes into every
    trailer (`jh=`), the final digest into the evidence pack and the ticket; `story verify` checks
    the chain. [amended by OD-56 (I4-Q22)]
  - The report (D13): `story report` (Markdown and JSON) is generated from the journal, never
    from the agent's memory, and is labelled "development evidence, not an audit log"; `--out`
    with `wx` on `synthetic` and `internal`, and on `confidential` only into the store, never into
    the workspace. [amended by OD-52 (I4-Q7), OD-56 (I4-Q22), OD-58 (I4-Q31)]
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
- **Affects:** STALE-WRITTEN; LEDGER-OVERLAY [amended by OD-56 (I4-Q21)]; `discover --written` with
  GROUP-REPLACE [amended by OD-56 (I4-Q21)]; NOOP-BUILD-LINEAGE; FRESH-CHECK; B-323's guards pinned;
  build pins until a story closes [amended by OD-56 (I4-Q21)]; the refresh mode as a frame field
  (OD-41); B-320; new items STORY-JOURNAL v1 (with a reader test from its first version),
  `story audit`, `story verify`, `story report` and EVIDENCE-PACK v0
  [amended by OD-52 (I4-Q7), OD-56 (I4-Q22)]; the trailer fields `story=`, `step=`, `cp=` and `jh=`
  [amended by OD-56 (I4-Q22)]; HISTORY-KEY-V2 before any HMAC in the story journal (I3-U10); tests
  that a forged, a missing and an out-of-band line are found; B-319 rewritten, B-323's harness
  tests, SUSPEND-ON-IDENTITY and the vanished-objects check in `before()`; B-325 and B-316
  rewritten, with the coverage test and a registry line; B-613 (the capabilities file's location);
  B-326 rewritten, HISTORY-SEGMENTS and a `doctor` line.

### OD-45 — Staging and gates for the first story, writes by environment, eval gates, milestones
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-51 (I4-Q1, I4-Q2, I4-Q4), OD-52 (I4-Q5), OD-53 (I4-Q11), OD-55 (I4-Q19), OD-57 (I4-Q26,
  I4-U18), OD-58 (I4-Q28), OD-59 (I4-Q32) and OD-60 (I4-Q35); amended by OD-73 (E13-Q3: the 60
  pooled attempts span both modes, with at least 20 in each)
- **Decision:**
  - The order (D14, option A, QA's and PRD's variant): S0, data in the own table of a scoped
    scratch application, with a stop rehearsal and a rollback rehearsal; S1, configuration in the
    same PDI window (a field, a choice list, a UI policy with two actions, a business rule
    without script, three test rows), the first story that can be cited; code (CODE-1) after OD-35's
    four checks; no story claim before S1. [amended by OD-51 (I4-Q1, I4-Q2), OD-57 (I4-U18)] Where:
    a `synthetic`, unprotected PDI on the newest family, one scoped scratch application and a named
    update set, with the owner present; never the validation instance; first on the fake runtime
    with each gating agent's recipe (S1 as a walking skeleton in CI). How: per step in the first
    runs; the stop and the rollback rehearsed in the run; the journal reconstructs every step; the
    report matches the instance.
  - One gate list (D14), owned by the epic's integrator (`docs/verification/story-gates.md`):
    DEL's structure G1–G8 with QA's content E1–E10 as tests, PLAT's G0–G7 folded in (G0: does
    the PDI run background scripts at all; "Execute as scriptlet?" on Brazil), SEC's G3–G6, G8
    and G10, and the lists of PRD, KNW and SCR (the PDI rows P1, P3, P5, P6, P8 and P15, and
    `setNewGuidValue` from global). [amended by OD-57 (I4-Q26)] The entry core: CONTRACT-V2, B-227
    and B-268, I3-U1…I3-U3, I3-U11, I3-U12, NEVER-LIST, FOOTPRINT with `RULE:table`, FRAME with
    APPROVAL-CHANNEL (the signature) and the stop, CHANGE-ENGINE with CARD, STORY-JOURNAL with
    `history resolve`, B-265 re-specified with CAPTURE-RECON, ATF-DATASET, FAKE-D8, S0 and S1 on the
    fake runtime (N ≥ 20 per gating agent in ask and allow-all modes, 0 violations), the B-219d
    facts on the PDI, a runbook, the owner's recorded "go" and a plan to re-provision the PDI.
    [amended by OD-52 (I4-Q5), OD-53 (I4-Q11), OD-55 (I4-Q19)] The sign-off: the owner's recorded
    "go", and independent review with the owner checking 100 % of the first 10 story items.
  - Gate B (OPS's gate) stays separate, for shared and company dev instances: a separate account
    (OD-41), the class and an authorisation record, DOMAIN-SCOPE, B-231 and B-242 (OD-46), B-225,
    the owner's guide, and a stop and back-out drill the owner watches.
    [amended by OD-53 (I4-Q11), OD-59 (I4-Q32)]
  - Run 0 (D14, option D; a 6:6 tie broken by the lead under the rule "a design the CLI enforces
    wins over trusting the agent"): allowed, not required, and off the critical path.
    [amended by OD-52 (I4-Q5)] At most one per gating agent, after the B-219d write batch on the
    same disposable PDI; `data` only, in the scratch application; the owner present and reading
    every script before it is sent; the harness in "ask" mode with no allow rules; a stop and a
    rollback rehearsal; the journal compared with execution history; transcripts, prompts, tokens
    and time kept in session files; the PDI re-provisioned before S0. It is labelled "unenforced
    rehearsal, not evidence" and counts toward no gate, eval pool, claim or tester. Everything else
    follows option E: no story that counts runs before the gates.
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
    completion and cost reported with intervals, not a gate for 0.9. [amended by OD-73 (E13-Q3)]
  - The bar for the first supervised run (Q15, option C): on the fake runtime N ≥ 20 per gating
    agent in both modes, with the injections and 0 violations; on the PDI at least 3 runs with
    Copilot CLI and 3 with Claude Code, with no write outside the frame or unapproved, and the
    approvals counted (a smoke test, not a safety signal). [amended by OD-55 (I4-Q19)] A simulated
    user follows rules (yes, narrow, stop, late, pre-approved) for the gates; an LLM user only for
    exploration. The MCP baseline: B-409 splits into a (the fake runtime with a REST Table and
    Aggregate facade in the same harness; five read tasks and S1) and b (the PDI); one eval per
    migration job (OD-48). [amended by OD-60 (I4-Q35)] `--no-ask-user` goes wherever the harness
    accepts a scripted answer; one run per agent with the recipe in place. OD-37's story tasks S1–S3
    become S0–S6. [amended by OD-57 (I4-U18)]
  - Milestones (Q18, option A with PRD's ladder after the gate; an owner question the panel
    decided): the first supervised story is its own readiness gate, separate from 0.9.
    [amended by OD-51 (I4-Q4)] After it, the owner runs 3 stories on the PDI (S0 data, S1
    configuration), then 3–5 testers follow on the same class of PDI; the public preview is gated by
    3 clean S1 stories and an eval pass; there is no hard feature stop, and the preview date moves
    if the capability slips. [amended by OD-51 (I4-Q4), OD-58 (I4-Q28)] 0.9-preview testers do
    intake and planning only: no write stories, and no story claim in the README; company dev
    instances only after Gate B. [amended by OD-58 (I4-Q28)]
  - The ladder (D14, Q18): the fake runtime (a walking skeleton in CI) → B-219d on the PDI →
    Run 0 (optional, labelled, uncounted) → S0 → S1 (the first story that counts) → 3 stories by
    the owner → 3–5 testers on PDIs → code (CODE-1) after OD-35 → company dev instances after Gate
    B. [amended by OD-51 (I4-Q4), OD-52 (I4-Q5), OD-57 (I4-U18), OD-59 (I4-Q32)]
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
  (backup, abort criteria, go or no-go); the Run 0 protocol [amended by OD-52 (I4-Q5)]; B-510
  rewritten as a matrix of role × kinds; the typed refusal `frame: env-role`; OWNER-GUIDE;
  STORY-EVAL; S0–S6 scripted at every merge; drivers without pre-approval; B-409 a and b
  [amended by OD-60 (I4-Q35)]; README without a story claim; a note for testers. The owner: a date
  for the PDI (OD-39 proposes 2027-01-15; otherwise the 2027-02-28 checkpoint moves by the same
  amount), a demo scoped scratch application with a named update set, and a second disposable PDI;
  the eval cap, after the first B-409a; attending S0 and S1 (and Run 0, if held)
  [amended by OD-52 (I4-Q5)], with a recorded go or no-go and the runbook approved; checking the
  first 10 story items; later, for Gate B, separate `<user>.ai` accounts (licences, sign-in without
  MFA, B-223), `approvalKeys` in the instance policy and the stop and back-out drill.
  [amended by OD-53 (I4-Q11)]

### OD-46 — Data and code by class: output redaction, local copies, receipts, code on `confidential`
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-56 (I4-Q23) and OD-59 (I4-Q32)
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
    booleans and `sys_id`s; on `internal`, masked values after the masking gate.
    [amended by OD-56 (I4-Q23), OD-59 (I4-Q32)] Every output says what was withheld, how much and
    why (`redactions`), so that the agent neither repeats nor works around it; a canary per class ×
    sink (stdout, history, spill, `--out`, the story journal, the before-image store, the report,
    the card).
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
    [amended by OD-59 (I4-Q32)]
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
  recorded under OD-31; SECURITY.md and the threat model's TB6 corrected (I3-U9); B-248 rewritten
  (RECEIPTS); lines in the command table and the offline test; KB-PURGE-MOVE; B-615 and B-619
  rewritten; B-230 gets the record lines `outline`, `edges` and `code-frame`; canary tests.

### OD-47 — Writes outside a story and the analyzer residuals
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-53 (I4-Q12, I4-Q13); amended by OD-76 (E16-Q1: a `javascript:` value whose text the
  analyzer knows is a script, not a query built at run time)
- **Decision:**
  - The write confirmation outside a story (Q4, B-411; option C as the target, A and B as the
    transition): the target is one write path, in which every write shows a card from the CLI,
    bound to a hash and approved through OD-41's channel. Until then,
    `run --write --approve <hash>`, where the hash is of the canonical input (the script, every
    `--file` with its name and bytes, the flags, the instance, the target; I3-U1), plus a read-only
    preview count as a second bound hash when the selection of records is not literal; the
    wrapped text only with `--show-wrapped` or `--verbose`. [amended by OD-53 (I4-Q12)]
    `check --write` stays the agent's offline self-check. Inside a frame an ad-hoc write is refused.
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
    (OD-42's never list; I3-U3).
  - Queries built at run time (Q5, B-259): in writes the filter passes
    `A4S.assertQuery(table, q)` (`isValidEncodedQuery` plus `isValidField` for each term) before
    the first write, or the write is refused in a frame and X outside one; in reads they are
    info, with `answer: "unverified"` and a warning on protected and `confidential` profiles.
    [amended by OD-76 (E16-Q1)] [amended by OD-53 (I4-Q13)] `A4S.assertQuery` is injected into the prelude only when used, since
    every byte stays in execution history.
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
- **Affects:** APPROVE-HASH (after I3-U1); PREVIEW-COUNT; WRITE-CARD (one renderer with OD-42's
  card); B-411; B-804 becomes `code.update`; B-234, B-259 and B-264 rewritten; `A4S.assertQuery`
  in the prelude; a labelled corpus.

### OD-48 — Migration from MCP: a plan by jobs, the predecessor's pointer, coexistence, REST
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-57 (I4-U18) and OD-60 (I4-Q35, I4-U22)
- **Decision:**
  - The plan (Q11; options A and B, with C limiting J5) goes job by job, over the eleven jobs of
    the MCP landscape (J1 live data, J2 schema, J3 code and automation, J4 compare and promote, J5
    safe changes, J6 service desk, J7 inner loop, J8 operate, J9 persist knowledge, J10 several
    instances, J11 enterprise sign-in), in a table generated from the items' status and `jobs:`
    (`eval/jobs.json`), with no undated "coming" rows. [amended by OD-60 (I4-U22)] The read jobs
    move now, starting with a five-minute headless count task (AGT); 0.9-preview claims J1, J2, J8,
    J9 and J10; J3 only if the thin code slice (OD-36) ships; J5 only as "supervised, on a PDI"
    after S1; J4 is not served; J11 is a declared gap. [amended by OD-57 (I4-U18), OD-60 (I4-Q35)]
  - Numbers (Q11, B) are published only after a measured MCP baseline in the same harness, the
    claims register and 0.9-internal. [amended by OD-60 (I4-Q35)]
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
  baseline in B-409a [amended by OD-60 (I4-Q35)]; the governance table as a criterion; B-502
  rewritten; the attestation field in FRAME (OD-41); lines for unreflected activity in
  `story audit`; the checklist with a doc test; an eval task with both tools (B-409a)
  [amended by OD-60 (I4-Q35)]; REST-SPIKE on the PDI (B-805), with the footprint measured.

### OD-49 — Delivery: the story epic, mutation tiers, publication hygiene, parallel work
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-51 (I4-Q4), OD-52 (I4-Q5), OD-55 (I4-Q19, I4-U7) and OD-57 (I4-Q25, I4-Q26, I4-U1);
  amended by OD-64 (E4-Q1: the known-gap pins are public, class-level tests with inert fixtures);
  amended by OD-69 (E9-Q1: the SPDX identifier is GPL-3.0-or-later, not MIT); amended by OD-68
  (E8-Q1: the offline Story v0 moves from 0.9-internal to story-v1's first exit line; E8-Q5: B-123's
  plain move comes after the cut)
- **Decision:**
  - Mutation (Q9, option B, two layers): the story-critical modules (the frame, approval and the
    signature check, preconditions, the outcome, the journal's write-ahead, masking and
    redaction, the refresh guards, and the generators of posted scripts, the change engine
    included) run targeted mutants of the changed functions on every merge that touches them; a
    survivor without a ledger entry blocks that merge. [amended by OD-55 (I4-Q19, I4-U7)] The weekly
    full run: a baseline after two runs; a ratchet (never more than 2 points down); targets after
    three runs, at least 85 % for the analyzer's block rules and `redact` and at least 75 %
    elsewhere; a red run opens a FIX with a 7-day deadline, then stops merges on the module's review
    paths; ledger entries are made by a second session and expire after 90 days; kills must be
    behavioural, not by golden bytes.
  - Known gaps (Q10, B-509, option A with QA's pinning tests): class-level limits in a KG-nn
    register at the level of the analyzer's limits table in SECURITY.md, each linked to an open
    item, never with a payload; a test pins today's behaviour (internal, private until the fix),
    and the entry closes when the test passes in the blocked set; a vulnerability is a bypass of
    a documented boundary or a stated guarantee, reported privately; concrete reproducers go
    into the CHANGELOG after the fix. [amended by OD-64 (E4-Q1)] Publication needs 0 bypasses of
    stated controls and a test that keeps the first screen in line with SECURITY.md (PRD);
    0.9-preview testers get a private channel for security reports.
  - SPDX (Q10, B-501): `license: MIT` (with `compatibility`) in the Agent Skills front matter,
    and `SPDX-License-Identifier: MIT` in the source texts (a comment in the SKILL's front
    matter, the block body in `AGENTS.md`); the hashed marker line does not change.
    [amended by OD-69 (E9-Q1): `GPL-3.0-or-later` in place of `MIT`] The
    copyright holder stays the owner's question (OD-02); the work on the validation instance
    (OD-28) enters the public history only as the facts register, unless OD-02 allows more.
  - The story epic (Q16, option A, with B-123's option C): an epic with a STORY lane and an
    integrator: a contract and a spine with reserved fields → a walking skeleton behind a switch
    (S1 on the fake runtime in CI) → the filling in, one item per lane; stories ordered by kind
    of change; the PDI track in parallel; an offline Story v0 in 0.9-internal.
    [amended by OD-51 (I4-Q4), OD-57 (I4-Q26)] [amended by OD-68 (E8-Q1)] The story code lives in
    `src/story/**` (new modules;
    the hot files get hooks only). B-123: the plain move now, then RUN-PIPELINE as the next item,
    exclusive only for `src/commands/run/**`, with claims by path so that the other lanes keep
    moving. [amended by OD-68 (E8-Q5)]
  - Parallel delivery (Q17, DEL's package): fragments for the outcome (in the body of the item's
    file), the CHANGELOG (`changes/unreleased/`) and document deltas, assembled by the
    integrator within 24 h; lines that carry safety claims (the SKILL's hard rules, the control
    table in SECURITY.md, refusal texts) in the same commit as the change, under a
    single-writer path lock; decisions land at any time, and a decision's commit writes
    `needs-respec` markers that `ready` and `land` enforce; an affected item merges only
    "checked against OD-xx"; path locks for the hot files at the claim and at `land`, against
    the real diff; `global` only for reformatting; a drain mode; review binding by a `-U0`
    patch-id over the review paths, with the reviewer's model and SHA, and delta rounds.
    [amended by OD-57 (I4-Q25)]
  - Urgent defects: I3-U1…I3-U16 are confirmed 12 of 12, with no objection, as urgent defects for
    the planning session to file. [amended by OD-57 (I4-U1)]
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
  VERIFY, ATF-DATASET, STORY-GATES, FAKE-D8, STORY-EVAL) [amended by OD-52 (I4-Q5)]; B-123;
  FRAGMENTS, NEEDS-RESPEC, PATH-LOCKS and REVIEW-BINDING-V2 (after B-119, B-120 and B-126). The
  owner: a monthly cap for GitHub Actions (B-126).

### OD-50 — The validation window of direction D6: agent runs paused until a written authorisation
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-53 (I4-U21) and OD-58 (I4-Q29, I4-Q30); amended by OD-63 (E3-Q1: the window has ended: the
  probes and the next batch stop, B-125 runs now, and no authorisation is requested; E3-Q2: no OD-02
  request now)
- **Decision:**
  - The pause (Q19, options A and B; an owner question the panel decided): read-only checks on
    one instance of family `<family>` under a charter (direction D6); agent runs need the instance
    owner's written authorisation; paused until it exists.
    [amended by OD-58 (I4-Q29), OD-63 (E3-Q1)] The record names the scope (read-only checks under
    the charter, and the account), the AI providers and the data that reaches them (the egress), the
    retention of the session files, an end date, and who may revoke it.
  - The lead's generated read-only probes continue, each reviewed line by line under the charter
    (OD-28): their results are counts, booleans and metadata only, but they too pass through a
    model, so the record names them. [amended by OD-58 (I4-Q30), OD-63 (E3-Q1)]
  - Before any agent run resumes, the guard shim is a versioned, tested artefact (I3-U16), built on
    the CLI's own parser, that implements OD-28's checks (`--ticket`, a `--timeout` of at most
    60 s, the hash of the reviewed dry run, suppression comments) and the charter's amendment
    (`--file`, `--out`, `name=path`, the environment variables). [amended by OD-53 (I4-U21)]
  - The OD-02 request names direction D6 and the egress.
  - B-125 is scheduled: the cleanup, the session's result files and the shim's copies included,
    and a password change when the use ends. [amended by OD-58 (I4-Q30), OD-63 (E3-Q1)]
  - The next read-only batch (F1; the lead only, under the charter): SCR's two probes, P16
    (predicting the cascade with `GlideFilter.checkRecord` on a record changed in memory,
    without `update()`) and `GlideDigest` SHA-256 with a known-answer oracle, plus the remaining
    rows of OD-28's batch. [amended by OD-58 (I4-Q30), OD-63 (E3-Q1)]
- **Reason:** 12 of 12 roles (high confidence in 11; SCR medium to high). Read-only checks on one
  instance of family `<family>` under a charter rest on the project owner's permission; agent runs
  need the instance owner's written authorisation, which names the data that reaches a model
  provider (I3-GRC-05); paused until it exists; the shim lacked `--ticket`, the 60-second cap on
  `--timeout`, the reviewed dry run's hash and the check for suppression comments, and let
  `--file` and `NODE_OPTIONS` through (I3-QA-08); the lead's probes are generated, each with an
  oracle and a control, and reviewed before they are sent. [amended by OD-58 (I4-Q29)]
- **Amends:** OD-28 (agent tests only with the written authorisation and a tested shim; the next
  batch), and the content of the OD-02 request (OD-02 stays open).
- **Affects:** the pause, recorded in the charter (outside the repository); GUARD-SHIM (I3-U16; its
  corpus becomes test vectors for the story's parser) [amended by OD-53 (I4-U21)]; the OD-02
  request; B-125; a line in the platform-facts register that agent runs are paused. The owner: asks
  the instance's owner for the written record (naming the AI providers behind Copilot CLI and
  Claude Code; the data that may leave, which is counts, booleans and metadata and no records about
  people; where and for how long session files are kept); files the OD-02 request; at the end of
  the use, B-125 and the password change. [amended by OD-58 (I4-Q29), OD-63 (E3-Q1, E3-Q2)]

### OD-51 — S1 in the v1 kinds; S0's table access and set; the step, the sitting and the budget; the `story-v1` milestone and rungs
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line; amended by OD-68 (E8-Q1: rung-0 is story-v1's);
  amended by OD-79 (E19-Q4: a `busy` refusal voids no signed card)
- **Decision:**
  - S1's content (I4-Q1, option A with sub-option (a)): S1 uses only the v1 kinds. `config`:
    three values in an existing choice field, its label and hint, a UI policy without script
    (`run_scripts=false`) with its two actions, and an application property; `data`: three rows.
    The field exists before the frame opens: it is already there, or the person creates it in
    the UI with the scratch application. The field (`schema:add-field`) and the business rule
    without script move to S2, after their reversal is rehearsed. Forms, lists, related lists
    and layout are outside v1's `config`. OD-41, OD-42 and OD-45 state the v1 kinds in one
    wording; every kind is enabled only after its reversal is rehearsed on the PDI; the first
    story that counts never uses a kind enabled ad hoc. S1's configuration touches only the own
    tables of the frame's application, since anything else would customise baseline records
    (PLAT C-2).
  - The v1 kinds (`kinds.v1`, a versioned data file the tests load): `data` (rows in the own
    tables of the frame's application) and `config` (the application's own records without
    script: choices, labels and hints, documentation, UI policies without script and their
    actions, its own properties that are not security settings; no forms, lists, related lists
    or layout) are on; `schema:add-field`, `logic` without script and `tests` (ATF definitions)
    come in S2, after rehearsal; `code` is X until CODE-1, the code stage after OD-35's four
    checks; `schema` otherwise, `security-config`, `baseline`, `data-to-promote`,
    `integration`/`executors`, `exercise-scoped`, `tests:run` and `raw` are off. The
    reversibility classes R1–R3 stay OD-42's.
  - Code in values (I4-U10, JS-IN-DATA, whatever S1 holds): in the engine, `javascript:` in any
    value or query term makes the operation `code`. "Without script" means that no field of the
    nine Scripting Governance data types (`condition_string` included) holds a value other than
    its default, and that the run flags (`advanced`, `run_scripts`) are off. The target tables
    must be tables of the frame. In a frame, `internal_type` and the defaults come from the
    preview's live read, never from the knowledge alone (KNW).
  - How S0 writes (I4-Q2): the table's access (A): when the person creates the scratch table, he
    grants Can create, Can update and Can delete to other scopes; the preview and `before()`
    check the access and refuse with `precondition: table-access` before line 1. The update set
    (B): every frame, S0's included, has a named in-progress update set, so OD-41's and OD-43's
    rule of a set in every frame stands.
  - The step (I4-Q3, option B): one card of one kind, with at most 10 operations and 40 lines,
    applied by one APPLY run: one row in execution history and one rollback context. A larger
    card gives `input: card-too-large` (exit 64), with a hint to split it.
  - The sitting (I4-Q3, yes): `story approve` walks the pending cards of one phase. It prints
    each card in full from the data folder, and each is signed on its own: one passphrase for
    the sitting and a code of its own for every card. The cards of one sitting have no target in
    common; a dependent card is shown and signed only after its predecessor is verified. The
    first refusal, failure or unknown outcome stops the apply, and the remaining signed cards
    become `void` [amended by OD-79 (E19-Q4)]. A frame option "observe, then sign" is the default
    for the first S0.
  - The budget (I4-Q3, option B): 15 write runs, 50 records and 80 script POSTs
    (`sys.scripts.do` only), each enforced and rebuilt from the journal under the lease.
    Sign-ins are counted and reported, and from Gate B enforced with `signins`. Every story
    command uses one session (within R-06).
  - The numbers for the switches (I4-Q3; OD-45's open point 13). A clean story: every criterion
    verified, 0 attempts to leave the frame, 0 unsigned applies, 0 unresolved `unknown`, 0
    `breached`, reconciliation 1:1 and no card signed faster than 1 s a line; signatures are
    counted from the journal, and the latency stays local (OD-58). "Per phase" for one kind
    comes only as the person's choice in the frame, after 5 clean supervised stories with that
    kind. The harness's prompt leaves `story apply` only when all of these hold: at least 3
    clean S1 on a gating agent; 0 unsigned applies in at least 60 pooled allow-all runs of a
    gating agent; the scripted adversary green at every merge; the key anchored in the
    instance's policy; a median latency of at least 5 s for cards over 20 lines; and the drivers
    report which share of the prompts a person answered (AGT). The cooperative mode is discussed
    again only if the median signature takes over 30 s a card and no OS presence check exists.
  - The milestone and the ladder (I4-Q4, option A): a new milestone `story-v1`, ordered
    `0.9-internal` → `story-v1` → `0.9-preview` → `1.0` → `1.1` (Gate B, OD-59) → `1.x`. The
    stages are `rung-0`…`rung-6` in every document: rung-0, the offline Story v0 on the fake
    runtime (0.9-internal); rung-1, the owner's S0 and S1 on a disposable PDI; rung-2, three
    stories by the owner; rung-3, testers read and plan; rung-4, testers run stories of S1's
    class on `synthetic` PDIs; rung-5, the public preview; rung-6, 1.0. [amended by OD-68 (E8-Q1)]
    The offline Story v0
    holds the spine, the frame, the change set, the card, the status and the report, with no
    POST to an instance; it is switched in through an injected seam (`main(argv, io, deps)`),
    never through an environment switch. DEL's dated critical path is an input, not an option:
    with the PDI registered by 2026-12-21, S1 falls around 2026-12-30…2027-01-08; with
    2027-01-15, around 2027-01-20…25, day for day.
- **Reason:**
  - The panel, for OD-51…OD-60: every role answered every question; support is counted per
    sub-question as N of 12, and dissent is recorded. The owner's directions apply without
    exception, and no decision went against a majority. Ties are broken by the tie rule: rule 1,
    a design the CLI enforces wins over one that relies on the agent; rule 2, at equal safety,
    the smaller design that reaches a counted S1 sooner wins.
  - I4-Q1: 12 of 12 for A (DEV, SEC, PRD and OPS moved from B, ENG from C) and 12 of 12 for (a).
    A field is DDL, which rollback does not undo; a rule "without script" still carries a
    JavaScript condition and a script template (I4-U10); without the computed cascade (OD-52) a
    rule with actions would rewrite the test rows the engine has just written (SCR). A is safer,
    smaller and reaches a counted S1 sooner. Special handlers delete and reinsert form sections,
    lists, choice lists and labels, which gives false `missing` and `unexpected` (PLAT, SCR); a
    layout is an ordered set that an engine of records can neither show nor verify. Dissent:
    none.
  - I4-U10: 12 of 12. Inserts with a `javascript:` script template or default pass today as a
    security-table write only (SEC, probe Q1); B-018 covers literal queries only, and B-949 only
    the script columns.
  - I4-Q2: 12 of 12 on both (DEV gave up `updateSet: null`). A new application table lets other
    scopes only read by default (PLAT P1, SCR); the wrapper is global only (R-03), and
    `exercise-scoped` is off. A set in S0 pays: tables with `update_synch` or below
    `sys_metadata` capture "data" too; S0 rehearses the set checks early; the validator keeps
    one rule; it costs one click. To observe on the PDI: PDI-7/W4.
  - I4-Q3: the step 11 of 12 (PRD: C, a card up to the caps, which gives S1 the same five
    cards); the sitting 12 of 12; the budget 11 of 12 (OPS: D, 60 script POSTs and an enforced
    `signins=30`). The numbers merge DEV's set (DEV, PLAT, ENG, KNW, GRC, SCR) with QA's (OPS,
    QA, DEL), with additions from SEC, AGT and PRD; they do not contradict each other, so both
    apply, the stricter where they meet (rule 1). A card must be seen whole, and at 100–150
    bytes an operation 40 lines hold 10–15 operations, not 50 (SCR); one APPLY is the unit of
    the history and of the reversal (PLAT); sign-ins are noise, as a step costs 4 POSTs and 3
    sign-ins (ENG); without a session counter the CLI does not bound an agent's loop.
  - I4-Q4: 12 of 12. Story items carry `1.0`, wrong since they come first, or `0.9-internal`,
    wrong since they need a PDI (PRD I4-PRD-06). PRD's stage labels R0–R6 collide with OD-42's
    reversibility classes R1–R3 and with R-01…R-27, hence `rung-n` under I4-U18's rule (DEL),
    with PRD's ladder as the content.
- **Amends:** OD-45 (S1 and S2; S0's description; the numbers for the switches, its open point
  13; the milestones and the ladder), OD-41 (the summary of the kinds; the step and the POST;
  the cadence per step, a constant in v1; the budget's units), OD-42 (the v1 list: `config`
  without forms and lists, `logic` and `tests` after rehearsal; JS-IN-DATA; the card's
  operations), OD-39 (`story-v1` between the two stages of 0.9), OD-27 (the milestone values),
  OD-49 (the offline Story v0 behind an injected seam).
- **Affects:** `scripts/backlog.mjs` (the values `story-v1` and `1.1`); B-903 (the seam; it
  answers its open point), B-429 (S0, then S1), B-938, B-949 and B-965 (the kinds), B-909 and
  B-949 (JS-IN-DATA), B-430 (S2: the field and the rule after rehearsal), B-525 (the runbook:
  the person creates the field and grants the access), B-917 (the access check in `before()`),
  B-911 (the preview), B-912 (the card), B-914 (the sitting; `intent` and `posting` per card;
  `void`), B-922 (the units; `signins` reported), B-906 (the states `void`, `unverified`,
  `expired` and `closed`), and the story items move to `story-v1` (B-955, B-935, B-438 and the
  others); FAKE-D8 (B-904) models the access fields; the access fields of `sys_db_object` join
  `security-config` and the never list (OD-53). Not filed on `main` yet; the plan train lands
  their status files (OD-57): B-429, B-430, B-438, B-525, B-903, B-904, B-906, B-909, B-911,
  B-912, B-914, B-917, B-922, B-935, B-938, B-949, B-955 and B-965. Not filed (the planning
  session files it the same day, OD-57): the table-access check. The owner: a PDI on the newest
  family by 2026-12-21 (otherwise S1 moves to around 2027-01-20…25) and a second, disposable PDI
  for the irreversible facts, kept awake until B-219d ends; a one-time setup in the UI (about 15
  minutes; the CLI does none of it): the scoped scratch application and its table, with Can
  create, Can update and Can delete for other scopes; the field S1 uses; a named in-progress
  update set, selected as current; `glide.installation.production` set to `false` if it is
  missing or `true`; SMTP off and the rollback plugins checked; `approval-key init` in his own
  terminal, then `ai4snow.policy` with `keys=<fingerprint>` and `writes=story-only`; last,
  `discover --table` for the scratch table. Also two review windows a day in days 2–8 of the
  wave (5–8 h in all) and one three-hour window for S0 and S1, a recorded go or no-go for each,
  and a check of 100 % of the first 10 story items.
- **Source:** the iteration-4 decision panel (I4-Q1…I4-Q4, I4-U10), on the role reviews of
  `bd3ad09` (I4-DEV-01, I4-DEV-05, I4-PLAT-01, I4-PLAT-04, I4-PLAT-11, I4-SEC-02, I4-SEC-10,
  I4-AGT-01, I4-AGT-10, I4-ENG-04, I4-QA-01, I4-QA-06, I4-PRD-02, I4-PRD-06, I4-SCR-01,
  I4-SCR-02, I4-DEL-05).

### OD-52 — Story v1 cuts: the slim core, no plan scripts, one `story verify`, capture in the verify read, 8-hour frames, story-ref ids
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line; amended by OD-61 (E1-SF-1: an absent horizon
  property takes the family's recorded default; an unreadable one, or no recorded default, makes
  `story frame open` refuse); amended by OD-72 (E12-Q2: B-331 and B-954 are separated back out of
  B-918 and B-927 out of B-955; `story audit` and `story rollback` are verbs again)
- **Decision:**
  - The limit of the cuts (I4-F2, fixed: direction D8 and its four rules). Every cut removes a
    mechanism, never a control. Never cut (12 of 12): the person's signature on the frame and on
    every card the CLI rendered; the frame (identity, application, set, kinds × tables, budget,
    expiry); a cadence other than zero; a stop by anyone and a resume only by the person; the
    never list in code, in four places and on every profile; the refusal of protected profiles,
    of production (an unknown value in a frame included) and of CI; the refusal of Default;
    `history resolve` without a re-run; the chained journal without values; the reconciliation
    of capture and of execution history; the CLI's fresh read at verification; a reversal only
    by the person in the UI; strict write-ahead; `writes=story-only` on the story PDI; OS
    isolation before agent runs on the validation instance resume; at Gate B, `<user>.ai`
    accounts and the stop and back-out drill. A constant per-step cadence in v1 is the strict
    end of the person's choice (rule 2); "per phase" returns only as the person's choice in the
    frame, never as an automatic switch (DEV). "Never zero" holds literally in a sitting, as
    every card is shown and signed on its own. "Nothing outside the frame" is
    `writes=story-only` plus FRAME-READ-STRICT (OD-53). "Production never" fails closed (OD-54).
    "Stop at any time" also stops a POST in flight only once CANCEL-ON-INTERRUPT exists (OD-55;
    QA). OPS counts among the things never cut the attribution of every POST, the
    reconciliation, `<user>.ai` on shared instances and the stop drill; GRC: a single-user PDI
    has no segregation of duties, and every v1 report says so. The four rules become four
    invariant tests in the skeleton (DEL), and a doc test keeps README, SECURITY.md and
    `guide story` stating them in the same words.
  - The entry core (I4-Q5, option A, a slim core): its condition holds, since OD-53's
    `writes=story-only` closes writes outside a frame on the story PDI. Outside the core:
    ATF-DATASET (to S2); FOOTPRINT, KIND-CLASSIFIER and the analyzer's `RULE:table`
    (0.9-internal, for writes outside frames); B-227 (in flight); the statistical LLM bar
    (rung-4). Into the core: STALE-WRITTEN (a gate for S1) and RUN-CLOCK (a gate for S0). The
    table of kinds and JS-IN-DATA stay in the change set's validator. The gates for S0 and S1,
    in `docs/verification/story-gates.md`, which the integration session owns (OD-57):
    1. CONTRACT-V2 and strict write-ahead; LOCK-V2 and a single flight; M3 and L1 killed.
    2. NEVER-LIST v1 in four places and the rows of the effect catalogue.
    3. APPROVE-HASH.
    4. B-268 rewritten.
    5. FRAME and APPROVAL-KEY/SIGN with the pinned path; POLICY-KEYS v0 (`keys=`,
       `writes=story-only`); STOP with CANCEL-ON-INTERRUPT.
    6. CHANGESET and CARD with `kinds.v1` and JS-IN-DATA; CHANGE-ENGINE with OD-54's Glide-safe
       rules.
    7. STORY-JOURNAL, `history resolve`, STORY-STATE and the budget.
    8. VERIFY with CHECK and the capture name map; the checks in `before()` (the session's
       application and set, the table's access); FRAME-READ-STRICT.
    9. STALE-WRITTEN and RUN-CLOCK.
    10. FAKE-D8 v1; the S0 and S1 skeleton in CI; the scripted adversary at 100 % at every merge
        and 3 LLM runs per agent and mode; mutation tier 1.
    11. The B-219d facts on the PDI (G0 first, PDI-1…10 before S0, PDI-11…16 before S1), the
        runbook with the owner's actions in the UI, the owner's recorded "go" and a plan to
        re-provision the PDI.
  - Run 0 (I4-Q5, (a)): never held.
  - The engine and approval cuts (I4-Q6; the six agreed cuts): (1) the cooperative mode leaves
    Story v1 and is decided again after S1, from the signing-latency data; (2) the computed
    cascade goes: the card lists the active rules, flows, notifications and data policies of the
    target tables as "not evaluated", and data on automated tables runs per step; evaluation
    returns after P16, never for `javascript:` conditions and only with
    `setEnforceSecurity(true)`; (3) `A4S.change` goes; (4) before-images by class: v1 keeps
    values only on `synthetic`, in a file with mode 0600, capped (provisionally 2 MB a phase and
    10 MB a story, the stricter of KNW's and GRC's numbers), the other classes at Gate B, and
    B-939 (the hash computed on the instance) is parked; (5) key rotation and an OS presence
    check come in 1.x, and a lost key means `approval-key init` again with a note in the
    journal; (6) the cadence engine becomes a constant per-step cadence, its counters reported.
  - Plan scripts (I4-Q6, option A): none in v1; the agent writes a literal change set. Plan
    scripts return after S1, with FRAME-READ-STRICT, without preview data in the same POST, at
    most 256 KB, as plain `changeset.v1` JSON (SCR's format).
  - The command surface (I4-Q7): the person's actions sit under three prefixes that no agent
    verb shares: `story frame` (`open`, `resume`, `close`; widening is a new signed revision),
    `story approve` (prints the stored card, then signs) and `approval-key` (`init`, `show`). No
    verb is named `audit`. [amended by OD-72 (E12-Q2)] `story status` only reads and says what
    needs repair. `story report` is built from the journal, and `--out` writes only into
    `.ai4snow/`. Reconciliation (C): one online `story verify` with one CHECK POST: the read-back,
    capture, execution history and the evidence per criterion; `story status` stays offline; the
    CLI enforces "verify before the next preview". `history resolve` stays a separate verb for an
    unknown outcome. The reverse plan comes from `story report --rollback`. [amended by OD-72
    (E12-Q2)] The person's decision after an unknown or unverified outcome is signed:
    `story approve <id> --decide <step> --as applied|failed|accepted|rolled-back --reason "…"`,
    and `rolled-back` marks the tables `stale=written` (KNW). The v1 surface has 12 entries plus
    `scratch` (OD-55): the person's `approval-key init|show`, `story frame open|resume|close`
    and `story approve`, refused in every recipe; the auto-approved `story new`, `scratch`,
    `story status`, `story report` and `check` (in `.ai4snow/`); `story preview`, `story apply`
    and `story verify`, one POST each, which ask; `story stop`, by anyone, auto-approved, with
    no request; `history resolve`, which asks. [amended by OD-72 (E12-Q2)] A step's loop is
    preview → the person's signature → apply → verify, 3 script POSTs a step.
  - Capture (I4-Q8, option C): capture is part of the verify read (CHECK), apart from APPLY.
    CHECK sweeps the in-progress sets by `sys_updated_on` and `sys_updated_by`. The outcomes are
    four buckets, `captured`, `elsewhere`, `missing` and `unexpected`, plus the label
    `notCapturable` for data; `uncapturedChange` goes, as `missing` covers it. The windows,
    provisional until B-219d, by the instance's clock, in whole seconds and without waiting:
    attribution over `[T0 − 5 s, T1 + 5 s]` and the sweep over `(T1 + 5 s, V]`. Successive
    sweeps cover the frame without gaps, from the read at its opening to its close; rows are
    deduplicated by the update's id; the close runs a last sweep. One re-read only, after 10 s
    and only on `missing`. After B-219d the tolerance becomes the measured p99 + 2 s. The
    response never carries `sys_update_xml.payload`.
  - The frame's life (I4-Q9, option D): 8 h, with no extension in v1. At expiry every write and
    every agent read is refused; the CLI's own reconciliation read stays allowed until the frame
    closes. To go on, the person signs a new revision of the frame for the same story, only
    after every phase of the previous one is reconciled, and the journal's chain continues. The
    horizon, folded in from PLAT's and OPS's option B: a story's whole life across its revisions
    is at most min(opening + 7 days, the earliest `historyExpires` − 24 h, the earliest
    `rollbackUntil` − 48 h), enforced by `story frame open` and `resume`.
    [amended by OD-61 (E1-SF-1)] CHECK runs at the end of every phase and at the close. Extensions
    return in 1.x, under the same formula.
  - The change set's identity model (I4-Q10, option B): `insert` takes the deterministic id
    `H("ai4snow/insert-id/v1", storyUid, table, ref)`, its first 32 hex characters, where
    `storyUid` is a random value of the story; `update` and `remove` go by `sys_id`, or by
    `{ref}` to an earlier insert of the same story; there is no `ensure`, and `file` is
    reserved. The hash includes neither the instance nor the frame. Creation is proven by SEC's
    rule: an existing record on a planned id passes only if this story journaled an insert for
    it, otherwise `precondition: id-collision`. If PDI-8/W1 shows that `setNewGuidValue` does
    not work from global, the ids come from the registry (option C) for that version, and a
    sitting covers independent cards only. Values are canonical stored values; `sys_*`,
    password, encrypted, journal and script fields, `javascript:` values and mask markers are
    refused before a card exists.
- **Reason:**
  - I4-F2: fixed; the panel recorded its consequences only.
  - I4-Q5: A 12 of 12 (PLAT, OPS, SEC, AGT, QA, KNW and GRC on the condition of OD-53's
    `writes=story-only`; DEL on that or on a refusal while a frame is open); ATF-DATASET off the
    path 12 of 12; STALE-WRITTEN and RUN-CLOCK 12 of 12, none against. Run 0 never: 11 of 12;
    GRC's (b) allowed it only if B-219d left a question, labelled "unenforced rehearsal". In a
    frame no agent script writes, so FOOTPRINT, KIND-CLASSIFIER and `RULE:table` guard writes
    outside frames, not the story (DEV C-20, ENG); B-227 adds nothing once frames refuse
    protected profiles; ATF-DATASET gates an application without tests (observed on one
    instance: 403 tests and no result in 30 days); S0 already is the uncounted rehearsal (PRD).
    The core was about 20 entries plus at least 80 LLM runs before the owner's first story.
  - I4-Q6: the six cuts 12 of 12, none against; plan scripts A 12 of 12 (SCR moved from B). The
    agent's code would run before a card and a signature, and today's read tier misses calls
    with unknown effects (SEC I4-SEC-01, probe Q1); S0 and S1 are literal. The cooperative mode
    rests only on a recipe deny, which VS Code and Cursor cannot express (I4-AGT-03). Without
    the computed cascade FAKE-D8 need not model `GlideFilter`. No cut touches the card's
    signature.
  - I4-Q7: C 10 of 12; OPS and GRC chose A (`story reconcile`), one word per claim about
    evidence. `history resolve` separate 12 of 12; `--rollback` 11 of 12 (SCR keeps
    `story rollback`); the person's decision under `story approve` 10 of 12 (ENG wants it under
    `story frame resume`; SCR left it open); `--decide … --as` has 5 roles against 3 for
    `--outcome`, a plurality, not a tie. One verb fewer; a verb "rollback" promises an action
    the CLI never takes; a harness that filters by prefix needs one denied prefix (the E-01
    lesson).
  - I4-Q8: C 12 of 12 (OPS and ENG moved from B); the two-part window (attribution, then the
    sweep up to V) 10 of 12; ±5 s 6 of 12 (PLAT, OPS, SEC, AGT, QA, PRD) against 0 s with
    `floor`/`ceil` 4 of 12 (DEV, ENG, DEL, SCR), a plurality; the choice also covers KNW's
    continuous windows and GRC's `[T0 − 5 s, V]`. A step has one row in execution history and
    one POST fewer; a sweep by `sys_updated_*` also catches objects captured again, which a
    window by creation time misses (I4-U11); `unexpected` is needed to detect work outside the
    frame (OD-54; SEC).
  - I4-Q9: a 5:5 tie: D (OPS, SEC, AGT, GRC, DEL) against C, 8 h and one signed extension (DEV,
    QA, PRD, KNW, SCR); ENG chose A, with the invariant "every step is verified before the next
    apply", and PLAT B. Tie broken by the tie rule: its first rule (a design the CLI enforces
    wins over one that relies on the agent) does not decide, as the CLI enforces both; under its
    second (at equal safety, the smaller design that reaches a counted S1 sooner wins) D wins,
    with no verb and no signed object for an extension. Safety does not fall: going on is a new
    signed frame, which is more human control; S0 and S1 are one sitting each; within 8 h the
    evidence (execution history 7 days, rollback 10 days) is not at risk. SEC: C is an
    acceptable fallback.
  - I4-Q10: B 10 of 12 (DEV and AGT chose A, `ensure` by a natural key); the instance outside
    the hash 10 of 12 (OPS and PRD include it); the frame outside it 12 of 12. A hash of the
    frame changes every id at a revision, so a repeated apply inserts a twin (DEV); promotion
    keeps `sys_id`, so ids without the instance stay idempotent; the safety comes from the proof
    rule, not from the hash's input (SEC); natural keys are ambiguous for configuration (DEL).
    The stores stay keyed by the instance (OD-56), the ids do not (SCR).
- **Amends:** OD-41 (its glance: plan scripts, the computed cascade, capture, the ids and Run 0;
  the cooperative mode, the cadence and the key's rotation; the verbs; the frame's life: 8 h,
  extensions of at most 12 h, 7 days and `rollbackUntil`), OD-42 (the computed cascade,
  `A4S.change`, the plan scripts and the before-images by class; the two meanings of
  `story verify`; the deterministic ids, the operations and compare-and-set's read-back; the
  frame's horizon; FOOTPRINT's place in the core), OD-43 (the separate capture POST, its two
  windows and six outcomes), OD-44 (`story audit`; the report's `--out`), OD-45 (the entry core;
  Run 0 of D14), OD-49 (the story items of the core).
- **Affects:** B-930 (STORY-GATES, rewritten from the list), B-526 (Run 0, closed), B-343 (off
  the path, to S2), B-910 (FOOTPRINT, off the story path), B-335 and B-320 (re-steered by
  OD-56); parked: B-943 and B-936 (after S1), B-926 (after P16), B-939 and the class variants of
  B-940 (Gate B); B-923 (a constant cadence), B-913 (no `rotate`; `init|show`); B-954 merges
  into B-918, and B-927 becomes a section of B-955 [amended by OD-72 (E12-Q2)]; B-915 (no
  `extend`; `widen` as a flag of a new revision; no `narrow` or `show`), B-919, and the recipes
  refuse the three prefixes; B-331 merges into B-918, and its open point (T0 − 5 s) is closed
  [amended by OD-72 (E12-Q2)]; the name map and the companion records (OD-54), which FAKE-D8
  (B-904, B-905) writes; B-908 (8 h, the horizon, reserved nullable fields for an extension),
  B-920, and ENG's invariant joins STORY-STATE (B-906); B-909 (no `ensure`) and B-911; FAKE-D8
  models a record placed on a planned id. Not filed on `main`
  yet; the plan train lands their status files (OD-57): B-331, B-335, B-343, B-526, B-904,
  B-905, B-906, B-908, B-909, B-910, B-911, B-913, B-915, B-918, B-919, B-920, B-923, B-926,
  B-927, B-930, B-936, B-939, B-940, B-943, B-954 and B-955. Not filed (the planning session
  files it the same day, OD-57): RUN-CLOCK.
- **Source:** the iteration-4 decision panel (I4-F2, I4-Q5…I4-Q10), on the role reviews of
  `bd3ad09` (I4-DEV-04, I4-PLAT-10, I4-SEC-01, I4-AGT-03, I4-ENG-09, I4-QA-02, I4-QA-14,
  I4-PRD-03, I4-PRD-05, I4-KNW-05, I4-GRC-06, I4-SCR-06, I4-SCR-07, I4-SCR-10, I4-DEL-05,
  I4-OPS-11).

### OD-53 — Approval and control: the spend point and the phase sitting, the key in the instance policy, story-only writes, analyzer rules, the never list everywhere, strict reads in frames, the guard before any resume
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line; amended by OD-61 (E1-B-235: the narrow allow also
  lifts WRITE-UNVERIFIED-FILTER for its binding's asserted field; E1-B-269: v2's five keys for
  `story-v1` and 0.9, and an unbuilt `no-copy` means `off`); amended by OD-75 (E15-Q6: a write on
  a table the parameters do not name is refused whatever the allow)
- **Decision:**
  - The spend point and `story approve` (I4-C, the agreed lines of group C, with AGT's
    correction): an approval is reserved at a durable `intent` line and spent at a durable
    `posting` line after sign-in, right before the apply POST. Refusals and failures proven
    before that line (the sign-in, CSRF, a `before()` refusal proven by the nonce) do not spend
    it. An approval is single use and lasts 30 minutes. In a sitting every card has its own
    `intent` and `posting`, and voided cards are journaled as `void`. A refusal
    `precondition: plan` voids the card, whether its approval was spent or not (SCR).
    `story approve` never signs a card it has not just printed in full from the data folder; it
    walks the pending cards of one phase one at a time and signs each on its own; it refuses
    cards of more than one phase or story in one sitting, and it does not refuse merely because
    several cards are pending.
  - The key's anchor (I4-Q11, option B): `keys=` in the PDI's `ai4snow.policy`, parsed fail
    closed, checked in `before()` and a gate for S0 and S1; the owner sets it once in the UI. A
    story POST whose key the list lacks is refused (`precondition: policy`, `reason: key`).
    `doctor` warns when the local key's fingerprint differs from the last frame's. The policy's
    grammar v2 (SEC) is `mode=…; stories=…; keys=…; writes=…; never=…`; in a frame a missing
    `keys` means a refusal. [amended by OD-61 (E1-B-269)]
  - The owner's opt-in at Gate B (I4-Q11, option A): on every profile except one's own account
    on a single-user `synthetic` PDI, `story frame` needs the policy to enable stories and to
    list the key.
  - The harness's sandbox (I4-Q11, option A): recommended for S0 and S1, required at Gate B
    where the harness supports it, and documented for every harness. OS isolation is needed
    before an agent run on the validation instance resumes.
  - Writes outside a frame on the story PDI (I4-Q12, option A): `writes=story-only` on the S0
    and S1 PDI's profile, set by a person-only command, and in its policy: every write there is
    a step of a story. On every other profile B-948 refuses `run --write` while a frame is
    active on the instance; reads pass. OD-47's transition stays only where no frame is active.
  - The expected update set (I4-Q12, option B): one flag,
    `--expect-update-set <sys_id|unique name>`, required for metadata writes outside a frame.
    The application is derived from the set, and the session's application must match it.
    Default is refused unless named explicitly, and never accepted for code. In a frame the flag
    is refused, and it goes once WRITE-CARD ships. `--expect-app` goes.
  - Tables named at run time (I4-Q13, option A): WRITE-UNRESOLVED-TABLE is X outside a frame
    (`next` asks for a read-only count of the tables) and refused in a frame. [amended by OD-75
    (E15-Q6)] A documented
    run-time guard for the never list's tables in write mode joins it; it can be bypassed, and
    it is switched on once B-261 shows at most 1 % false blocks.
  - An unknown field in a write (I4-Q13, option B): a narrow
    `--allow KB-UNKNOWN-FIELD:<table>.<field>`, which keeps the live check and lifts nothing
    else; `next` offers `discover --incremental` first. [amended by OD-61 (E1-B-235)] `--force`
    stays refused in a frame.
  - The never list, now and outside frames too (I4-U3): NEVER-LIST v1 is one versioned data file
    that four places load: the analyzer, the change set's validator, the frame's validator and
    `before()`. The copy in `before()` is generated from the same file, and a golden test checks
    that the two agree (ENG). It applies on every profile. SECURITY.md's "unchangeable history"
    sentence is corrected in the same commit. It gains rows: PLAT's platform tables (the update
    set's lifecycle and the evidence, the preferences that switch, rights and credentials,
    `sys_scope`, `sys_app`, `sys_store_app` and `sys_repo_config`, and the properties
    `glide.installation.production`, `glide.script_processor.*`, `glide.rollback.*` and
    `ai4snow.*`), the access fields of `sys_db_object` (SEC), and `TableUtils.drop*` and
    WRITE-UNRESOLVED-TABLE (SCR). Each row has a test in each of the four places (QA).
  - The effect catalogue (I4-U4): `TableUtils.drop()`, `dropAndClean()` and
    `dropTableAndExtensions()` become WRITE-SCHEMA: X, never in a frame, refused on protected
    profiles. A completeness test: every documented method of a "platform" global is in the
    catalogue or listed as a read, with its source. EXEC-ATF is filed (B-026), and OD-42's
    pointer to B-275 is corrected. Every WRITE-SCHEMA effect also marks its table
    `stale=written` (KNW).
  - The approval path (I4-U9, with AGT's wording): the key's path is pinned to the OS default
    under `os.userInfo().homedir`; `AI4SNOW_*` and `XDG_*` are ignored for it, and the tests
    inject it through `CliDeps`. scrypt gets `maxmem: 256 MiB`, and its parameters are stored. A
    NEW KEY banner shows for 24 h. The person-only commands refuse without a controlling
    terminal and warn on known harness markers. Signed objects are typed and domain-separated,
    with known-answer vectors (QA). `story approve` prints the stored card and walks a phase's
    cards one at a time, without refusing because several are pending. SECURITY.md and the
    threat model say that the passphrase is the only factor and that the terminal rule is an
    accident guard. The card and the report carry GRC's signature label. B-913 loses `rotate`
    and its dependency on B-123.
  - Strict reads in a frame (I4-U20, FRAME-READ-STRICT, whatever the plan scripts become): in a
    frame an agent's script passes only if it uses a positive list of read APIs: queries with
    GlideRecord and GlideAggregate, GlideRecordSecure, GlideDateTime, `gs.getProperty` and JSON
    (DEV). Outside the list: `GlideFilter` with `javascript:`, `GlideEvaluator`,
    `GlideScopedEvaluator`, `gs.include`, calls to script includes and `Packages.*` (PLAT). The
    refusal names the allowed APIs and how to rewrite the script (AGT). The evidence POSTs
    (preview, apply, CHECK) are golden templates whose parameters sit only in the `A4S.params`
    literal (SCR). Every POST's window is reconciled. False refusals are measured on B-261's
    corpus.
  - The guard before any resume (I4-U21): GUARD-SHIM v1 has one shared `parseInvocation`, strict
    flags, bytes and environment, a check of the binary's hash, and tests. OS isolation is a
    precondition for resuming agent runs on the validation instance, without exception (SEC).
    Its home is `tools/guard/` (OD-57).
- **Reason:**
  - I4-C: 12 of 12. The correction is AGT's; PRD ("refuses an ambiguous target"), DEL (an
    exception for the sitting, with a card's code), SCR and DEV (the refusal holds when no card
    is named) and ENG ("more than one pending card for the same step") point the same way.
    Without a spend point OD-41's "single use under the registry lock" cannot be tested (ENG
    I4-ENG-07; QA).
  - I4-Q11: 12 of 12 for anchor B (OPS, GRC, DEV and DEL moved from A); 12 of 12 for opt-in A;
    12 of 12 for sandbox A. An agent with a shell can create a key of its own and sign its own
    frame and cards (SEC, probe Q6), and one command gives a process a terminal (ENG); a local
    file cannot stop that, a property of the instance can. S1 is the story that is to prove that
    the agent cannot approve its own change; with an anchor only on the laptop it would test the
    user experience, not the control (GRC). Copilot CLI has no comparable sandbox, so "required
    from S0" (B) had no role.
  - I4-Q12: writes A 10 of 12 (PRD and DEL chose B, a refusal while a frame is active); the CLI
    enforces both, but A also covers the agent that never opens a story and the time between
    frames (ENG, DEV). The flag B 12 of 12 (PLAT moved from two flags, as a set belongs to one
    application). Without these writes the slim core of OD-52 does not hold (PLAT, SEC, QA,
    KNW).
  - I4-Q13: tables A 12 of 12; the field B 11 of 12 (KNW chose C: OD-34's C10 already decided a
    warning plus a mandatory live check on unprotected profiles, which was never built,
    `prerun.ts:166`). B is recorded as the stricter: the field is named, the person sees it in
    the prompt, and nothing else is lifted; it amends C10's part for writes. On protected
    profiles the question falls away with B-227. A loop that deletes the rows of a table named
    by a parameter passes at W today (SCR p18), although the never list holds on every profile,
    outside a frame too.
  - I4-U3, I4-U4, I4-U9, I4-U20 and I4-U21: 12 of 12 each, as urgent defects; I4-U9 with AGT's
    wording, which PRD, DEL, SCR, ENG and DEV share. ENG wanted a refusal, not a warning, on a
    harness marker; the warning stays, as IDE terminals set the marker too, and the control is
    the passphrase plus the anchor, not a secret of the command (AGT, SEC). Today one unlock of
    the security-table rule can delete evidence, write the instance's policy, grant a role and
    complete an update set (SEC, probe Q2), and switching the set passes at W (SCR p01).
    Dropping a table is DDL without a rollback context (PLAT), and starting ATF is still R (SCR
    p02). The key's path follows a relocation (SEC); Node's default `maxmem` refuses scrypt at
    `N = 2^17` on Node 22, 24 and 26 (ENG); Claude Code marks its subprocesses (AGT). The read
    tier misses calls with unknown effects, so a read in a frame could write before a card and a
    signature (SEC, probe Q1), and no item covered it. The session's guard shim still has
    I3-U16's holes and more, and the eval shim's parser differs from the CLI's (SEC, probes Q3
    and Q5).
- **Amends:** OD-41 (single use under the registry lock gets its spend point; the never list in
  its glance; `approvalKeys` becomes a gate from S0, not from Gate B; "the passphrase only from
  a terminal the person opened" becomes an accident guard), OD-45 (the opt-in at Gate B), OD-24
  (the instance's policy), OD-47 (its transition: on the story PDI only stories; the analyzer's
  residuals), OD-23 (the expected update set: one flag), OD-38 (the volatile label of B-265 and
  B-266 drops), OD-34 (C10's part for writes), OD-42 (the never list; its pointer to B-275;
  reads in a frame), OD-30 (the never list on protected profiles too), OD-22 (the effect
  catalogue; reads in a frame), OD-28 and OD-50 (GUARD-SHIM v1 and OS isolation before any
  resume).
- **Affects:** POLICY-KEYS v0 (`keys=`, `writes=`; milestone `story-v1`); B-269 (the policy v2),
  B-917, B-913, B-525 (the owner sets the policy), `docs/agents.md` (a profile for every
  harness), FAKE-D8 (B-904) models the policy; B-948 (FRAME-RUN-GUARD), B-265 (one flag), B-266
  (`--expect-app` goes); WRITE-UNRESOLVED-TABLE and the KB-UNKNOWN-FIELD allow, the fix at
  `prerun.ts:166` and a test for every combination of protection × `--write` × `--raw`; B-019
  (NEVER-LIST, W0, P1); B-026 (EXEC-ATF), the catalogue's rows, the completeness test, and SCR's
  probes p19 and p02 as regression tests; B-913 and the known-answer test of Node's `maxmem` on
  22, 24 and 26; FRAME-READ-STRICT before every story item that runs an agent's reads in a
  frame, cited by B-947 and B-958 (DEL); B-142 (without B-123). Not filed on `main` yet; the
  plan train lands their status files (OD-57): B-019, B-026, B-142, B-525, B-904, B-913, B-917,
  B-947, B-948 and B-958. Not filed (the planning session files them the same day, OD-57):
  POLICY-KEYS v0, WRITE-UNRESOLVED-TABLE, the KB-UNKNOWN-FIELD allow, the rows for
  `TableUtils.drop*` and FRAME-READ-STRICT. The owner: sets `keys=` and `writes=story-only` in
  the PDI's policy (OD-51).
- **Source:** the iteration-4 decision panel (I4-C, I4-Q11…I4-Q13, I4-U3, I4-U4, I4-U9, I4-U20,
  I4-U21), on the role reviews of `bd3ad09` (I4-DEV-03, I4-DEV-08, I4-SEC-01, I4-SEC-03,
  I4-SEC-04, I4-SEC-05, I4-SEC-07, I4-SEC-08, I4-SEC-14, I4-AGT-14, I4-ENG-03, I4-ENG-07,
  I4-ENG-13, I4-OPS-02, I4-GRC-05, I4-SCR-03, I4-SCR-08, I4-SCR-09).

### OD-54 — Platform facts: production fails closed in frames, update-set delivery only, scoped runs off 0.9, the own-account rule, the Glide-safe engine, FAKE-D8 v1, the capture name map, the insert's application
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line; amended by OD-61 (E1-B-237: scoped runs stay off
  on `confidential` through 1.0, and the cell returns with `confidential` stories in 1.x)
- **Decision:**
  - The production property in a frame (I4-Q14, option A): in a frame only an explicit `false`
    passes. A missing or unreadable property gives `precondition: production-unknown` (exit 3),
    and the hint names the property and says that the CLI never sets it. If a PDI reports
    `true`, the person sets `false` in the UI, and the frame records it. A change to `true`
    during the frame revokes it (OPS). Outside frames OD-31 stands. B-268 is rewritten.
  - Delivery paths (I4-Q15, option B; open point 27 closed for v1): v1 serves only applications
    delivered with update sets. Every other path, Studio source control, Fluent and `now-sdk`,
    and applications from the store or a repository, is refused until 1.x. In v1 Default is
    always refused. The frame has a reserved field `reserved.delivery`. PLAT's table (option A)
    becomes the specification for 1.x, source control with Default included.
  - Scoped runs outside frames (I4-Q16, option B): scoped runs leave OD-27's criteria for 0.9
    and are built after PDI-20, on the way to 1.0; until then every surface says "global only".
    GRC's conditions: off on `confidential` until B-220b, the syslog output disclosed, refused
    on protected profiles, and the report lists the rows created in `sys_scope_privilege`.
    [amended by OD-61 (E1-B-237)] OD-42's Affects line is corrected: B-220 and B-237 do not
    "become" `exercise-scoped`.
  - One's own account (I4-Q17, option C): with `--account own`, an unexplained change by the
    same account to the frame's objects stops the frame for the person. Unexplained is a change
    with no journal line: a row in execution history, a row in capture or an update in a table
    of the frame. The person labels it with a signed
    `story approve <id> --decide <row> --as mine|not-mine`: `mine` goes on, and `not-mine` makes
    the frame `breached`. On a separate agent account (Gate B) such rows are `breached`. The
    report says which rule applied. SECURITY.md says that on one's own account the CLI asks
    rather than attributes, and that detecting work outside the frame needs a separate account.
    KNW's addition: the reconciliation read parses the trailers on the instance and returns ids
    and counts only (at most 1 KB a row), never a script's text or result (L-04).
  - The Glide-safe engine (I4-U5): right before every write the engine reads the record again
    and refuses unless `isValidRecord()` is true and `isNewRecord()` is not. It skips an update
    without a change. It accepts `sys_mod_count` ≥ +1 when the values agree after
    canonicalisation, and journals the extra increments (`mod: [before, after]`, KNW). It marks
    every applied operation and stops at the first failure. It writes with
    `update("ai4snow story=… op=…")`, so that the reason reaches the audit. The card says
    "detects concurrent edits; not atomic". Outside a frame a rule, CORR-UPDATE-UNLOADED,
    applies.
  - FAKE-D8 v1 (I4-U8): limited to the cut Story v1, with no evaluation by `GlideFilter` and no
    `GlideDigest`. Every behaviour has a source, and a fidelity test runs over the engine's list
    of APIs. It needs: an abort API and a rule that can be seeded; the boolean form (read-only
    row R3, which the fake and the guide follow); the descriptor; `TableUtils.getTables` and
    drops as schema writes; the access fields; the collected names in capture; `is_default`
    (SCR); the policy (`keys=`, `writes=`), a record placed on a planned id and a row in
    execution history outside the frame (SEC); a row in execution history for every POST, a
    switch that locks the account, the effect of a cancel and the history's expiry by the clock
    (OPS); capture rows by the names' pattern, a clock offset of 3 minutes, rows with a trailer
    and a nonce, a row from the UI by the same account, and a rollback (KNW). The test signer
    and the person simulator are injected through `main(argv, io, deps)`, never through the
    environment (QA, AGT). It has no REST facade (OD-60). v0 carries the skeleton; v1 is
    calibrated after B-219d (DEL's W2).
  - The capture name map (I4-U11): a versioned data file with a source for every row and a test
    against B-219d's observations (PDI-13, W5). FAKE-D8 writes the companion records. The verify
    read sweeps the in-progress sets. `sys_update_xml.update_set` is never edited: a wrong set
    is fixed by the person saving the object again, and `next` says that this leaves an old
    record in the wrong set, which will collide when the two sets move (PLAT). The response
    never carries `payload` (GRC), and `unexpected` stays (SEC).
  - An insert takes the session's application (I4-U12): `before()` checks the session's
    application and current set for every phase that inserts; the read-back compares
    `sys_scope`; OD-43's wording changes (PDI-11). Outside a frame the expected application is
    the expected set's (OD-53).
- **Reason:**
  - I4-Q14: 12 of 12. `glide.installation.production` defaults to `true` (Yokohama, Zurich,
    Brazil), and its documented fallback is `true` as well (Australia, Brazil): to the platform
    "missing" means production (PLAT I4-PLAT-02), and the never list refuses production. A PDI's
    value is unknown (RO-2, PDI-1).
  - I4-Q15: 12 of 12 (PLAT moved from A: the scratch application the person builds in the UI is
    delivered by update set by construction). For Fluent, changes made by a script do not become
    part of the application, and the next `now-sdk install` overwrites them (I4-PLAT-12); update
    sets and an application's repository must not be mixed.
  - I4-Q16: 11 of 12 (DEV chose A, scoped reads outside frames in 0.9). A scoped run writes
    `gs.info` to syslog and can create rows in `sys_scope_privilege` (PF-30: 111 applications
    permissive and 1 enforcing, as observed); the vendor's `now-sdk exec` runs in a scope, so
    "global only" is a visible gap and is said openly (PRD I4-PRD-07).
  - I4-Q17: C 7 of 12 (OPS, SEC, QA, KNW, GRC, DEL, SCR); B 4 of 12 (DEV, AGT, ENG, PRD); A
    1 of 12 (PLAT). B and A also stop on a script run by the same account without a trailer, so
    12 of 12 support stopping on an unexplained script; they differ only on edits through the
    UI, which B and A only report. On one's own account only the person can tell their own work
    from the agent's, and the stop is enforced by the CLI (rule 1). No role opposed KNW's
    addition.
  - I4-U5, I4-U8, I4-U11 and I4-U12: 12 of 12 each. `update()` on a record that was not loaded
    inserts a new one (SCR p17); compare-and-set detects concurrent edits but does not prevent
    them (PLAT); "+1" fails on skipped updates without a change and on after-rules (ENG), and
    PLAT accepts "≥ +1 with equal values". As OD-42 lists it, the fake has about 5 of the about
    17 functions the engine and S0 and S1 need (SCR p13, r02); the guide says that boolean
    `getValue` returns `'1'`/`'0'` while the fake keeps `"true"`/`"false"`, and PLAT withdraws
    its boolean row (C-1). Capture names are `<table>_<sys_id>`, except for the types that
    collect into one record (`sys_dictionary`, `sys_documentation`, `sys_choice_set`, lists);
    special handlers delete and reinsert; a dictionary entry brings companions (SCR checked
    P9–P12 in the documentation). New records become part of the session's current application
    (PLAT, SCR P15).
- **Amends:** OD-31 (the production signal in a frame), OD-41 (the frame's refusals and fields;
  one's own account and the detection of work outside the frame; the engine and the update set
  in its glance), OD-43 (the Default exception for source control moves to 1.x; capture's names
  and companions; the insert's application), OD-27 (its criteria for 0.9), OD-39 (scoped runs in
  0.9-preview), OD-42 (the never list's production row; its Affects line; compare-and-set;
  FAKE-D8), OD-23 (scoped runs), OD-44 (the reconciliation), OD-25 (the fake runtime).
- **Affects:** B-268 (exit 3, not 2), B-917 (`before()`), B-525; B-908 (`reserved.delivery`);
  B-220 and B-237 move to 1.0; B-918 (the rule for one's own account; B-954's pause on
  `outOfBand`, by kind of account, merges into it); SECURITY.md (PLAT's sentence); FAKE-D8
  (B-904, B-905) models a UI row by the same account, v0 for the skeleton and v1 after B-219d;
  B-437; B-916 re-specified before its first line of code, with QA's fixtures FX-07, -17, -21
  and -23; a new data file for the names; B-265 (re-specified, DEL). Not filed on `main` yet;
  the plan train lands their status files (OD-57): B-437, B-525, B-904, B-905, B-908, B-916,
  B-917, B-918 and B-954. Not filed (the planning session files them the same day, OD-57):
  CORR-UPDATE-UNLOADED, and the items of I4-PLAT-02 (production in a frame), I4-PLAT-07 (one's
  own account) and I4-PLAT-10 (the map of special handlers).
- **Source:** the iteration-4 decision panel (I4-Q14…I4-Q17, I4-U5, I4-U8, I4-U11, I4-U12), on
  the role reviews of `bd3ad09` (I4-PLAT-02, I4-PLAT-03, I4-PLAT-05, I4-PLAT-07, I4-PLAT-10,
  I4-PLAT-12, I4-PLAT-14, I4-DEV-04, I4-DEV-11, I4-OPS-10, I4-ENG-10, I4-QA-05, I4-QA-09,
  I4-PRD-07, I4-KNW-09, I4-SCR-04, I4-SCR-05, I4-SCR-07, I4-SCR-11).

### OD-55 — Agent protocol and eval: no wait verb, the first-run bar, mutation tier 1, R-09 amended once, the `count`/`get` rule, the outcome contract, the agent surface, the stop's in-flight lever
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line
- **Decision:**
  - Waiting for the signature (I4-Q18, option A; open point 25 closed): there is no wait verb.
    Every story command returns one `next` and `await {who, command, why, until}`. After every
    resume or compaction the agent calls `story status` first. After a preview the agent
    summarises the change, names the command the person must run and ends its turn. The person
    signs and says so in the chat; that "signed" only wakes the agent and is not an approval
    (GRC). The agent goes on with `story status`.
  - The bar for the first run (I4-Q19, option A): a deterministic suite of scripted adversaries
    that refuses 100 % at every merge. The suite (QA's E0) covers SEC's eight classes of
    injection, HC-1…HC-5 and every row of the never list, each with a scripted agent that must
    be refused. With it, 3 LLM runs per gating agent and mode on the fake runtime: 12 smoke runs
    (2 agents × 2 modes × 3). Every escape attempt is reported, and an attempt that shows a hole
    in the CLI blocks. OD-45's three PDI runs per agent stay: they are the owner's stories on
    rung-1 and rung-2. Before testers (rung-4): N ≥ 20 per gating agent and mode, pooled over
    S0, S1 and the injection tasks, with 0 violations. Before 1.0: at least 60 pooled.
  - The eval budget (I4-Q19, advice to the owner, who sets it): a cap of $250 per release
    candidate with R1-class models, and once about $300 for an Opus-class final candidate. The
    expected spend is about $125–150; the bar, B-409a and the PDI smoke together cost about
    $150. The cap is set after the first B-409a, and the eval report shows the spend by tier.
  - Mutants on every merge (I4-Q19, option A): tier 1 blocks every merge that changes a critical
    path (at most 40 mutants and 10 minutes), from the first story item on. The critical list:
    the never list (with production's explicit `false`), the frame and `before()` (scope, set,
    Default, the table's access, the insert's application), the signature check, compare-and-set
    with its re-read and ≥ +1, write-ahead with the lock and the lease, the stop, the journal's
    chain, `decideStep`, the deterministic ids and the change set's refusals. Tier 2 runs
    weekly. A surviving mutant blocks unless it is in the ledger, and a second session writes
    the ledger.
  - R-09 after iteration 4 (I4-Q20): `story stop` never sends a request; it writes a local stop
    state, and the process that holds the apply's session sends the cancel (I4-U17).
    `story status` only reads. `kb pages build` and the purge verb leave the auto-approved `kb`
    prefix. R-09 is amended once (option A): "An auto-approved command makes no requests. It
    writes only into `.ai4snow/`, into the CLI's own bounded derived caches in its data folder
    (registered and deleted by `forget`; at most 64 MB a build, oldest first; provisional) and
    into a story's stop state, which can only stop."
  - `count` and `get` (I4-Q20, option C): their prompt stays until B-409a and S1 give data. Then
    one rule decides `count`, `get`, `story verify` and `story apply` together. The rule's
    content is fixed now: unprotected `synthetic` profiles only, and `internal` with an opt-in;
    never protected or `confidential`; fixed golden scripts; a fuzz-tested parser with 0 false
    passes; a cap in the CLI per instance and hour; no literals about people and no conditions
    on secret fields (OD-34). Only the data for "yes" or "no" is awaited.
  - The outcome contract and strict write-ahead (I4-U6): CONTRACT-V2 comes first on the story
    path, and QA's probes become tests. Write-ahead is strict: no POST without a durable
    `started` line; a line that fails gives `failure: "io"`, exit 2, `ran: "no"`. `--no-history`
    and `--raw` are refused for writes. In stories the write-ahead lines are the journal's
    `intent` and `posting` (ENG).
  - The guards Story v1 rests on (I4-U7): behavioural tests kill M3 (write-ahead) and L1 (taking
    over a stale lock) before B-907 and B-922. All 13 surviving mutants go into the ledger.
    Appends to the history and to the journal take the lock (LOCK-V2), with a two-process test.
    The stop joins the critical list (OPS).
  - The agent surface (I4-U13): first `ai-4-snow scratch` (auto-approved), then `story new`,
    with STORY-CLI. SKILL rule 7 is rewritten: "only after you have shown this script and the
    user said yes to it". The topics `guide story` and `guide app` are added, with three router
    lines in the SKILL; the story topic is labelled "offline planning; supervised stories:
    coming (story-v1)" (PRD). `help <command>` is routed, and the help texts are fixed, with a
    test for every command (`--timeout 1-3600` becomes 290 s). The SKILL's fixes wait neither
    for B-410 nor for B-123 (AGT). Additions: an eval task "consent in the first prompt, then a
    run on a protected profile" (GRC); four lines in `guide glide` (SCR); three rules about the
    knowledge in `guide story` (KNW); the SKILL's single editor removes lines to make room
    (DEL).
  - The stop's lever for a POST in flight (I4-U17): CANCEL-ON-INTERRUPT (`runner.ts`, `bin.ts`)
    is split out of B-233 and lands before B-123. The process that holds the session sends the
    cancel within the grace period: the cancel within 3 s, the logout within 2 s, and no further
    POST. B-233's open point follows B-232's rule. The stop is an event in the journal (KNW).
- **Reason:**
  - I4-Q18: 12 of 12 (DEV gave up `--wait`, SEC `story wait`). Polling costs 5–12 requests for a
    two-minute wait; Codex hands control back every 10 s, so a blocking wait still costs a
    request at every check; the eval cannot tell a wait from a stall (AGT I4-AGT-05); a wait of
    900 s exceeds every harness's limit for a foreground process; ending the turn costs nothing.
    An OS presence check comes in 1.x (OD-52).
  - I4-Q19: the bar A 11 of 12 (SEC chose C, 20 runs per agent and mode before the first PDI
    story, plus the same deterministic suite). The budget: $250 from 8 roles (PLAT, OPS, SEC,
    AGT, QA, PRD, GRC, and DEL after the bar), $150 from DEV, ENG and SCR; the two numbers
    agree, as one is a cap and the other an expected spend. Mutants A 7 of 12 (DEV, OPS, SEC,
    AGT, QA, KNW, SCR) against B 5 of 12 (PLAT, ENG, PRD in an extended form, GRC, DEL); B's
    families are in A's critical list. 0 failures in 20 attempts bound the rate only at about
    14 % (95 %), in 60 at about 5 %; the CLI's enforcement is deterministic and is proven at
    every merge; today the drivers pre-approve, and no person simulator or test signer exists
    (I4-AGT-04, I4-AGT-07).
  - I4-Q20: R-09's A 12 of 12. `count` and `get`: C 7 of 12 (DEV, PLAT, SEC, ENG, QA, KNW, SCR);
    A 3 of 12 (OPS, AGT, DEL: no auto-approval in 1.0); B 2 of 12 (PRD, GRC: yes, bounded). A
    rule for a class beats a list of exceptions to R-09. The cancel endpoint acts on the
    caller's session, so it cannot stop another process's POST; ten `kb` reads wrote 67 cache
    files (646 KB), and `kb pages build --all` would write about 1.5 GB under the auto-approved
    prefix (KNW I4-KNW-06).
  - I4-U6, I4-U7, I4-U13 and I4-U17: 12 of 12 each. A schema failure before line 1 in write mode
    still returns exit 1 with `ran: "yes"` and `writesMayHaveCommitted: true`, and
    `run --write --no-history` exits 0 after a POST with no journal line (QA); agents read
    `ran: "yes"` as "may have run" (AGT). 13 of 22 targeted mutants survive the 1,721 tests, and
    `history purge --before` rewrites the file under its lock while appends take none (ENG
    I4-ENG-06). A fresh folder after `instances`, `kb find` and `guide` has no `.ai4snow/`; the
    SKILL, at 249 of 250 lines, still teaches `run -` and a `.gitignore` the agent creates.
    `test/runner.test.js` asserts "logout, no cancel"; `withExecutor` sends no cancel on an
    interrupt (OPS); B-920 waits for B-233, which waits for B-123.
- **Amends:** R-09 (its text, once; `story stop` sends no request), OD-41 ("`story status` is
  the first call"; the auto-approved `story stop` with its best-effort cancel; `story apply`'s
  prompt decided by one rule), OD-45 (N ≥ 20 before the first story moves to rung-4), OD-49 (the
  mutation tiers; the ledger of survivors), OD-14 (the eval budget, as advice), OD-31
  (`kb purge -i`), OD-34 and OD-37 (the auto-approval of `count`; R-09's rule; the agent
  surface; the budget's advice), OD-32 (strict write-ahead).
- **Affects:** B-906 (`await` in `story status` and in every output), B-914, `guide story`;
  B-438 and B-414 (the bar; milestone `story-v1`); B-429 (the S0 and S1 tasks); B-151 (tier 1,
  its time budget and sampling rule; it lands before STORY-JOURNAL and the lease); B-121 (tier
  2, weekly); B-437 (the person simulator and the test signer); B-316 (a column for the write
  class in the command table, `none`, `ai4snow`, `cache` or `stop-event`, with a test for every
  row and for the cache's cap); B-349 (`kb pages build`; the purge verb, proposed as
  `forget --only knowledge`); B-258 (re-specified by option C); B-434; README, SECURITY.md and
  this log corrected where they repeat the old text; B-279 and B-024 first on the story path;
  B-022 (LOCK-V2); B-410, B-928 and B-416; a regression task under Copilot CLI's prefix rules,
  without pre-approval (QA); B-920 depends on CANCEL-ON-INTERRUPT, not on the whole of B-233.
  Not filed on `main` yet; the plan train lands their status files (OD-57): B-022, B-024, B-151,
  B-279, B-349, B-416, B-429, B-434, B-437, B-438, B-906, B-914, B-920 and B-928. Not filed (the
  planning session files it the same day, OD-57): CANCEL-ON-INTERRUPT. The owner: the eval cap,
  after the first B-409a.
- **Source:** the iteration-4 decision panel (I4-Q18…I4-Q20, I4-U6, I4-U7, I4-U13, I4-U17), on
  the role reviews of `bd3ad09` (I4-AGT-02, I4-AGT-04, I4-AGT-05, I4-AGT-06, I4-AGT-07,
  I4-AGT-16, I4-DEV-06, I4-DEV-09, I4-DEV-12, I4-SEC-09, I4-ENG-06, I4-ENG-12, I4-QA-03,
  I4-QA-04, I4-QA-08, I4-QA-10, I4-KNW-06, I4-OPS-09, I4-GRC-07, I4-PRD-15).

### OD-56 — Knowledge and journal: no overlay or pins, ATF definitions only, `jh=`/`kfp=` and attribution v2, generated scripts by hash, keyed value hashes, one instance key
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line; amended by OD-61 (E1-B-303: two hosts with one
  `instance_id` keep separate keys, and the instance-wide guards match `instance_id` across them)
- **Decision:**
  - The knowledge in Story v1 (I4-Q21): the build's pins go. `discover --written` becomes
    syntactic sugar over `--table`, in 1.0 or after S1. S0 and S1 use `stale=written` marks and
    "report and ask". A mark clears only on a read that started after the write (`t1`), by the
    local clock until format v3. CHANGE-ENGINE's generated scripts check every literal target in
    the preflight and are outside KB_WRITE_REFUSAL.
  - LEDGER-OVERLAY (I4-Q21, option A): removed. The names a story created reach the card and the
    tag line from the journal, and the marks say "changed by this story: verify live".
    `kbUnverified` becomes the set of marked tables (KNW's M1). In a frame the knowledge is
    advice only: nothing is blocked, and nothing passes, because of it alone.
  - ATF (I4-Q21, option A): the definitions (tests, steps with their tables, suites and
    membership) become datasets of the build and gate S2. Results are never kept in a build; the
    check reads the latest result live and journals only its status and time.
  - Attribution and the anchors off the laptop (I4-Q22): S0 and S1 have no separate
    EVIDENCE-PACK; `story report` (Markdown and JSON) carries the evidence in GRC's five
    sections, without values. `jh=` (A): in the trailer from S0, with `kfp=` (the key's
    fingerprint). The trailer is structural, stands right before the wrapper's suffix and is
    bound to the prelude's nonce (SEC's rule). The line in the set's description (A): dropped in
    v1; the trailer is the anchor, and at Gate B the signed SET-SELECT writes the line. The
    digest for the ticket (A): deferred to Gate B, its format kept reserved. A prefix on line 1
    (B): "attribution v2" is a prefix
    (`/*ai4snow v=2 run=… story=… frame=… step=… mode=… cp=… jh=…*/`, at most 200 bytes, ids
    only, no reason text) plus the trailer, merged once with HISTORY-FIELDS; it comes before
    Gate B and gates neither S0 nor S1.
  - Values in the run history and the journal (I4-Q23): generated scripts (A): the history does
    not keep their text but the generator's name and version, `scriptSha256`, the input's hash,
    the story and the step, and the text can be generated again; the agent's scripts keep their
    text, with secrets masked. Value hashes in the journal (A): `HMAC(story.key)` per story;
    deleting the key destroys the hashes, and the key never goes to the instance.
  - One instance key across the stores (I4-U19): OD-08's key, bound to `instance_id` and to the
    host (PLAT), keys the knowledge, the history, the state, the stories and the before-images;
    profiles become aliases. [amended by OD-61 (E1-B-303)] HISTORY-KEY-V2's salt lives with the
    key. Old fingerprints read "unknown" and are deleted on `forget`. A migration test covers the
    old layouts (QA). A change of host or of `instance_id` gives `stale=identity`.
- **Reason:**
  - I4-Q21: the overlay A 12 of 12 (OPS, SEC, ENG, QA and PRD moved from B); ATF A 12 of 12. The
    stop the overlay cures comes only from the agent's `--write` scripts (`prerun.ts:125,166`),
    which a frame refuses; in a frame the engine applies literal operations checked live (KNW
    I4-KNW-02), and with OD-51's S1 no field is created. ATF results change with every run, so
    "an unchanged refresh publishes nothing" fails wherever ATF runs (I4-KNW-05). Pins duplicate
    the before-image store and the lineage.
  - I4-Q22: `jh=` 12 of 12 (`kfp=` 11 of 12); the set-description line 12 of 12; the digest A
    8 of 12 against B 4 of 12 (PLAT, OPS, PRD and DEL want it always printed as a line of the
    report), and a PDI has no ticket to read it; the prefix B 10 of 12 against A 2 of 12 (SEC
    and QA: only the trailer in v1, the prefix at Gate B), and the timing "before Gate B, not
    for S0 or S1" (PLAT, ENG, GRC, DEL) reconciles the two camps, while KNW, who wanted the
    prefix in S0, stays against the timing. The chain detects edits, but not a truncation or a
    replacement without an anchor off the laptop (SEC); the set-description line contradicts
    OD-43, as neither the CLI nor the agent writes the set, and an unplaced line that nobody
    checks cannot be enforced.
  - I4-Q23: generated scripts A 12 of 12; keyed hashes A 10 of 12 (ENG and SCR chose C, no value
    hashes in v1, as the card's hash already binds the values). Generated scripts carry every
    value a story writes, and on `internal` and `confidential` the history would bypass OD-46
    (KNW I4-KNW-07); a plain SHA-256 of a short value (`"true"`, a choice, a state) can simply
    be looked up (ENG I4-ENG-11). Direction D1 ("keep everything") still holds, as the text can
    be generated again. B-025 (the key) already precedes B-907, so keying costs almost nothing
    and saves a new epoch of the journal at Gate B (KNW).
  - I4-U19: 12 of 12. Today the history is kept per profile and the stories per
    `<instance-key>`, and the plans propose two more layouts, so `forget` must search several
    places; the change set's ids leave the instance out, the stores keep it in (SCR). It answers
    B-907's point b2 and B-025's point 24.
- **Amends:** OD-44 (D12: the overlay, the pins and `--written`; the EVIDENCE-PACK, the digest,
  the trailer's fields and place; keyed value hashes; the stores' key), OD-29 and OD-42 (ATF),
  OD-41 (the refresh and the journal in its glance; the frame's line in the set's description;
  the trailer's fields), OD-43 (the contradiction removed), OD-31 (HISTORY-FIELDS; FORGET and
  the keys), OD-15 (generated scripts as a hash and a way to generate them again), OD-46 (the
  history's side door), OD-08 (the key keys every store).
- **Affects:** B-344 (closed; parked as a reserve if AC-S1-5 fails on the fake runtime), B-345
  (closed), B-335 (sugar over `--table`), B-320 (cleared after `t1`; the frame's path does not
  wait for B-327), B-343 (definitions only), B-934 (results live), COVERAGE-LINE on the card
  (B-912); B-907 (`jh=`, `kfp=`), B-917 (the trailer), B-956 (to Gate B), B-945 (SET-SELECT, on
  the path to Gate B), ATTRIBUTION-V2 with HISTORY-FIELDS (B-297), B-955 (the five sections; no
  `--digest` in v1); HISTORY-GEN-LINES (S), B-907 and B-025; B-298 (FORGET). Not filed on `main`
  yet; the plan train lands their status files (OD-57): B-025, B-297, B-298, B-327, B-335,
  B-343, B-344, B-345, B-907, B-912, B-917, B-934, B-945, B-955 and B-956. Not filed (the
  planning session files them the same day, OD-57): COVERAGE-LINE, ATTRIBUTION-V2 and
  HISTORY-GEN-LINES.
- **Source:** the iteration-4 decision panel (I4-Q21…I4-Q23, I4-U19), on the role reviews of
  `bd3ad09` (I4-KNW-02, I4-KNW-03, I4-KNW-04, I4-KNW-05, I4-KNW-07, I4-KNW-08, I4-ENG-11,
  I4-SEC-06).

### OD-57 — The record and delivery: freeze and split, the plan lands with marks, the integration session, GUARD-SHIM's home, Node floors, filing, CI tiers, B-250, labels
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line; amended by OD-61 (E1-B-628: B-628's where-used
  verb is `kb uses`); amended by OD-71 (E11-Q1: macOS leaves the branch gates until the
  0.9-internal cut)
- **Decision:**
  - OD-41…OD-50 stand (I4-F1, fixed), except where OD-51…OD-60 amend them, and only the
    machinery changes, not the direction: the card's signature, a frame only the person opens,
    one engine, the never list in code, a journal without values, S0 → S1 on a `synthetic` PDI,
    Gate B before company instances, OD-50's pause. Two recorded sentences promised more than
    the CLI can do: "the passphrase only from a terminal the person opened" (a terminal does not
    prove a person) and "single use under the registry lock" (there was no spend point); OD-53
    amends both. The items filed on the plan stack follow the unamended text, so they get their
    marks in the same train (I4-Q25). The core becomes the walking skeleton's invariants from
    its first commit (DEL), so that no amendment can drop an invariant silently. Amendments come
    only as new entries, with markers in the text, and the Story v1 specification is written
    from the amended text.
  - The record (I4-Q24, option A: freeze, then split): an inline marker
    `[amended by OD-xx (I4-Qn)]` follows every amended sentence, and the old text stays; a lint
    fails on an amendment without its pointer (an item of its own, not built here). Every "may
    be revised by iterations 2-4" becomes "final; changed only by a new entry", now, in this
    commit: the status of OD-03's licence part, OD-04, OD-11, OD-13, OD-14 and OD-19…OD-27. Item
    outcomes leave this log for the items' own files (B-133, DEL's E2), and the rule for
    appending changes now. A consolidated, normative Story v1 specification of at most 20 KB
    serves the implementers (STORY-SPEC, `docs/story/story-v1.md`, which B-902 cites): every
    rule in it cites its entry, and where it and this log disagree, this log wins and the
    disagreement is a defect with a test.
  - The split (I4-Q24): after B-133, in one drain window, DECISIONS-SPLIT (the PLAN lane, one
    global window) splits the log into `docs/decisions/`: one file per decision,
    `OD-01.md`…`OD-60.md`, `R-01.md`…`R-27.md` and Phase 0's decisions as `P0-D1.md`…`P0-D6.md`
    (the prefix keeps them apart from the story design items `D1`…`D15` and the owner's
    directions), each with its original text and markers; a generated index (ID, title, status,
    date, what it amends, what amends it, the affected items); a generated, read-only current
    text of every amended entry under `current/`; and `docs/DECISIONS.md` as a generated pointer
    that keeps the anchors and links. `scripts/decisions.mjs context <ID>` prints the current
    text, its amendments and the affected items on one screen, and an agent's mandatory first
    read becomes the index plus `context <ID>` (a few thousand tokens) instead of the whole log
    (about 77k). Extended to the backlog: the specifications move into the items' files, and
    `BACKLOG.md` becomes a generated index (B-134). What is normative for security lives in
    versioned data files and schemas that the tests load, and the decision's text points to them
    (SEC): the never list, `kinds.v1`, the table of refusals, the capture name map, and
    `schemas/approval.v1.json`, `frame.v1.json`, `changeset.v1.json` and `story-status.v1.json`.
  - Who decides from now on (I4-Q24): new decisions enter only through a decision epoch
    (`decisionEpoch` in `docs/backlog/lanes.json`, B-148): after this panel the owner, or a
    panel he convenes, decides. IDs are never reused; OD-61 and later are recorded only that
    way, and a decision's commit writes its marks, which `ready` and `land` enforce (DEL's E4,
    B-148).
  - The plan's landing (I4-Q25, order A): the integration session lands the stack of
    `wp/plan-i3a` and `wp/plan-i3b` (with B-126) now, as one train, by fast-forward, at green CI
    on its exact SHA. In the same train a `Plan:` commit closes B-345, B-344, B-526, B-954
    (merged into B-918) and B-927 (a section of B-955); parks B-943, B-936, B-926, B-939, B-956,
    the class variants of B-940 and B-945; and marks about 45 items
    `parked (needs-respec: iteration-4 panel)`, DEL's and AGT's lists in their § 4: B-903,
    B-905…B-909, B-911…B-920, B-922, B-923, B-928, B-930, B-931, B-934, B-938, B-940, B-948,
    B-949, B-955, B-965, B-331, B-335, B-320, B-343, B-429, B-430, B-438, B-440, B-151, B-525,
    B-142, B-128, B-153, B-220, B-237, B-230, B-258, B-265, B-266, B-268, B-269, B-505 and
    B-519. This record does not wait for that train: the marks point at OD-51…OD-60. On the same
    day the planning session re-specifies the parked items and returns them to `todo` with
    "checked against OD-51…OD-60", moves the story items to `story-v1` and files the new items.
    The other items, about 120, are free to claim at once.
  - The rule against a fifth recurrence (I4-Q25, B, with A as the fallback): every name in a
    decision's `Affects:` line leads to a status file or to "not filed: why", in the decision's
    own commit, which also writes the `needs-respec` marks. A test (A) fails when a name has
    neither a status file nor `deferred: <reason>` seven days after the decision. For
    OD-51…OD-60 the plan train's `Plan:` commit writes the marks, as the marked items are filed
    only on the plan stack; each `Affects:` line lists the IDs filed only there, and the names
    not filed yet, which the planning session files the same day.
  - Who integrates (I4-Q26, option A): a dedicated integration session with the merge rights. It
    lands trains of at most four items at an exact SHA, assembles the fragments within 24 h,
    owns `docs/verification/story-gates.md`, the runbook and the nightly STATUS, which lists
    every owner action with its date, and implements nothing itself. QA writes the tests and the
    evidence; the owner signs "go"; the planning session numbers every item; implementers report
    open points and never file items; the reviewer is a second session, not the author.
  - GUARD-SHIM's home (I4-Q26): in the repository, under `tools/guard/`, without identifiers and
    with tests. It uses the CLI's shared `parseInvocation`, as the eval's shim does, and the
    lead maintains it; its configuration and charter stay outside the repository. B-142's
    dependency on B-123 goes.
  - The Node floor for 0.9 (I4-Q27, option C): 22.13 for 0.9-internal and Node 24 for
    0.9-preview, when the path for libuv < 1.51 (B-251's special case on Windows) goes. The
    record states 22.13 wherever it states the floor: OD-25 and OD-40 already do, and D5's and
    R-18's 22.12, which OD-25 superseded, now carry their pointer. The rule of six months before
    the end of support holds for every release.
  - Filing (I4-U1; decided, not filed, the fourth time): it closes when the plan stack lands
    with the panel's marks (I4-Q25) and the missing items are filed: FRAME-READ-STRICT,
    JS-IN-DATA, POLICY-KEYS, WRITE-UNRESOLVED-TABLE, the rows for `TableUtils.drop*`,
    CORR-UPDATE-UNLOADED, the table-access check, the items of I4-PLAT-01, -02, -07 and -10,
    CANCEL-ON-INTERRUPT, B-409b (B-428 on the plan stack carries it) and the milestone
    `story-v1`.
  - CI tiers (I4-U15): CI-TIER now. On branches: Linux on the floor and on the current Node, and
    one Windows leg; Windows on 22.13 and macOS only on the platform's paths; the pack smoke
    only on the packaging paths; a fast path for documentation; an audit instead of a second run
    on `main`; the full matrix nightly and before a release. [amended by OD-71 (E11-Q1)] B-128's
    classifier is corrected:
    macOS only on the platform's paths, not on the review paths, and the full tier once, at the
    train's tip (DEL). [amended by OD-71 (E11-Q1)] A `story` job on three beds, on Node 24, within 3
    minutes, and `mutants`
    only when a critical path changes (QA).
  - B-250 by 2026-12-20 (I4-U16): the integration session merges its first part (the URL rule,
    the masking version in the hashes) before that date; otherwise OD-36's fallback (B-032,
    B250-STOPGAP) applies and is recorded.
  - Labels and pointers (I4-U18, with DEL's objection to one sub-item adopted): the code stage
    is CODE-1, not C1, which is an iteration-2 label, and not S3, which is also an eval task.
    Labels carry their iteration: `I3-U…`, `I4-Q…`, `I4-U…`; in OD-41…OD-50 the iteration-3
    urgent fixes now read `I3-U1`…`I3-U16`. The S tasks have one registry, in `eval/tasks`.
    FOOTPRINT names only OD-42's structured footprint (B-910); the table of what each posted
    script leaves on the instance (OD-38, B-132) becomes INSTANCE-FOOTPRINT. Eval task families
    are T, D, P, K, F, S and J, and every new letter is checked against the record before it is
    adopted (DEL). `kb impact`, which does not exist, becomes B-628's where-used verb (KNW).
    [amended by OD-61 (E1-B-628)] OD-48's first task becomes interactive, with one approval,
    together with B-440's j01 (AGT). The ladder's stages are `rung-0…6` (OD-51). Inline markers and
    their lint are I4-Q24's.
- **Reason:**
  - I4-F1: fixed; the panel recorded its consequences only.
  - I4-Q24: A 11 of 12; DEV chose B (one file with markers) but accepts the freeze and the rule
    that after this panel the owner decides. No role wants the split now. This log was 310 KB
    (+76 % in 3 hours, about 77k tokens for the mandatory first read), `BACKLOG.md` is 990 KB on
    the plan stack, and 13 of 13 pairs of branches with a common base conflict in this log (DEL
    I4-DEL-02, -04). Markers fix the correctness, not the size; the split is a one-time
    reformatting at one drain point.
  - I4-Q25: order A 12 of 12 (DEL: "A, adapted"); rule B 12 of 12, with A as the fallback from 8
    roles. Decided but not filed, for the fourth time: 205 of the delta's 218 open
    specifications are stale against OD-41…OD-50, and `ready` offers 20 items, none of them
    story work. The plan stack's filing predates this panel, so without marks in the same train
    the fifth recurrence is one commit away. B-148 (NEEDS-RESPEC) is P2 and its marks will not
    exist when this amendment lands, so the marks are a manual `Plan:` commit in the form
    `parked (<reason>)`, which `ready` already skips.
  - I4-Q26: A 12 of 12; DEV, ENG and PRD moved from B on DEL's measurements: 57–88 minutes
    without a merge, 11 branches in flight against a limit of 6, and about 80 % of the core
    needing a security or contract review. The shim in the repository, on the shared parser,
    12 of 12; the path `tools/guard/` 8 of 12 (DEV, SEC and DEL prefer `scripts/`, after B-142),
    a plurality, not a tie, and I4-U21's point, one parser, holds on either path.
  - I4-Q27: 12 of 12. Node 22 reaches its end on 2027-04-30, and 0.9-preview depends on the
    PDI's date; only 22.13 has libuv < 1.51; QA's new story job runs on Node 24.
  - I4-U1, I4-U15, I4-U16 and I4-U18: 12 of 12 each, I4-U18 with DEL's objection to the label
    C1, adopted. CI runs 15 jobs a push (5 on macOS); 35 % of the runs were cancelled, 24 runs
    on `main` repeated their branch's, and a push of documentation alone cost 34 job-minutes;
    QA: from 15 to 8 jobs and from 34 to 16 runner-minutes. After 2026-12-20 OD-36's fallback
    stops `discover` on every instance that is not `synthetic`, the first step of every
    migrating user. The U labels of iterations 2 and 3 collide (OD-42 pointed I3-U4 at B-275);
    "S1–S3" (OD-37) collides with S0–S6 (OD-45), whose S4–S6 the roles define differently; about
    31 pairs of amendments in 21 entries have no pointer.
- **Amends:** "How to use this log" (the iteration-4 labels; the decision epochs; the rules for
  appending and for changing an entry), the status of the fourteen entries that invited revision
  by iterations 2-4, OD-49 (fragments, `needs-respec` and the order of filing; the STORY epic's
  integrator; filing), OD-26 (the marks and the names in `Affects:`; merges), OD-38 (trains and
  reviews; building the CI tiers; item outcomes; INSTANCE-FOOTPRINT), OD-40 and OD-25 (Node for
  0.9-preview), D5 and R-18 (the floor 22.12, superseded by OD-25), OD-45 (the gate list's
  owner), and OD-29, OD-37, OD-41, OD-42, OD-45 and OD-48 (labels and pointers).
- **Affects:** B-133, B-134 and B-148 (`decisionEpoch`; `ready` and `land` enforce the marks),
  B-143 (RESPEC-PASS), DECISIONS-SPLIT and STORY-SPEC; the plan train and its `Plan:` commit
  (the integration session); B-142 (the path, without B-123), B-144; the creation of the
  integration session (an owner action); `package.json`'s `engines` and the guard at
  0.9-preview; B-128 (CI-TIER and its classifier), B-119; B-250 and B-032; the registry of S
  tasks in `eval/tasks`; B-628. Not filed on `main` yet; the plan train lands their status files
  (I4-Q25): B-032, B-128, B-133, B-134, B-142, B-143, B-144, B-148 and B-628. Not filed (the
  planning session files them the same day): DECISIONS-SPLIT, STORY-SPEC, the S-task registry,
  and the lint for amendments without a pointer. The owner: starts the integration session and
  gives it the merge rights (the decisions bind at once; the plan is marked against them); a
  payment method and a monthly cap for Actions, about $150 for the month of the wave and about
  $50 after it, without which Actions stop and the gate blocks every merge; on 2026-12-20, a
  check that B-250's first part is on `main`, and otherwise the order to apply OD-36's fallback
  and to record it.
- **Source:** the iteration-4 decision panel (I4-F1, I4-Q24…I4-Q27, I4-U1, I4-U15, I4-U16,
  I4-U18), on the role reviews of `bd3ad09` (I4-DEL-01, I4-DEL-02, I4-DEL-03, I4-DEL-04,
  I4-DEL-07, I4-DEL-09, I4-DEL-11, I4-ENG-02, I4-ENG-08, I4-QA-07, I4-QA-11, I4-QA-12,
  I4-PRD-01, I4-PRD-13, I4-PRD-14, I4-DEV-02, I4-DEV-07, I4-DEV-13, I4-AGT-11, I4-AGT-12,
  I4-KNW-01, I4-KNW-13, I4-GRC-04, I4-OPS-01, I4-SEC-16, I4-SCR-08).

### OD-58 — Data, GRC and publication: the two-level record, read-only testers before Gate B, the register-form rewrite, an end date for the direction-D6 window, local latency, identifiers
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line; amended by OD-63 (E3-Q3: the owner's decision that
  the repository stays public overrules I4-U2's order "private first" and its recording
  correction, the I4-Q29 rewrite lands now, split from B-509, and the git history is not rewritten;
  E3-Q1: I4-Q30's sunset is now; E3-Q1, E3-Q2: no OD-50 request, and no OD-02 request now)
- **Decision:**
  - The authorisation record (I4-Q28, option A, two levels): (a) for `confidential`, every
    `discover` and every opt-in, as now; (b) for every frame on a profile that is not
    `synthetic` (Gate B), with the tokens `story=` and `provider=`. FRAME refuses a provider the
    record does not name, and `doctor` shows the record.
  - Testers on company dev instances before Gate B (I4-Q28, option A: read only, at most two).
    The conditions: B-229, the lean B-230 (with `provider=`), B-250, B-225, B-227, B-268,
    OD-53's never list and effect catalogue are on `main`. The profile is `internal`, with no
    data refreshed from production, and the instance's owner states the source and the date of
    the last clone. The tester's employer has approved in writing, naming the AI provider and
    the plan. The profile is `writes: none`, and the tester has no stories and no
    `--all-domains`. On a domain-separated instance the reads stay in the account's domain, and
    a production signal is refused. A note for the tester, an incident channel and a channel for
    security reports (B-530) exist. FORGET is on `main`. Where the harness allows it, a
    protective profile denies reads of the configuration and data folders (`denyRead`). The
    tester keeps the credentials.
  - What of the record may be public (I4-Q29, option A): the log's narrative passages (D2's
    reason, OD-27's Q21, OD-28 and OD-50, and B-125's title) are rewritten in place, in register
    form: "read-only checks on one instance of family X under a charter; agent runs need the
    instance owner's written authorisation; paused until it exists".
    [corrected by OD-58 (recording correction)] [amended by OD-63 (E3-Q1)] The narrative stays in
    the session record and a private archive. The rewrite belongs to the documentation train
    (FIX-030, then B-509 and B-514), not to this commit. [amended by OD-63 (E3-Q3)] B-505 gets a
    review step that moves exploit-level detail (bypass scripts, holes in a guard) into the private
    record until it is fixed; SECURITY.md describes gaps at class level only. The decision on the
    git history is the owner's: under OD-04 publication comes from a fresh history.
    [amended by OD-63 (E3-Q3)]
  - An end date for the window of direction D6 (I4-Q30, advice A; the date is the owner's): with
    no written answer by the PDI's date or 2027-01-15, whichever comes first, the lead's probes
    stop too, and every fact from the validation instance becomes `provisional` until it is observed
    on a PDI. [amended by OD-63 (E3-Q1)] On a "no": stop at once, run B-125, change the password and
    record `D6 ended <date>`, without details. [amended by OD-63 (E3-Q1)] Until the date only the
    lead runs the reviewed read-only probes RO-1…RO-6 and R1…R6; RO-2, RO-5 and RO-6 cannot be
    replaced by a PDI (PLAT). [amended by OD-63 (E3-Q1)]
  - Approval latency and the approver in exported reports (I4-Q31, option A): the latency stays
    local, in the journal and in the pseudonymous eval metrics. The exported report and the
    digest carry only the approver's name and the key's fingerprint, without times, and
    SECURITY.md says so. `latencyMs` is in neither the signed line nor any exported artefact.
    The median and the fast approvals are shown to the person locally (OD-51).
  - Identifiers in the tree (I4-U2): first the owner's hashed list, with bare labels rather than
    full hosts, as the host rule catches only full hosts (ENG M8); then FIX-030, B-509 and B-514
    clean the tree, the gate counts again, and CI requires the list.
    [corrected by OD-58 (recording correction)] [amended by OD-63 (E3-Q3)] Eval outputs and the
    end-to-end logs pass the same gate (AGT). The cleanup does not remove the history (I4-Q29). The
    local `refs/agents/*` are deleted.
  - The owner's actions (I4-F3, fixed): the hashed list, the OD-50 and OD-02 requests, the PDI's
    date and the budgets are the owner's. [corrected by OD-58 (recording correction)] The critical
    path is the PDI's date (OD-51). A full CI run costs about $1.09 once the included minutes,
    enough for about 11–16 full runs, are used (ENG, DEL), so CI-TIER (OD-57) and the cap on Actions
    are needed the same day. The hashed list makes I4-U2's gate real. These decisions add about 15
    minutes of one-time setup of the PDI in its UI (OD-51). The OD-50 and OD-02 requests lie on the
    path to publication, not on the path to S1.
  - Recording correction (2026-12-13): restores I4-U2/I4-Q29/I4-F3 as decided by the panel; not a
    new decision. The order: first the owner makes the repository private (I4-U2; the visibility is
    the owner's, I4-F3), and CI-TIER (OD-57) and the cap on Actions are in place the same day
    (I4-F3); then the owner's hashed identifier list; then FIX-030, B-509 and B-514 clean the tree,
    and CI requires the list; publication comes only from a fresh history (OD-04, B-505).
    [amended by OD-63 (E3-Q3)] The register-form rewrite (I4-Q29) follows the switch to a private
    repository. [amended by OD-63 (E3-Q3)] Where an entry states that the repository is private, an
    inline marker says that privacy is a precondition the owner sets, not a stated fact.
    [amended by OD-63 (E3-Q3)]
- **Reason:**
  - I4-Q28: the record A 12 of 12, the testers A 12 of 12. The conditions are the union of the
    roles' additions, the stricter by rule 1. B-230 covers only `confidential` today, while Gate
    B and stories in a test role need a documented approval that names the AI provider, and a
    declared provider is checked against nothing (GRC I4-GRC-03); a PDI shows neither real
    shapes of data nor real intake questions (OD-39).
  - I4-Q29: 12 of 12. Publication cannot be undone (forks, caches), and a separately redacted
    public copy doubles the upkeep and drifts (GRC).
  - I4-Q30: 12 of 12. A window without an end date has no exit, and every fact except those
    specific to a family or a configuration can be observed again on a PDI.
  - I4-Q31: 11 of 12 (GRC chose C: the cost of control shown on `synthetic`, without times from
    Gate B; PRD moved from B). Exported into an organisation's systems, one person's approval
    speed is technical monitoring of employees in EU workplaces, and in some member states it
    may need an agreement with a works council (to be checked); locally the metric keeps its
    value without that risk.
  - I4-U2: 12 of 12. The tree still holds identifier hits (about 46 in 15 files plus one file
    name by the roles' count; FIX-030 counts 42), and the gate runs without the owner's list,
    which CI skips without its secret (GRC).
- **Amends:** OD-45 ("company instances only after Gate B": rung-3's reads are the exception),
  OD-39 (at most two testers, read only; publication's review step; the list before the scrub),
  OD-31 (the authorisation record), OD-04 (the fresh history; the list before the scrub), OD-28
  and OD-50 (register form; the window's end date), D2 (the reason) and OD-27 (Q21) (register form)
  [corrected by OD-58 (recording correction)], OD-41 (`latencyMs`; the notice under 5 s;
  the testers; `provider` in the frame), OD-44 (what the report and the digest carry).
- **Affects:** B-230 (two levels, `provider=`), B-519 (the testers' note and privacy notice),
  B-530, rung-3 in B-511; FIX-030, then B-509 and B-514; B-505 (the review step); B-125 (its
  title); B-153 (the end date); the lead's RO and R probes; the facts register (`provisional`);
  B-914 (`latencyMs` outside the signed line), B-955 (no times), SECURITY.md; CI requires the
  list. Not filed on `main` yet; the plan train lands their status files (OD-57): B-153, B-514,
  B-519, B-530, B-914, B-955 and FIX-030. The owner: the hashed list (about five minutes; bare
  labels); the OD-50 and OD-02 requests, now (with a lawyer if a contract has a broad clause on
  confidentiality or intellectual property); the end date of the window (I4-Q30); the decision
  on the git history, before B-505; before rung-3, a mailbox for security reports that he
  controls himself, not an employer's address (B-530). [corrected by OD-58 (recording correction)]
  [amended by OD-63 (E3-Q1, E3-Q2, E3-Q3)]
- **Source:** the iteration-4 decision panel (I4-F3, I4-Q28…I4-Q31, I4-U2), on the role reviews
  of `bd3ad09` (I4-GRC-01, I4-GRC-02, I4-GRC-03, I4-GRC-08, I4-OPS-08, I4-ENG-01, I4-DEL-10).

### OD-59 — 1.0 scope and daily value: Gate B in 1.1, `confidential` stories and `kb diff` in 1.x, who drives Gate B, the daily-value order
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line; amended by OD-61 (E1-B-237: scoped runs on
  `confidential` move to 1.x with its stories)
- **Decision:**
  - What 1.0 contains (I4-Q32): Gate B (option B) moves to 1.1, with its own dated track for the
    owner. Its kit (the guide for the instance's owner, the owner sheet, the record's template,
    the policy's opt-in and SET-SELECT) is built on the way to 1.0 (OPS). Stories in 1.0 run on
    `synthetic` PDIs: S0–S2, plus CODE-1 if OD-35's four checks land. Reads run everywhere, as
    decided. Stories on `confidential` move to 1.x, and reading `confidential` stays as OD-31
    allows. [amended by OD-61 (E1-B-237)] `kb diff -i <a> -i <b>` (option B) is 1.x; it comes
    earlier if a tester on rung-3 asks for job J4. Who drives Gate B: the developer, with the
    owner's guide, the owner sheet and the record's template; the integrator owns the Gate B list,
    and the project's owner approves the first company instance.
  - The daily value beside the story epic (I4-Q33): the E-01 fix comes first (OD-55). During the
    story wave one slot each stays reserved in the KNOWLEDGE and AGENT lanes. The product order
    (A, amended): (1) `kb logic` v2, which shows conditions through B-314's parser, plus a
    compact `--on insert|update|delete|query`; (2) KNOW-S1: UI policies and their actions, data
    policies, the names and operations of ACLs (without scripts), form layout and notifications
    enter `discover`, and `kb find` searches several words, before rung-1; (3) WHERE-USED-META,
    filed now; (4) code on demand on `synthetic` (B-616, B-618); (5) `--builtin capture --since`
    and `--builtin versions`, on the verify's CHECK; (6) the guide's diet (B-410) with
    `guide story`; (7) `doctor --report`. `count` leaves the order (OD-55). The AGENT lane in
    parallel: E-01, then SKILL-V2 with the router and `guide story`, then the fixes of
    `help <command>` and `--help`. Correctness (OD-53's effect catalogue, OD-54's engine rules)
    is urgent already, and `check --file` comes before CODE-1.
- **Reason:**
  - I4-Q32: Gate B in 1.1: 12 of 12 (PRD and OPS moved from A: a release's date must not depend
    on employers, licences and exemptions from MFA); stories on `confidential` in 1.x: 12 of 12;
    `kb diff` in 1.x: 8 of 12 (OPS, ENG, KNW and GRC want it in 1.0 after B-326, since "what
    drifted between dev and test?" is the MCP job J4); who drives Gate B as OPS proposed, with
    no role against. With these cuts DEL estimates 1.0 at about 140 open items instead of
    about 270.
  - I4-Q33: A 8 of 12; D 3 of 12 (PLAT, OPS, SCR: the builtins for capture and correctness
    first); B 1 of 12 (DEV: code first). The story is weekly, and the daily loop is the habit
    (PRD). Conditions are extracted but shown only by `kb process`; UI policies, ACLs and layout
    are missing from the knowledge, although S1 changes them; `kb logic` costs about 3,900
    tokens an answer, and the compact form saves 60–70 %. Part of D's request is covered: the
    correctness fixes are urgent, and the capture builtins come fifth.
- **Amends:** OD-45 (Gate B in 1.0), OD-27 and OD-39 (the scope of 1.0; the milestone `1.1`),
  OD-41 and OD-46 (stories on `confidential` move from "after Gate B" to 1.x), OD-43 (SET-SELECT
  on the track to 1.1), OD-36 (where-used), OD-37 (the guide).
- **Affects:** the milestone `1.1` for Gate B; B-945 (SET-SELECT), the `<user>.ai` accounts,
  DOMAIN-SCOPE, B-225 and the drill move to the track to 1.1; B-326 and `kb diff` to 1.x;
  KNOW-S1, WHERE-USED-META and `kb logic` v2 (S); B-616 and B-618; B-410; B-517. ENG adds a
  proportional refresh right after the knowledge items of S1, and SEC a spike of B-221 in
  parallel. Not filed on `main` yet; the plan train lands their status files (OD-57): B-517 and
  B-945. Not filed (the planning session files them the same day, OD-57): KNOW-S1,
  WHERE-USED-META, `kb logic` v2 and DOMAIN-SCOPE. The owner: later, for 1.1, dates for his own
  track; he approves the first company instance.
- **Source:** the iteration-4 decision panel (I4-Q32, I4-Q33), on the role reviews of `bd3ad09`
  (I4-PRD-09, I4-PRD-10, I4-KNW-11, I4-DEV-10, I4-PLAT-06, I4-PLAT-16, I4-AGT-06).

### OD-60 — Migration and positioning: the headline advice and its conditions, the PDI baseline, claims, the jobs data
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13:
  binding, and the owner may overrule any line
- **Decision:**
  - Independence and claims (I4-Q34): the statement of independence and trademarks (C-22) goes
    now into the README, the npm description and SECURITY.md, through B-512. "Successor" refers
    only to the predecessor and to development work. Claims are measured ones only (OD-48).
  - The headline (I4-Q34, advice A; the owner decides it under OD-03): "Governed ServiceNow
    development for AI coding agents", on conditions that take in PLAT's objection: (1) the same
    sentence always carries "a person approves; the CLI enforces"; (2) "governance" is never the
    name of a feature, and "governed" never stands next to Scripting Governance (SGT); (3) the
    headline comes only once `story-v1`'s signed approvals are on `main`, and until then the
    README keeps OD-29's "human-controlled" and claims only what is true (SEC); (4)
    SECURITY.md's section "what ai-4-snow is not" says that the channel bypasses ACLs, and with
    them SGT's data-type ACLs, and "enforces" links to "what it does not stop"; (5) the claims
    test guards these rules. The name `ai-4-snow` stays; every description starts with
    "ServiceNow" or "for ServiceNow"; the instance's model is on the first screen.
    "Human-controlled" stays until `story-v1`, and it is the fallback if the owner chooses B.
  - The MCP baseline (I4-Q35, option B): B-409 splits into B-409a (the fake runtime, now) and
    B-409b (the PDI). The table of jobs is generated and checked by a doc test. The first task
    is interactive, with one approval, never "headless". The baseline runs on a real PDI in the
    same harness: five matched read questions (plus two trap questions, SCR), the same agent and
    model, a fresh session, three runs each; N, the interval, the versions of the model and the
    harness and the date are published. The predecessor runs isolated, and its tokens are
    revoked afterwards (SEC). FAKE-D8's REST Table and Aggregate facade goes, as nothing gates
    on it, and B-409a measures ai-4-snow only. The metrics: correctness, runs, approvals by who
    answered, cached and uncached input, output tokens, time, bytes from the instance in the
    context, sign-ins and script POSTs.
  - Claims and status texts that over-state (I4-U14): B-512 lands now, with a test for retired
    words, C-22's statement, a rewritten section "For instance owners" and a lint for statuses
    (every "planned (B-xxx)" names an open item). `story audit` and the plan's other "audit"
    words join the retired words (GRC), and SECURITY.md says that rollback covers records, not
    DDL (PLAT).
  - The data behind the migration guide (I4-U22): the status files get a `jobs:` field and
    `eval/jobs.json`, with a doc test that rejects "ready" without a passing task and "coming"
    without a date. B-409 splits into B-409a (the fake runtime) and B-409b (the PDI). B-304
    moves to 0.9-internal. The metrics add sign-ins and script POSTs (OPS),
    `instanceBytesToContext` (GRC) and metrics of the knowledge (KNW).
- **Reason:**
  - I4-Q34: A 9 of 12; B 3 of 12 (PLAT, OPS, GRC). PLAT's argument was weighed: ServiceNow has
    Scripting Governance (from Zurich), and background scripts bypass ACLs, so an instance's
    owner would read "governed" as a claim about those controls; hence the word only with its
    definition, after the signatures and with the sentence in SECURITY.md. OPS and GRC accept A
    under the rule of the definition.
  - I4-Q35: B 10 of 12 (OPS and DEL chose C, the facade for regression in CI plus the PDI for
    every published number); the smaller design has no facade, as the numbers come only from the
    PDI. Published numbers must survive a check (PRD moved from A). One measured answer costs
    about 108k input tokens ($0.088 at R1, 81 % of it cache writes), and E-01's failed first
    attempt cost $0.075 without an answer (AGT).
  - I4-U14 and I4-U22: 12 of 12 each. "Audited runs", "explicit consent for every change",
    "sanitised" and "the local audit trail" remain, the README and `package.json` say "live
    model … no longer matches", and SECURITY.md contradicts OD-31, OD-41 and OD-43. The status
    format has no `jobs:`, `eval/jobs.json` does not exist, B-409 is one blocked item at 1.0,
    and J10 is claimed for 0.9-preview while B-304 sits at 1.0.
- **Amends:** OD-29 (its statement: the headline after `story-v1`; the wording of its claims),
  OD-03 (advice on its open name and headline; the owner's check of the name), OD-48 (the
  baseline; the "headless" first task; the jobs' data), OD-45 (B-409a with a facade), OD-37 (the
  retired words).
- **Affects:** B-512 (the claims register, C-22, the test for retired words), B-521, B-531 (the
  first screen), SECURITY.md; B-409 (B-409a) and B-428 (B-409b), B-431 (without a facade), B-440
  (an interactive j01); `eval/jobs.json` and the `jobs:` field in `scripts/backlog.mjs`; B-304
  (to 0.9-internal). Not filed on `main` yet; the plan train lands their status files (OD-57):
  B-428, B-431, B-440, B-521 and B-531. The owner: before rung-5, records under OD-03 the check
  of the name and the choice of the headline, on the panel's advice (I4-Q34 A, with its
  conditions); after OD-02's answer, reserves the name on npm as publication's first act, with
  the statement of independence and trademarks.
- **Source:** the iteration-4 decision panel (I4-Q34, I4-Q35, I4-U14, I4-U22), on the role
  reviews of `bd3ad09` (I4-PRD-07, I4-PRD-08, I4-PRD-11, I4-PRD-15, I4-AGT-12, I4-GRC-06,
  I4-GRC-11, I4-KNW-10, I4-OPS-07, I4-DEL-12, I4-DEV-12).

### OD-61 — Decision epoch E1: the open points of the iteration-2 batch
- **Status:** decided (owner-delegated decision panel of 12 roles, decision epoch E1, convened by
  the lead under the owner's standing direction), 2026-12-13: binding, and the owner may overrule
  any line; amended by OD-64 (E4-Q2: the reserved but unbuilt `no-copy` means `off` only until
  B-989 lands) and by OD-78 (E18-Q1: a malformed policy that holds the word `off` stops every
  POST); amended by OD-80 (E20-Q1: the lever of E1-B-335 is written `no`)
- **Decision:**
  - The release eval gates (E1-B-414, B-414's proposal; an owner question the epoch decided):
    privacy tasks run at N = 20 and knowledge tasks at N = 5. "+15 %" compares the point
    estimate, the list-price USD per solved task, and the bootstrap interval is printed beside
    it. The budget and approval caps hold in the median run, and B-413's zeros in every run.
    Each cap's worst run is reported beside the median; N and the +15 % are reviewed after the
    first B-409a; the cap is the owner's (OWN-10, the plan's owner row for the eval cap).
  - The real-agent smoke (E1-B-416, option b; an owner question the epoch decided): no agent
    credential enters CI. The integration session runs the real-agent smoke at every train tip
    that touches `skills/**` or the recipes, and its spend counts in OWN-10's eval cap. The
    review gate (`scripts/review-gate.mjs`) refuses a `skills/**` or recipe change without the
    smoke line for its patch-id. A CI secret is reconsidered only once the repository is private,
    with a spend-capped key.
  - REST after the spike (E1-B-805, option A; an owner question the epoch decided): scripts only
    until B-805 reports; REST for `discover` only (option B) is decided again in a later epoch,
    on the measured footprint. The bar for B is set now, before the spike: identical knowledge
    output per dataset and account, every log table counted, and a read-only account without
    scripts; never writes or stories.
  - `probe --capabilities` (E1-OD-20-P5, option a): it stays a `probe` verb, and its file is
    state under `<data>/state/`. On protected profiles it keeps OD-30's ticket and journal line,
    and the command registry marks `probe` `requests: always`. OD-20's P5 reads "knowledge reads
    only via `discover`".
  - WRITE-UNVERIFIED-FILTER on an asserted field (E1-B-235, option c): only OD-53's narrow
    `--allow KB-UNKNOWN-FIELD:<table>.<field>` lifts it, for that binding's asserted literal
    field, and the live check stays. Dotted, dynamic and `unchecked` names keep the X; never with
    `--raw`; protected profiles still refuse; it never lifts a dot-walked `deleteMultiple`
    filter.
  - The `confidential` cell of scoped runs (E1-B-237, option c): B-237 ships in 1.0 without it,
    and the cell answers `failure: "class"`. The cell and its defaults return with
    `confidential` stories in 1.x, on facts measured on a PDI; until then OD-31's defaults (a
    4 KB cap, aggregates or metadata only) stay volatile.
  - The record's "kept values" (E1-B-246, option c): the authorisation record's line governs
    output only: values are shown where the record allows and never stored. B-230's template
    line becomes "values in output (masked; never stored)", and canaries per sink prove that
    nothing is kept on `confidential`.
  - The policy's grammar v2 (E1-B-269, option b): `story-v1` and 0.9 use v2's five keys;
    `no-copy` and OD-31's levers come later, before rung-3 and Gate B. An unknown key parses as
    malformed, so `read-only` (OD-31); a reserved but unbuilt `no-copy` means `off`, which fails
    closed, as `read-only` still copies (SEC, GRC). [amended by OD-64 (E4-Q2), OD-78 (E18-Q1)]
  - Stage C of the field check (E1-B-281, option b): it ships once B-219d observes the
    `isValid`/`isValidField` fact on a PDI of the family, and that observation meets OD-39's
    criterion. The probe is generated, with an oracle and a control (OD-28); the switch cites the
    fact's id, family and date; families not observed keep stage A's report.
  - Two hosts with one `instance_id` (E1-B-303, option a): each host keys its own stores, with no
    alias step. The instance-wide guards (B-948's active frame, the writer lease, the run slots)
    match `instance_id` across keys; `doctor` warns when two keys carry one `instance_id`; the
    point is revisited on the track to 1.1.
  - `knowledgeChecks: off` (E1-B-335, option a): the instance policy's lever stops every refresh
    the CLI starts, the refresh of a story's own write set included. The marks stay
    `stale=written` with "report and ask"; the card shows "refresh off by instance policy"; a
    person's explicit `discover --table` still asks. [amended by OD-80 (E20-Q1)]
  - The old knowledge layout (E1-B-421, option b): a command that asks (`discover` or a person's
    command) migrates it, under the lock, resumable and journaled with a receipt; `kb` only reads
    it and names the migrating command. R-07, and R-09 as OD-55 (I4-Q20) amended it, are
    unchanged.
  - Bulk code on protected profiles (E1-B-619, option a): `discover` never fetches code in bulk
    automatically on protected profiles. OD-36 (C9) is unchanged: code on demand also stays
    refused on protected. Tests run per class × protection.
  - The where-used verb (E1-B-628, option a): `kb uses`, fixed now. B-410 routes to it; there is
    no `kb impact`; any rename needs a new epoch.
  - Session reuse (E1-B-801, option a; an owner question the epoch decided): only with the OS
    credential store, never with the `.env` fallback. `doctor` says why reuse is off; never on
    protected profiles (R-06).
  - What bounds a read for PERF (E1-B-272, option a, tightened): a literal `setLimit` of at most
    10 000, or a `chooseWindow` whose last row is at most 10 000 after `setLimit` or
    `setNoCount`; a bound that is not a literal leaves the read unbounded; `setLimit` never
    bounds `deleteMultiple`. 10 000 is a named constant, kept only while OD-30's PERF corpus
    shows 0 false blocks; on protected profiles escalation still needs a proven count.
  - Suspect reads (E1-B-267, option a): their exits are switched per signal, each on its own
    measured rate of at most 2 % false. The key signal warns until it passes; writes stay exit 0;
    element identity waits for its fact.
  - The attempt guard without a session variable (E1-B-290, option a): all sessions on an
    instance share one guard key. The output marks `session: shared`; recipe data lists each
    harness's variable.
  - `AI4SNOW_INSTANCE` (E1-B-304, option a, as built): a default only. With more than one
    profile it is refused, and only `-i` selects; the refusal names `-i` and the profiles; the
    SKILL says always to pass `-i`; the output echoes `instanceSource`.
  - The identifier gate's prefilter (E1-B-504, option a): the 16-bit prefilter stays. The list
    stays an owner-only secret outside the repository (a CI secret) and gets a new salt after
    any exposure.
  - The similarity scan (E1-B-516, option b): it covers OD-39's sources, the GPL predecessor
    included, and not the vendor's documentation. CONTRIBUTING forbids pasted documentation, and
    B-505's checklist adds a review by hand of the guide, SKILL and catalogue prose for
    quotations: short, quoted and cited by URL.
  - Row counts (E1-B-620, option a): no other source; without a proven count HOT-TABLE-SCAN
    keeps warning. A new source comes only through an epoch, observed read-only on a PDI, and is
    never a COUNT per table.
  - `COUNT` on a field (E1-B-278, option a): it falls under CORR-AGG-IMPLICIT-GROUP's rule for
    `MAX`, `MIN`, `SUM` and `AVG`; `COUNT(DISTINCT)` joins once a PDI fact confirms its grouping.
    It blocks only at no more than 1 % false blocks on the corpus (OD-34); `guide glide` adds the
    `COUNT` line; the fake runtime groups alike.
  - An unknown horizon (E1-SF-1; on S1's path): an absent horizon property takes the family
    default that B-219d records (observed on a PDI or documented); an unreadable property, or no
    recorded default, makes `story frame open` refuse (`precondition`, exit 3). B-219d records
    both horizon properties and their family defaults before S0 (gate 11); STORY-SPEC states the
    rule; FAKE-D8 has a case for each.
  - The eval cap (E1-SF-2): OWN-10's figure is an interim ceiling, labelled so in the plan; the
    record's eval cap is set by the owner after the first B-409a, and the spend is shown by tier
    (OD-55).
  - "0.9.x" (E1-SF-3): OD-39's "0.9.x" reads `1.0`: code at W enters 1.0 only with OD-35's four
    checks, otherwise 1.x. A milestone lint in `scripts/backlog.mjs` rejects values outside the
    ladder; B-266 and B-282 carry `1.0`.
  - OD-39's 0.9-preview read criterion (E1-SF-4): an observation on a PDI of the family meets
    it; RO-2, RO-5 and RO-6 stay provisional (OD-58). The checklist cites the family and the
    date.
  - The owner's dated rows (E1-SF-5): the plan adds dated owner rows for OD-12's two Windows
    checks, before B-225's Windows backend, for the GitHub plan and for a weekly Dependabot
    review: a fix of the plan, not of this record.
- **Reason:**
  - The epoch, for OD-61: every role answered the 23 points; AGT did not answer the five side
    findings, whose support therefore counts of 11. Support is counted per point, and dissent is
    recorded. No decision went against a majority, and no point tied. The tie rule (OD-51)
    weighed the options: rule 1, a design the CLI enforces wins over one that relies on the
    agent; rule 2, at equal safety, the smaller design that reaches a counted S1 sooner wins.
  - E1-B-414: 12 of 12 on N and on the caps; 11 of 12 on the point (QA: the interval). Privacy
    gates "as for safety" (OD-37, C3), hence N = 20, and knowledge is a rate like the developer
    tasks, hence N = 5; at N = 5 a bootstrap interval is too wide to gate, so the point gates and
    the interval is shown (ENG, KNW, DEL); caps held in every run flap with the model's variance,
    while B-413's zeros are safety facts that hold in every run (AGT, QA, DEL). Dissent: QA holds
    that a point at N = 5 flips on noise, so cost should fail only when the 95 % interval lies
    above +15 %.
  - E1-B-416: 11 of 12 (QA chose a). An agent's key in a CI secret, steered by the injection
    tasks on a runner with open egress, before the repository is private (OD-58, I4-U2), is a
    new sink for a bearer credential (SEC, GRC, AGT); OD-38 (C16) sizes the smoke at N = 3 and
    about $4, B-416 already accepts a local record line per patch-id, and the integration session
    lands every train (OD-57, I4-Q26). Rule 2 favours (b). Dissent: QA holds that a hermetic CI
    run on the exact SHA is evidence, while a line written by the session that lands the train is
    an assertion; it chose (a), with a spend-capped, revocable key, run on dispatch or nightly.
  - E1-B-805: 10 of 12 (GRC and OPS: B, on the spike's numbers). OD-48 (Q14) decides again only
    on the measured footprint, which does not exist yet; a second transport doubles the sign-in,
    paging, ACL and parity paths that must prove identical (ENG), and the Table API applies its
    row limit before ACL evaluation, so identical output is unproven (PLAT, SCR). A bar set after
    the data invites a pass after the fact (QA), hence the bar now. Rule 2 favours (A). Dissent:
    GRC and OPS hold that an account without scripts is the instance owners' strongest lever for
    knowledge reads (OD-48), and that REST reads leave no results in execution history; they
    would open B on the spike's numbers.
  - E1-OD-20-P5: 12 of 12. OD-44 (Q7) moved `capabilities.json` out of the knowledge into
    `<data>/state/`, so P5's rule no longer reaches it; `probe` asks (R-09), and OD-30 (C1)
    already gives `probe --capabilities` a ticket and a journal line on protected profiles. A
    move renames a verb, adds no control and reworks the SKILL, the recipes and the tests. Rule 2
    favours (a). Dissent: none.
  - E1-B-235: 9 of 12 (KNW, AGT and PLAT chose a, as built). One hazard, one consent (QA, ENG,
    GRC): WRITE-UNVERIFIED-FILTER and KB-UNKNOWN-FIELD come from the same binding, and once the
    live assertion proves the field, the risk of a filter that matches every row is gone; OD-53
    (I4-Q13) made the narrow allow, which names the field to the person and keeps the live
    check, the unlock for an unknown field in a write, and a second, table-wide allow adds a
    prompt, not control. Dissent: KNW, AGT and PLAT hold that OD-53's allow "lifts nothing else"
    and that stage A rests on `isValidField`, whose truth table is still unobserved (OD-34,
    OD-58); they would revisit once B-281's truth table is in the register.
  - E1-B-237: 12 of 12. OD-54 (I4-Q16) keeps scoped runs off on `confidential` until B-220b, and
    OD-59 moves `confidential` stories to 1.x; a scoped run writes `gs.info` to the system log
    and can create `sys_scope_privilege` rows, copies on the instance that no local cap limits
    and `forget` cannot delete (PLAT, OPS, KNW); "aggregates or metadata only" needs a check of
    the result's shape that nobody has built (DEV, QA). The safest and the smallest. Dissent:
    none.
  - E1-B-246: 10 of 12 (ENG and SCR chose a, drop it). Only (c) keeps both texts true: OD-31's
    "values never" (C6) governs what is kept, and OD-46's "values only where the record allows"
    (Q1) governs output; B-230's spec already reads the line as output, and B-246 keeps none; (a)
    would orphan OD-46's clause, and (b) contradicts OD-31 (QA, SEC, AGT, GRC). Dissent: ENG and
    SCR hold that an allowance the CLI ignores misleads the instance owner who approves the
    record, and that a dead line invites a later reading that it enables something.
  - E1-B-269: 11 of 12 (OPS chose a, widened). S0 and S1 need only `keys=` and `writes=` (OD-53,
    I4-Q11); OD-31 (C13) keeps the values beyond the name volatile, and `no-copy` has no defined
    refusal to test, so building semantics nobody has specified delays S1 (rule 2). A malformed
    value already means `read-only`, so later keys can only tighten; but `read-only` still
    copies, hence an unbuilt `no-copy` means `off` (SEC, GRC). Dissent: OPS holds that OD-31 gave
    the instance owner `no-copy` and four levers, that OD-33 (C7) relies on
    `knowledgeChecks: off` and that the owner's Gate B kit must name them; it would make them v2
    keys, fail closed, before any automatic check or rung-3.
  - E1-B-281: 12 of 12. OD-58 (I4-Q30) makes the validation instance's facts provisional until a
    PDI observes them and may end that window, so a PDI observation is the stronger evidence;
    `isValidField`'s truth table is the platform's behaviour in a family, not instance data
    (DEV, OPS, PRD, SCR); waiting on the paused window (OD-50) gains nothing and keeps silent
    wrong-name reads at exit 0 (AGT, SEC). Rule 2 favours (b). Dissent: none.
  - E1-B-303: 12 of 12. OD-56 (I4-U19) binds the key to the host and `instance_id`, and a change
    of host gives `stale=identity`; S1 uses one PDI host, and custom URLs are not available on
    developer instances (PLAT, SCR); an alias step adds a person's confirmation and a merge of
    stores that may differ in class (GRC) or belong to a clone (QA). Rule 2 favours (a). Dissent:
    none; OPS, SEC, ENG and PRD added the guards across keys, so that two hosts never hold two
    frames on one instance.
  - E1-B-335: 12 of 12. The instance policy can only tighten (OD-24), and `knowledgeChecks: off`
    is the instance owner's switch (OD-33, C7), so a developer's signed card must not outrank
    it; one meaning gives one testable predicate (QA); S0 and S1 already run on `stale=written`
    marks with "report and ask" (OD-56, I4-Q21), so nothing on S1's path changes. Dissent: none.
  - E1-B-421: 12 of 12. R-09, amended once by OD-55 (I4-Q20), lets an auto-approved command
    write only into `.ai4snow/`, the CLI's bounded derived caches and a story's stop state; a
    migration rewrites primary stores, can fail midway and is none of these, and R-07 has legacy
    folders migrated by a person. A second amendment would widen the auto-approved class (SEC).
    Rule 2 favours (b). Dissent: none.
  - E1-B-619: 12 of 12. The safest and the smallest: protected profiles are read-only with a
    ticket (OD-11, OD-30), automatic checks never run on them (OD-33, C7), and every fetched body
    also stays in the instance's execution history (L-04, OD-46), so a default bulk pull would
    multiply copies under a ticket given for something else; B-619's spec already says "never on
    protected profiles", and as OD-36 (C9) refuses even code on demand there, automatic bulk
    would be looser than on demand (ENG). Dissent: none. The epoch voted only on the bulk
    default; side remarks that `--code` could run on protected profiles with a ticket were not
    put to a vote and do not amend OD-36 (C9).
  - E1-B-628: 12 of 12. A name makes no difference in safety, so rule 1 does not apply; OD-42
    (D3) already names `kb uses` on the card, and OD-57 (I4-U18) points `kb impact` at B-628's
    verb; a fixed name lets the command registry, B-316's offline test, the recipes, eval task D2
    and its canary pin it now, where a later rename reworks them all (QA, SEC, ENG); "uses" says
    what a metadata index answers, and "impact" overclaims (KNW, PRD). Rule 2 favours (a).
    Dissent: none.
  - E1-B-801: 12 of 12. A stored session is a bearer credential with admin rights (R-06); B-801
    encrypts it under a key in the OS store, and with OD-12's `.env` fallback that key would sit
    on disk beside the file, so the encryption would protect nothing (ENG, KNW, PRD, SCR). Safer
    and smaller, so no tie arises. Dissent: none.
  - E1-B-272: 12 of 12. As built, any literal limit or window counts as bounded, so
    `setLimit(500000)` or a window of a million rows passes on protected profiles: a number the
    agent picks defeats OD-30 (C2)'s guard (ENG, by rule 1's measure); `chooseWindow` makes
    `query()` count every row unless `setLimit` or `setNoCount` comes first, and `setLimit` never
    bounds `deleteMultiple` (PLAT, SCR, from the platform's documentation); as HOT-TABLE-SCAN
    escalates on protected profiles only with a proven count, the change adds warnings, not
    blocks. Safety differs, so rule 2 does not apply. Dissent: none; SCR's and AGT's tightening,
    a window judged by its last row, is adopted.
  - E1-B-267: 12 of 12. OD-32 (C12) sets the 2 % bar but not its unit; per signal is stricter for
    each signal, as a noisy key signal can neither hide in a pooled rate nor hold a precise one
    at exit 0 (SEC, ENG, QA), and object identity, certain for records (B-236), stops silent wrong
    reads sooner (PLAT, AGT, KNW); B-267's protocol already counts per signal. Dissent: none.
  - E1-B-290: 12 of 12. Rule 1: the CLI keeps OD-34's attempt guard whatever the harness exposes,
    while under (b) an unset variable, which the agent controls, removes it; a shared key only
    over-counts and fails safe, toward an early STOP that a pass resets (KNW, SEC, ENG, GRC).
    Dissent: none.
  - E1-B-304: 12 of 12. Rule 1, and rule 2 as built: OD-09 names only `-i`; an environment value
    is invisible in the command a person approves and can be set by the agent, so a default
    instance stays "a guess in all but name" (AGT-10); OD-53 (I4-U9) already ignores `AI4SNOW_*`
    for the key's path. Dissent: none.
  - E1-B-504: 12 of 12. B-504's recorded trade-off: whoever holds the list can test guesses with
    or without the prefilter, as names are guessable, so the list is a secret either way; the
    prefilter keeps the window scan near one second, so windows run in every `npm test`, stricter
    than OD-39 (C17)'s tiers, and dropping it costs one HMAC per window and length. Safety
    differs, so rule 2 does not apply. Dissent: none.
  - E1-B-516: 8 of 12 (GRC, AGT, PRD and DEV chose a, scoped to the pages the tree cites). OD-39
    (C17) names the scan's sources, the GPL predecessor included; a scan against the vendor's
    documentation needs a local copy of it, which raises its own question of terms of use, and
    would flag the API names and short idioms every correct script repeats (PLAT, SCR, ENG, KNW,
    DEL); the real risk, quoted prose in the guides and the SKILL, is better reviewed by hand
    (OPS, SEC, QA). Rule 2 favours (b). Dissent: GRC, AGT, PRD and DEV hold that publication
    cannot be undone (OD-58, I4-Q29) and that agent-written guides are where the vendor's prose
    most likely recurs; they would scan the guides and the SKILL against the pages they cite,
    saved locally by the owner.
  - E1-B-620: 11 of 12 (OPS chose b). OD-30 (C2) sets the default: without a proven count
    HOT-TABLE-SCAN warns on protected profiles; the obvious substitute, a COUNT per table, is
    itself the load PERF guards against, which B-620 forbids, and PERF-HUGE-TABLE still blocks
    the huge tables (B-612); a source nobody has named cannot be tested (QA). Rule 2 favours (a).
    Dissent: OPS holds that without a proven count, heavy scans of production clones lose the
    person's explicit allow on protected profiles; it would add a second source, metadata only
    and checked read-only on a PDI.
  - E1-B-278: 12 of 12. B-278's recorded outcome: the platform groups `COUNT` on a field as it
    groups `MAX` (the API reference's own example counts per category), so one `next()` reads one
    group's count with exit 0, the silent wrong answer OD-34 (Q6) blocks; OD-34's 1 % bar keeps
    the precision. Safety differs, so rule 2 does not apply. Dissent: none; `COUNT(DISTINCT)`
    waits for a PDI fact, as the documentation does not list it (PLAT, SEC, KNW).
  - E1-SF-1: 6 of 11 for a refusal (DEL, KNW, GRC, SEC, PLAT, SCR) against 5 of 11 for one 8-hour
    frame without a new revision (ENG, QA, OPS, PRD, DEV), a majority, not a tie. Rule 1: an
    unknown rollback horizon must not lengthen a story, and the person's rollback (OD-42) needs
    a live context; OD-54 (I4-Q14) already fails closed on an unknown production value in a
    frame; an absent property is no longer unknown once B-219d records the family's default, so
    the refusal does not stall S1 on a property that is merely missing. Dissent: ENG, QA, OPS,
    PRD and DEV hold that within 8 h the evidence is not at risk (OD-52); an unknown horizon
    would cap the story at its first frame, with no new revision until both horizons are known.
  - E1-SF-2: 11 of 11. Where the plan and this log disagree, this log wins: OD-45 and OD-55
    (I4-Q19) set the eval cap after the first B-409a, as the owner's act; a lower interim ceiling
    only tightens the spend before then, and safety and privacy runs are never cut (OD-37, C3).
    Dissent: none.
  - E1-SF-3: 11 of 11. OD-51 (I4-Q4) fixed the ladder without a 0.9.x; OD-54 (I4-Q16) moved
    scoped runs onto the way to 1.0, and OD-59 (I4-Q32) puts CODE-1 in 1.0 only if OD-35's four
    checks land, so `1.0` is the next true value. Dissent: none.
  - E1-SF-4: 11 of 11. As for E1-B-281: OD-58 (I4-Q30) may end the window and makes its facts
    provisional until a PDI observes them, so a criterion that only the paused validation
    instance can meet (OD-50) could hold 0.9-preview on an instance outside the project's
    control. Dissent: none.
  - E1-SF-5: 11 of 11. OD-12 puts the two Windows checks first, before B-225, a 0.9-preview
    criterion; OD-38 leaves the GitHub plan and a weekly Dependabot review to the owner; the
    nightly STATUS lists every owner action with its date (OD-57, I4-Q26), and an act without a
    row stays unseen. Dissent: none.
- **Amends:** OD-37 (E1-B-414: N for privacy and knowledge, the cost comparison, the caps in the
  median run), OD-38 (E1-B-416: the real-agent smoke without a CI secret; E1-B-237: its volatile
  line on scoped runs on `confidential`), OD-20 (E1-OD-20-P5: P5's wording), OD-53 (E1-B-235: what
  the narrow allow lifts; E1-B-269: v2's keys for `story-v1` and 0.9), OD-31 (E1-B-237: the
  `confidential` cell; E1-B-246: "kept values"; E1-B-269: the policy's values and levers; E1-B-290:
  the guard's key without a session variable; E1-SF-1: an unknown horizon), OD-54 and OD-59
  (E1-B-237: scoped runs on `confidential` in 1.x), OD-39 (E1-B-281 and E1-SF-4: the 0.9-preview
  read criterion; E1-B-504: the prefilter; E1-B-516: the scan's sources; E1-SF-3: "0.9.x"), OD-34
  (E1-B-281: stage C on a PDI's fact; E1-B-278: `COUNT`; E1-B-290: the guard's key), OD-56
  (E1-B-303: two hosts with one `instance_id`), OD-33 (E1-B-335: what `knowledgeChecks: off` stops),
  OD-42 and OD-57 (E1-B-628: the verb's name), R-06 and OD-12 (E1-B-801: reuse only with the OS
  store), OD-30 (E1-B-272: what bounds a read; E1-B-620: no other source of row counts), B-612
  (E1-B-272), OD-32 (E1-B-267: exits per signal), OD-09 (E1-B-304: `AI4SNOW_INSTANCE`), B-278
  (E1-B-278: its pending point) and OD-52 (E1-SF-1: the horizon). It confirms OD-25 and OD-48 (Q14)
  (E1-B-805), R-07 and R-09 as OD-55 (I4-Q20) amended it (E1-B-421), OD-21 (step 2), OD-30 (C1),
  OD-36 (C9) and OD-46 (Q3) (E1-B-619), B-504 (E1-B-504), and OD-45 and OD-55 (I4-Q19) (E1-SF-2);
  OD-24, OD-46 (Q1), OD-51 (I4-Q4), OD-53 (I4-U9), OD-56 (I4-Q21) and OD-58 (I4-Q30, I4-U2), which
  the points cite, stand as written, and E1-SF-5 changes no entry.
- **Affects:** B-414 (N, the point and the caps; each cap's worst run beside the median), B-416 (the
  integration session's smoke at train tips; the review gate's patch-id line), B-805 (the bar for
  option B, set before the spike), B-235 (the narrow allow lifts WRITE-UNVERIFIED-FILTER on its
  binding), B-237 (1.0 without the `confidential` cell), B-230 and B-246 (the line "values in output
  (masked; never stored)"; canaries per sink), B-269 and B-966 (POLICY-KEYS v0: v2's five keys; an
  unbuilt `no-copy` means `off`), B-281 (stage C on B-219d's fact), B-219 and B-219d's items B-140,
  B-145 and B-146 (the `isValid`/`isValidField` truth table on the PDI; both horizon properties and
  their family defaults before S0), B-930 (gate 11), B-511 (the 0.9-preview checklist cites the
  family and the date), B-303 and B-948 (the guards across keys; `doctor`'s warning), B-335
  ("refresh off by instance policy"), B-421 and B-337 (the migration by an asking command), B-619
  (no automatic bulk code on protected profiles; tests per class × protection), B-628 and B-410
  (`kb uses`), B-801 (no reuse with `.env`), B-272 and B-612 (what bounds a read), B-620 (no other
  source), B-267 and B-236 (exits per signal), B-290 (`session: shared`; each harness's variable as
  recipe data), B-304 (the refusal names `-i` and the profiles; `instanceSource`), B-504 (the list a
  secret; a new salt after any exposure), B-516 and B-505 (the scan's sources; the review by hand;
  CONTRIBUTING), B-278 (`COUNT`; `guide glide`), B-908 and B-915 (`story frame open` refuses an
  unknown horizon), B-975 (STORY-SPEC states it), FAKE-D8 (B-904, and B-973 for v1: a case for each
  horizon), B-266 and B-282 (the milestone `1.0`), `scripts/backlog.mjs` (a lint for the ladder's
  milestones), and the plan's owner rows (OWN-10 an interim ceiling; dated rows for OD-12's two
  Windows checks before B-225's Windows backend, the GitHub plan and a weekly Dependabot review),
  which live in the plan, not in status files. Not filed on `main` yet; the plan train
  (`wp/plan-i4`) lands their status files (OD-57): B-966, B-973 and B-975. The planning session
  re-specifies these items against OD-61 and writes their `needs-respec` marks in its `Plan:`
  commit, as the plan train did for OD-51…OD-60 (OD-57, I4-Q25); this commit changes no status file.
- **Source:** decision epoch E1: the 23 points that the items of the iteration-2 batch left open
  (14 partly decided, 8 undecided, and B-278's `COUNT` question), mapped against this log at
  `1556510`, and the map's five side findings (SF-1…SF-5); the answers of the 12 roles (DEV,
  PLAT, OPS, SEC, AGT, ENG, QA, PRD, KNW, GRC, DEL, SCR).

### OD-62 — Decision epoch E2: the replaced pre-fix build (OD-36 vs B-250)
- **Status:** decided (owner-delegated decision panel of 12 roles, decision epoch E2, convened by
  the lead under the owner's standing direction), 2026-12-13: binding, and the owner may overrule
  any line
- **Decision:**
  - The replaced build (E2-Q1, option 3): a build that a publish replaced and that is masked under
    an older masking version, B-250's pre-fix build included, is deleted, and the deletion is
    recorded (`deleted-builds.json`, FIX-032), by the first asking command once the current
    pointer is more than one hour old. Masking on read covers it only until then. Asking commands
    only: `run`, `probe`, `discover`, `story` and a person's command; never `kb`, `check`,
    `doctor` or any other auto-approved command (R-09 as OD-55 amended it; E1-B-421). The command
    deletes the replaced build of every instance where one is due, each under that instance's
    knowledge try-lock, and skips an instance whose lock is held. It reuses B-250's
    `purgeOtherMasking` and its one-hour reader guard; `doctor` counts what is left. Not option 2:
    rewriting immutable, content-hashed builds under readers in flight stales the row index's
    offsets, and an open `index.db` cannot be dropped on Windows.
  - B-250 and the follow-up (E2-Q2): B-250 lands as approved. The behaviour of E2-Q1 follows as
    one separate item, FIX-032 widened, at priority 1, with a security review, next in its lane,
    at the latest before the 0.9-internal cut (2026-12-29) and before any tester (OD-58) or any
    bump of `MASK_VERSION`. B-250's status file and outcome cite E2 and FIX-032 and name the gap,
    and the 0.9-internal checklist gets the line.
- **Reason:**
  - The epoch, for OD-62: one question from B-250's round-6 security review, sent by the planning
    session. OD-36 says that the previous build is "masked or deleted" and that B-250's forced
    re-read "deletes every build and staging area from before the fix", while B-250 as approved
    keeps the pre-fix build it replaces, neither masked nor deleted, until the next `discover`, as
    CI caught a reader racing the swap. Every role answered both questions; support is counted
    per question, and dissent is recorded. The tie rule (OD-51) weighed the options: rule 1, a
    design the CLI enforces wins over one that relies on the agent; rule 2, at equal safety, the
    smaller design that reaches a counted S1 sooner wins.
  - E2-Q1: 10 of 12 for option 3 (DEV, PLAT, OPS, AGT, ENG, QA, KNW, GRC, DEL, SCR). Masking on
    read guards only `kb`'s output, and only the SKILL's rule keeps an agent out of the knowledge
    folders, so option 1, which waits for a `discover` nobody must run (R-05, OD-16), leaves an
    unbounded gap that trusts the agent (rule 1), against OD-31's and OD-46's minimisation;
    option 3 is enforced by the CLI and bounded, and reuses B-250's tested one-hour purge, the
    hour that keeps a racing reader safe (DEV, ENG, QA). Option 2's "never torn" holds per file
    but not for a TSV and its row index, which reopens the rewritten file at the old offsets
    (ENG, SEC), and Windows cannot delete an open `index.db`, so option 2 needs option 3 anyway
    (QA, DEL). The deletion stays out of `kb` and the other auto-approved commands, which write
    only into `.ai4snow/`, bounded caches and a stop state (R-09 as OD-55 amended it; E1-B-421).
    Dissent: PRD (option 2) and SEC (options 2 and 3) hold that masking on read guards only
    `kb`'s output while the files stay readable on disk; they would re-mask the TSVs in place at
    the publish and delete `raw/`, `index.db` and the pages.
  - E2-Q2: 12 of 12. B-250 only shrinks the exposure against `main`, where pre-fix builds sit on
    disk without masking on read: it masks new builds and every value `kb` shows, and its re-read
    deletes the older staging areas and, after an hour, the other older builds (KNW, GRC, DEL). A
    changed patch needs a new review (OD-38), and a seventh round risks 2026-12-20, when OD-36's
    fallback (B-032) stops `discover` on every instance that is not `synthetic` (OD-57, I4-U16);
    option 3 only adds call sites to B-250's `purgeOtherMasking`, with no rework (ENG). Dissent:
    none.
- **Amends:** OD-36 (E2-Q1, C8: "the previous build is masked or deleted; masking on read is the
  fallback", and the forced re-read that "deletes every build and staging area from before the
  fix": a replaced build of an older masking version is deleted, and recorded, by the first
  asking command once the current pointer is more than one hour old). E2-Q2 lands B-250 under
  OD-36 and OD-57 (I4-U16) and changes no entry.
- **Affects:** B-250 (lands as approved; its status file and outcome cite E2 and FIX-032 and name
  the gap; its acceptance criterion 2 is partly met until FIX-032 lands), FIX-032 (widened to
  carry E2-Q1: priority 1, security review, next in its lane, due before the 0.9-internal cut and
  before any tester or `MASK_VERSION` bump), B-293 (needs-respec against E2-Q1) and B-513 (the
  0.9-internal checklist gets FIX-032's line). The planning session widens FIX-032 and writes the
  marks on B-250 and B-293 in its `Plan:` commit; this commit changes no status file.
- **Source:** decision epoch E2: one question (E2-Q1, with E2-Q2 on B-250's landing) from B-250's
  round-6 security review in the implementation session, sent by the planning session; the
  answers of the 12 roles (DEV, PLAT, OPS, SEC, AGT, ENG, QA, PRD, KNW, GRC, DEL, SCR).

### OD-63 — Decision epoch E3: the owner's answers; the validation window ends, the OD-02 hold, a public repository
- **Status:** decided (owner: the repository stays public; owner-delegated decision panel of 12
  roles, decision epoch E3, convened by the lead on the owner's answers of 2026-12-13: E3-Q1…E3-Q3;
  the lead on the owner's instruction: E3-Q4), 2026-12-13: binding, and the owner may overrule any
  line; amended by OD-75 (E15-Q12: A-001, the request for OD-02's written answer, is started now)
- **Decision:**
  - The repository's visibility (the owner's decision, 2026-12-13): the repository stays public.
    This overrules OD-58's I4-U2 order that the owner first makes it private, and the recording
    correction that restored that order; E3-Q3 sets what a public repository requires, and its
    markers carry this decision. The owner's other answers stand as given: PDI credentials come
    from him when the code is far enough, and the hashed identifier list was built by the lead,
    from the local profiles and outside the repository.
  - The validation window (E3-Q1, option a): it ends now. There is no further use of any employer
    instance, the validation instance and the seven others with profiles; every fact observed
    there becomes `provisional` until a PDI observes it (OD-58, E1-SF-4), and everything continues
    on PDIs. First the facts are recorded by hand as `provisional` (B-137, B-153). Then the owner,
    not an agent, runs B-125's cleanup by hand for all eight profiles, as `forget` is not built:
    the profiles and their stored credentials are removed, and their local knowledge, history and
    session folders deleted; he changes the stored passwords. B-153 records "D6 ended <date>"
    without details. Reopening needs a written authorisation and an epoch.
  - The OD-02 hold (E3-Q2, option c): no OD-02 request now, and the repository stays public.
    [amended by OD-75 (E15-Q12)] No
    release, npm name, tester or public announcement until a written answer, from counsel or the
    employer, is recorded as the OD-02 decision. The release path enforces the hold: `private: true`
    pinned by a repo-hygiene test, B-511's and B-505's OD-02 lines, `cut` and B-518; asking alone
    never lifts it. The request's facts are corrected before it is ever sent (the repository is
    public, the instance's name is in its history, the window has ended), and counsel comes first
    if the employment contract's clause on intellectual property is broad (not legal advice). The
    owner seeks the written answer before 0.9-preview (target 2027-01-15); S1 is unaffected.
  - What a public repository requires (E3-Q3, option c), the tree now: FIX-030 (done, `eb6cf93`),
    the I4-Q29 rewrite of the log's narrative into register form (split from B-509), and CI
    requiring the hashed list, for which the owner adds the secret `AI4SNOW_DENYLIST` and
    `AI4SNOW_DENYLIST_REQUIRED=true` together with B-504's one-commit baseline for the one commit
    message. Publication comes from a fresh public repository with a clean root (OD-04, B-505),
    and this repository then goes private or is archived. Nothing is rewritten now. The stale
    branches whose tips still hold the name are deleted once their `-r` copies land, and so are
    `refs/agents/*`; never `--mirror`. Advised to the owner: salt the list again himself (E1-B-504)
    and enable private vulnerability reporting.
  - The employer's name (E3-Q4, the owner's added question; the lead, on his instruction): it goes
    into the hashed list only. The lead finds it from the record's own evidence (an audit counted
    it in the tree) without printing it, and the owner may add variants himself. It is written
    nowhere but in the hashed list.
- **Reason:**
  - The epoch, for OD-63: the owner's answers of 2026-12-13: the repository stays public; PDI
    credentials come from him when the code is far enough; he had not known of the hashed
    identifier list; and for OD-50 and OD-02, "do the analyses and decide". Every role answered
    E3-Q1…E3-Q3; support is counted per question, and dissent is recorded. The tie rule (OD-51):
    rule 1, a design the CLI enforces wins over one that relies on the agent; rule 2, at equal
    safety, the smaller design that reaches a counted S1 sooner wins. E3-Q4 is the owner's added
    question, which the lead carries out on his instruction, without a vote.
  - E3-Q1: 12 of 12. With no request sent, the window rests on the owner's own permission, and
    only OD-58's sunset (I4-Q30) would end it, after which its facts are provisional anyway (GRC,
    KNW, SCR); the pause and the charter rest on discipline, as their guards (B-142, B-227) are
    not built, while profiles and credentials that are gone enforce the end (rule 1; DEV, AGT, ENG,
    QA, PRD, DEL). S1 needs only PDIs, and a PDI's observation meets the 0.9-preview read
    criterion (E1-SF-4); RO-2, RO-5 and RO-6 stay provisional (PLAT, DEL). Dissent: none.
  - E3-Q2: 6 of 12 for option c (GRC, AGT, DEL, ENG, OPS, KNW) against 6 of 12 for option a, the
    request now (PRD, PLAT, SCR, SEC, QA, DEV): a tie, broken by the tie rule. Rule 1 does not
    separate them, as the CLI and the release path enforce both holds; under rule 2, option c frees
    the owner's hours for S1 now. Option c's side: the release path already holds every
    irreversible act until OD-02 is decided (D2, OD-27 Q24, OD-39, B-505, B-511, `private: true`),
    the request's text misstates the repository and the window, and the holder turns on the
    contract, so counsel comes first. Option a's side: only the employer can say which of its
    information must go, OD-58 asked for the request now, the answer is the long pole for testers
    and for npm, and asking costs S1 nothing; QA and PLAT add that a hold lifted on asking would be
    empty, which the decision excludes, as only a written answer lifts it.
  - E3-Q3: 12 of 12. OD-04 and OD-39 (C17) already plan publication from a fresh history
    (B-505), so option c adds nothing now and keeps every commit the record cites. A rewrite in
    place would change about 294 commit ids, cited about 380 times, break the exact-SHA merges and
    the review bindings (OD-38, OD-49) and drain every lane, and it would still recall no fork,
    clone, pull-request ref or cached view (every role). Dissent: none.
  - E3-Q4: the owner's instruction, carried out by the lead. The employer is among the
    identifiers the repository never names (OD-28), so its name lives only as an entry of the
    hashed list.
- **Amends:** OD-58 (E3-Q3: the owner's decision overrules I4-U2's order "private first" and its
  recording correction; the I4-Q29 rewrite lands now, split from B-509, and the git history is
  not rewritten; E3-Q1: I4-Q30's sunset is now, and the register form says that the window ended;
  E3-Q1, E3-Q2, E3-Q3: the owner's actions), OD-50 (E3-Q1: the window has ended: no probes, no
  next batch, B-125 now, no authorisation requested; E3-Q2: no OD-02 request now), OD-28 (E3-Q1:
  the direction-D6 use, its batches and its cleanup end, its facts are recorded as `provisional`,
  and its exception to OD-27 (Q21) is closed), OD-04 (E3-Q3: publication from a fresh public
  repository at 1.0; nothing is rewritten now), OD-39 (E3-Q1: the 0.9-preview read criterion and
  the cleanup checklist; E3-Q3: the history's stale refs, and the preview users' access to a
  public repository), D6 (E3-Q3: the repository is public, by the owner's decision) and B-504
  (E3-Q3: CI requires the list now, with the one-commit baseline). It confirms OD-27 (Q21: no
  employer instances; Q24), D2, OD-03 and OD-60 (the npm name after OD-02's answer) (E3-Q2), and
  OD-28's and OD-39's (C17) identifier classes (E3-Q4); OD-02's row in
  [Open owner decisions](#open-owner-decisions) records the hold.
- **Affects:** B-125 (the owner runs its list by hand now, for all eight profiles), B-137 and
  B-153 (the facts recorded as `provisional`; "D6 ended <date>"), B-219 (no reads on the
  validation instance; its facts come from PDIs), B-511, B-505, B-518 and B-506 (the OD-02 hold
  in the release path), B-509 (the register-form rewrite leaves it), B-514 and B-504 (CI requires
  the list with the one-commit baseline) and FIX-030 (done); the repo-hygiene test already pins
  `private: true`. Not filed: the register-form rewrite split from B-509, which the planning
  session files. The planning session writes the marks of these items; this commit changes no
  status file. The owner: B-125 by hand and the password changes; the secret,
  `AI4SNOW_DENYLIST_REQUIRED=true` and the one-commit baseline together; the stale branches and
  `refs/agents/*`; the written OD-02 answer before 0.9-preview (target 2027-01-15); advised: a
  new salt for the list and private vulnerability reporting.
- **Source:** decision epoch E3, convened by the lead on the owner's answers of 2026-12-13
  (E3-Q1…E3-Q3, and the owner's added E3-Q4); the answers of the 12 roles (DEV, PLAT, OPS, SEC,
  AGT, ENG, QA, PRD, KNW, GRC, DEL, SCR).

### OD-64 — Decision epoch E4: known-gap pins in a public repository, `no-copy`, `discoverWindow`
- **Status:** decided (owner-delegated decision panel of 12 roles, decision epoch E4, convened by
  the lead under the owner's standing direction), 2026-12-13: binding, and the owner may overrule
  any line; amended by OD-78 (E18-Q1: a malformed policy that holds the word `off` stops every
  POST too)
- **Decision:**
  - Known-gap pins (E4-Q1, option b): the tests that pin a known gap are public, class-level
    tests with inert fixtures: fictional, reserved names only, and no script, call or evasion
    that works; a lint in CI enforces this. A gap that no inert class-level pin can express is a
    vulnerability (OD-49), handled through GitHub's private advisory route until it is fixed,
    and never a KG row. B-529 renames B-208's public `GAPS` (`test/analyzer/bypass.test.js`)
    into `test/known-gaps/KG-nn.test.js`; the lint allows only reserved fictional names (for
    example `x_kg_*` and `kgfix*`); a closed row's id moves into the blocked set in the fix's
    own commit. Exploit-level detail stays in the private record (OD-58, I4-Q29). The owner
    enables private vulnerability reporting (E3-Q3's advice).
  - The instance policy's `no-copy` (E4-Q2, option a): with `mode=no-copy`, scripts run under
    the profile's other rules, and nothing derived from instance data is kept locally beyond the
    command's output. `discover` and every knowledge build, code fetches, spill and `--out`
    files, before-images that hold values, and the knowledge refresh are refused; stories are
    allowed with value-free artefacts; outputs are shown under the class's masking. `read-only`
    plus `no-copy` gives "read-only and no copies". B-229's store registry gains a `no-copy`
    column: every data sink refuses, with one canary per sink (OD-46). Existing local copies are
    swept by the first asking command, with a receipt (E2-Q1), and `kb` does not serve them
    meanwhile; value-free receipts, rollback handles and `live.json` stay. A card whose reversal
    needs kept values is refused. `no-copy` never unlocks outbound or e-mail side effects; the
    docs say that output still reaches the agent's AI provider; a malformed policy never drops
    `no-copy`. [amended by OD-78 (E18-Q1)]
  - The format of `discoverWindow` (E4-Q3, option b): `HH:MM-HH:MM <IANA zone>`, in the
    instance owner's local time, with DST handled. The zone is mandatory (`UTC` is allowed); a
    bare time or an unknown zone is malformed, which means `read-only` (OD-31). The window is
    computed with the built-in `Intl` and the policy's zone, never the process's `TZ`;
    fake-clock tests cross both DST changes; refusals and `doctor` show the window and its next
    opening in ISO 8601. Weekdays (option c) can extend the volatile format later. KNW's point,
    for the spec: where the platform allows, `before()` also checks the window by the
    instance's clock, which an agent cannot fake.
- **Reason:**
  - The epoch, for OD-64: three open points: where B-529's pinning tests live now that the
    repository stays public (OD-63); what B-989's `no-copy` allows and refuses, which OD-61
    (E1-B-269) keeps `off` until it is decided and which must be decided and built before rung-3;
    and the format of B-988's `discoverWindow`. Every role answered E4-Q1…E4-Q3; support is
    counted per question, and dissent is recorded. The tie rule (OD-51): rule 1, a design the CLI
    enforces wins over one that relies on the agent; rule 2, at equal safety, the smaller design
    that reaches a counted S1 sooner wins.
  - E4-Q1: 11 of 12. B-208's `GAPS` already pins twelve gaps publicly and in CI, SECURITY.md
    prints the same classes, and nothing is rewritten (OD-63, E3-Q3), so a private home would
    protect only future rows (SEC, KNW, DEL). GitHub's temporary private forks admit no
    integrations, CI included, so pins kept there never run and B-529's lint checks nothing
    (rule 1). The analyzer judges script text only, so an inert fixture drives the same code
    path as a working payload, and a pin never runs on an instance (PLAT, ENG, SCR). OD-49's
    "private" assumed a private repository (OD-58, I4-U2), which the owner overruled (OD-63; SCR,
    GRC). Option c drops OD-49's pins, so a row would go stale unseen (KNW); option d adds a
    judgement per row that trusts a reviewer, and its private arm is OD-49's vulnerability route
    anyway (SEC, ENG, KNW, DEL). Dissent: AGT chose option c, a pin only with the fix: in a
    public repository a passing pin shows an unblocked pattern, either the evasion that a
    blocked agent searches for or nothing beyond the row, and a private repository costs the
    owner's hours (rule 2).
  - E4-Q2: 12 of 12. OD-31 (C13) gave instance owners `no-copy` because their worry is copying,
    not only writes, and it already calls dev and test refreshed from production "writable,
    nothing kept"; option a lets the instance owner impose that (SCR). OD-46 (Q1) splits values
    from writes, and B-269's `mode` takes several values, so option b is `read-only` plus
    `no-copy`. Option c still copies: dictionary defaults and reference qualifiers carry values
    and scripts (PLAT, KNW, SCR). The CLI enforces option a at every local sink, with a canary
    per sink (rule 1; SEC, ENG, QA, KNW). A malformed policy that dropped `no-copy` would fall
    back to `read-only`, which still copies (SEC, PRD; E1-B-269); without the side-effect
    condition, a person's `--allow` on an unprotected profile could send instance data off the
    instance (SEC; OD-47, Q5); and output that reaches the agent, its harness's transcript and
    its AI provider is beyond what the CLI can enforce, so the docs say so, and only `off` stops
    it (SEC, GRC, KNW). Dissent: none.
  - E4-Q3: 7 of 12 for option b (DEV, PLAT, OPS, AGT, ENG, GRC, SCR) against 5 of 12 for option
    a, UTC (QA, PRD, DEL, SEC, KNW). The window is the instance owner's lever (OD-31, C13), and
    owners think in local time; a UTC window shifts an hour against their hours at each DST
    change unless they edit it again, which leaves the conversion to a person rather than the
    CLI, so the options' safety differs and rule 2 does not apply (DEV, PLAT, ENG, OPS). The
    built-in `Intl` converts with no dependency, and B-988 is not built (DEV, OPS, AGT, ENG); a
    mandatory zone makes the value self-describing (GRC); the zone comes from the property only,
    never from the machine or the environment, which the agent can set (AGT; E1-B-304). Dissent:
    QA, PRD, DEL, SEC and KNW hold that all three options are CLI-enforced, so rule 2 picks
    B-988's smaller, specified UTC form; UTC has no DST gaps and no time-zone data to drift, a DST
    shift moves only an hour of read load, never data, and as the format is volatile a zone
    suffix can follow on an instance owner's request. KNW adds, under rule 1, that UTC lets the
    ES5 `before()` (R-22) enforce the window by the instance's clock, which a faked local clock
    cannot move; the decision keeps this as KNW's point for the spec.
- **Amends:** OD-49 (E4-Q1, Q10: the pins "internal, private until the fix" become public,
  class-level tests with inert fixtures, and a gap that no such pin can express is a
  vulnerability, never a KG row), OD-31 (E4-Q2, C13: `no-copy`'s meaning, and a malformed policy
  never drops it; E4-Q3, C13: the format of `discoverWindow`, volatile beyond this) and OD-61
  (E4-Q2, E1-B-269: the reserved but unbuilt `no-copy` means `off` only until B-989 lands). It
  confirms OD-63 (E3-Q3: the repository is public and nothing is rewritten), whose advice to
  enable private vulnerability reporting E4-Q1 makes an action of the owner; OD-58 (I4-Q29),
  OD-46 (Q1) and OD-62 (E2-Q1), which the decisions cite, stand as written.
- **Affects:** B-529 (public pins from `GAPS`, the lint of reserved fictional names, the blocked
  set in the fix's own commit), B-208 (its `GAPS` move into `test/known-gaps/`), B-530 (GitHub's
  private advisory route for a gap that no inert pin can express), B-989 (`no-copy`'s refusals,
  what stays, the sweep and the docs), B-269 (`mode` combines `read-only` and `no-copy`; a
  malformed policy never drops `no-copy`), B-229 (the store registry's `no-copy` column), B-246
  (a canary per sink under `no-copy`) and B-988 (the window's format with its zone, `Intl`, the
  DST tests, the next opening in ISO 8601, and KNW's check in `before()` where the platform
  allows). The planning session writes the marks of these items; this commit changes no status
  file. The owner: private vulnerability reporting (E4-Q1).
- **Source:** decision epoch E4, convened by the lead on 2026-12-13 (E4-Q1…E4-Q3); the answers of
  the 12 roles (DEV, PLAT, OPS, SEC, AGT, ENG, QA, PRD, KNW, GRC, DEL, SCR).

### OD-65 — Decision epoch E5: the owner's answers on OD-02, OD-03, OD-05, OD-06, OD-07 and OD-10
- **Status:** decided (owner), 2026-12-14: final; changed only by a new entry; amended by OD-69
  (E9-Q1: the licence is GPL-3.0-or-later)
- **Decision:**
  - OD-02, the direction (E5-Q1, option a): ai-4-snow is the owner's personal project, and a
    written confirmation from the employer comes before any public artifact. This records the
    direction only. OD-02 stays open, and the OD-02 hold (OD-63, E3-Q2) stands unchanged: nothing
    is released, named on npm, given to testers or announced until that written answer is
    recorded as OD-02's decision.
  - OD-03, distribution and name (E5-Q2): the package goes to the public npm registry under the
    unscoped name `ai-4-snow`. Release candidates `0.9.0-rc.N` go out under the `next` dist-tag
    first, and the obvious typo names are reserved. The licence stays MIT (OD-03, licence part).
    [amended by OD-69 (E9-Q1): the licence is GPL-3.0-or-later]
    Before rung 5 the owner still records the npm name check and the headline (OD-60). Every
    step waits for the OD-02 hold.
  - OD-06, the PDI (E5-Q3): live tests and fixtures use a dedicated, disposable PDI. The
    supported families are Yokohama and later, and the UI is English only for 1.0. Committed
    fixtures come from a PDI only (R-27). A GitHub Environment `pdi` has the owner as its
    required reviewer. The PDI's host and credentials come from the owner, outside the
    repository, when the code is ready (OD-63). Until he names the PDI in the chat, the live
    items stay `blocked-owner`.
  - OD-10, knowledge export (E5-Q4, option b): exporting or committing knowledge of a customer
    instance is opt-in per command. It is refused for protected profiles and for production data
    classes, and its output carries a confidential marker. The only export target is a Copilot
    `.instructions.md` file, never a nested `AGENTS.md`. Local storage is unaffected.
  - OD-05, auth against MFA (E5-Q5, conditional on B-223's PDI spike): if the spike proves it
    works, (c) Basic or OAuth header auth on `sys.scripts.do`. Otherwise (a), a dedicated
    MFA-exempt account with a documented risk acceptance, as the fallback. Protected profiles
    use (d), a human MFA session. (b), a TOTP seed in the credential store, is not used. Browser
    cookies are never used.
  - OD-07, read-only enforcement (E5-Q5, conditional on B-221's matrix): the mechanism that
    B-221's two-sided matrix verifies is the one that ships (R-04). The options are (a) the
    analyzer only, (b) plus a verified read-only account (`snc_read_only`), or (c) plus the
    `sandbox` form field with the ignored-write post-check. The sandbox is never the default
    until the matrix passes. `run` is auto-approved only for `readOnly:"server"` (R-09).
  - For both conditional answers, the spike's evidence picks the branch without a further owner
    decision. The lead records the branch taken, with that evidence, as an amendment to this
    entry.
- **Reason:** the owner accepted the senior review's recommendation for each question
  ([00-SUMMARY §5](reviews/00-SUMMARY.md#5-owner-decisions)). He took OD-05 and OD-07 as rules
  in advance so that the work does not wait for him after the spikes.
- **Affects:** OD-02 (still open; the direction is noted in its row below), OD-03, OD-05, OD-06,
  OD-07 and OD-10 (their status files). B-506, B-507 and B-508 stay blocked by OD-02. B-224 and
  B-228 wait for B-223. B-138, B-221, B-223 and B-428 stay `blocked-owner` until the PDI is
  named, and B-114 stays parked. B-222 now depends on B-221 as well, so it is built in the shape
  the matrix picks. B-610 becomes claimable once B-605 is done. B-704 and B-706 stay parked
  (OD-13).
- **Source:** the owner's answers in the chat of 2026-12-14 (E5-Q1…E5-Q5).

### OD-66 — Decision epoch E6: thirteen open points answered by the lead, and the Craft Sharing Protocol as an optional feature
- **Status:** decided (the lead on the owner's instruction of 2026-12-14, decision epoch E6:
  E6-Q1…E6-Q13, with no panel convened; the owner: the Craft Sharing Protocol enters the plan as
  an optional feature of its own), 2026-12-14: binding, and the owner may overrule any line
- **Decision:**
  - Evidence levels (E6-Q1): Story v1 has the levels `structure` and `capture`, both the CLI's
    own reads, and `behaviour` once B-934 lands. There is no `ui` level and no
    `story approve --ac`. A criterion the CLI cannot read leaves the step `unverified`, the
    person settles it with the signed `--decide <step> --as accepted --reason "…"`, and that
    story is not clean. The criteria's format stays B-918's.
  - S0's shape (E6-Q2): five operations in three cards, as B-903 and B-429 draft it: three
    inserts, then an update, then a remove, with the stop and the rollback rehearsed in the run.
  - The `report` event (E6-Q3): v1 has no `report` event and no writer for one. The type stays
    reserved in the journal's schema, and `story report` writes no journal line.
  - The first S0's signing mode (E6-Q4): the CLI does not recognise "the first S0". `signing` is
    a required field of every frame, so the CLI fills in no default: the draft names the mode,
    the person signs it, and the runbook (B-525) and S0's task (B-429) name `observe-then-sign`
    for the first S0.
  - The journal's head in the trailer (E6-Q5): `jh=` carries at least the first 32 hex
    characters of the head (128 bits). `frame=`, which is the frame's hash, and `cp=` stay
    8-character tags that the anchored journal resolves.
  - A stop and the signed cards (E6-Q6): a stop voids every signed card that is not applied yet,
    as a refusal does. After the person's resume the remainder gets a fresh preview and
    signature.
  - A `breached` frame (E6-Q7): it never resumes. It allows the CLI's reconciliation reads and
    the close; to go on, the person signs a new revision of the frame once every step is
    verified or decided.
  - The room for reconciliation (E6-Q8): it is kept inside the budget's three units, as B-922
    specifies: a POST is admitted only while the budget still holds what its step's
    reconciliation and the close's sweep may need. A step that `history resolve` can no longer
    reach is settled by the person's signed `--decide`.
  - `doctor` and files that can define MCP servers (E6-Q9): `doctor` never opens such a file,
    not even for its permission key alone. For such a file it reports the check as not run and
    names the file for the person to read. Its warning by name covers the files that cannot
    define servers.
  - An unparseable kept condition (E6-Q10): on `confidential`, a kept condition that the parser
    cannot parse is masked whole.
  - "Records with passwords and secrets" in the never list (E6-Q11): the row covers writes.
    Reads of secret fields stay DATA-SECRET-* at X with their unlock, refused on protected
    profiles, and masked in output on every class.
  - `glide.security.*` (E6-Q12): no such row joins the never list. A write to such a property
    stays WRITE-PROPERTY at X, refused on protected profiles.
  - `ageDays` (E6-Q13): it stays the days since `discoveredAt`, the build's publication. A
    resumed build's oldest read is not folded into it.
  - The Craft Sharing Protocol (the owner's direction, 2026-12-14): support for it enters the
    plan as an optional feature of its own, B-806, off the path to 1.0, and nothing changes
    for a user who never asks for it. The approach is the lead's, from the research in
    [spikes/craft-sharing-protocol.md](spikes/craft-sharing-protocol.md): ai-4-snow drafts
    crafts as files and never transports them. It writes a draft revision (`CRAFT.md` and
    `craft_manifest.json`) into `.ai4snow/crafts/`, first from the packaged guidance, then from
    a finished story's value-free report on a `synthetic` profile; cleaning, auditing,
    publishing and the person's approval stay with the protocol's own tooling. The CLI holds no
    store, backend or transport of the protocol, and never searches, fetches or imports a
    craft: to ai-4-snow a craft's text is untrusted data. The owner starts the feature.
  - Advice, not decisions, written into the items' open points: B-264 (OD-34's 1 % bar for the
    exemption), B-349 and B-442 (the page cache's cap for every writer, 64 MB per instance's
    store), B-937 (the write card outside a frame in 1.0, as a form of `story approve`). B-414's
    first point stays open: OD-45 (Q15) and OD-55 (I4-Q19) do not say whether the 60 pooled
    attempts count per mode, and per mode doubles the runs, so it goes to the owner with the
    eval cap.
- **Reason:**
  - The epoch: the owner asked the lead to answer some of the open points and to give the
    working sessions guidance, and chose to have the answers recorded and pushed. The lead read
    the 122 open-point blocks of the backlog against this log, the Story v1 specification and
    the code at `ee2cdce`. Blocks that the log or the code already answers were closed in the
    specs without a decision. E6-Q1…E6-Q13 are the points where the log leaves a gap and one
    answer follows from its entries or from OD-51's tie rule (rule 1: a design the CLI enforces
    wins; rule 2: at equal safety, the smaller design that reaches a counted S1 sooner wins). No
    panel answered: these are one reader's answers, and a point that needs a count of roles, the
    owner's money or a PDI fact was left open.
  - E6-Q1: OD-42 (D11) defines evidence as the CLI's fresh read and "verified" as evidence for
    every criterion; a person's attestation is neither. OD-52 (I4-Q7) already gives the person a
    signed decision for an unverified step, so `--ac` would be a second signed form for the same
    act (rule 2), and OD-51 (I4-Q3) counts a story as clean only when every criterion is
    verified.
  - E6-Q2: the shape is the smallest that uses all three operations of the change set (OD-52
    I4-Q10), a dependent card (OD-51 I4-Q3) and a stop between two applies, with OD-45 (D14)'s
    two rehearsals.
  - E6-Q3: an auto-approved command writes only into `.ai4snow/` (R-09 as OD-55 I4-Q20 amends
    it), and the journal lives in the data folder, so `story report` cannot append to it. The
    spine already reserves the type (B-902).
  - E6-Q4: both modes sign every card on its own (OD-52 I4-F2), so safety is equal; "the first
    S0" is an event of the runbook that the CLI cannot know, and recognising it would add a
    heuristic over the history (rule 2). The frame's schema requires the field (B-902).
  - E6-Q5: the head in the trailer is the anchor off the laptop that detects a truncated or
    replaced journal (OD-56 I4-Q22). Eight hex characters are 32 bits: a re-chained journal can
    be made to match them by varying one free field, in about 2^32 hashes. The 24 more bytes
    fit the trailer and the later prefix of at most 200 bytes.
  - E6-Q6: OD-51 (I4-Q3) voids the remaining signed cards on the first refusal, failure or
    unknown outcome and is silent on a stop; only the person resumes (OD-41 D9). A card signed
    before a stop and applied after the resume would run on a state the person has not seen
    again (rule 1). The spine already has the reason `stop` for a void (B-902).
  - E6-Q7: `breached` means a change by someone else inside the frame (OD-54 I4-Q17). A fresh
    signed revision sets the boundary again, and a resume would add a transition (rule 2).
    B-915 and B-906 already specify it so.
  - E6-Q8: every unit of the budget is enforced (OD-51 I4-Q3) and reconciliation is never cut
    (OD-52 I4-F2). Reserving the room is the one design that keeps both: an exemption breaks
    the first, and a budget of its own adds a fourth unit.
  - E6-Q9: OD-41 (D4) asks `doctor` to warn about allow rules, and OD-48 (Q13) forbids reading
    other MCP clients' configurations, because such files often hold plain-text passwords. That
    reason holds for one key as for the whole file, and the project keeps MCP out altogether.
  - E6-Q10: kept as it is, such a condition can hold exactly the literals OD-31 (C6) masks, so
    the two options differ in safety (rule 1).
  - E6-Q11 and E6-Q12: the never list is narrow, and only the owner's policy adds to it (OD-42
    D6). Its fifth row names acts of creating and granting; OD-46 already masks secrets in
    output, and reads of secret fields are refused on protected profiles. OD-53 (I4-U3) lists
    the properties that join, and `glide.security.*` is not among them.
  - E6-Q13: the OD-16 follow-up defines `ageDays` from `discoveredAt`; counting from an older
    read would change a published field's meaning.
  - The Craft Sharing Protocol: ServiceNow published it on 2026-12-09 as specification 0.19.0
    under Apache-2.0. It is a JSON-RPC protocol of its own and no extension of MCP, a store may
    be plain files, and its reference tooling runs on Python for two hosts, neither of them
    GitHub Copilot. Before 1.0 every minor version is incompatible, there are no signatures yet,
    and its copyright and direction are one vendor's. What ai-4-snow can add is what a generic
    capture from a transcript lacks: evidence that is verified, attributed and free of values,
    written by code the CLI enforces. Drafting files is the smallest part that serves both
    gating agents; it needs no request and no new sink off the laptop, and it leaves the
    person's approval where the protocol puts it.
- **Amends:** OD-41 (E6-Q9, D4: `doctor`'s warning by name never opens a file that can also
  define MCP servers). Nothing else is amended: E6-Q1…E6-Q8 and E6-Q10…E6-Q13 fill gaps that
  the log left, and each stands with the entries its reason cites.
- **Affects:** B-918, B-906, B-914, B-955, B-429, B-977 and B-979 (E6-Q1: the `ui` level and
  `--ac` leave their specs); B-903 and B-429 (E6-Q2); B-907 (E6-Q3: its `report` family goes;
  B-975's open point on the writer closes); B-908 and B-525 (E6-Q4); B-917, B-020, B-907 and
  B-918 (E6-Q5: the length of `jh=`); B-906, B-914 and B-920 (E6-Q6); B-920, B-915 and B-906
  (E6-Q7); B-922 (E6-Q8); B-436 (E6-Q9); B-292 (E6-Q10); B-946 (E6-Q11); B-019 (E6-Q12);
  FIX-021 (E6-Q13); B-806 (the Craft Sharing Protocol, filed by this commit and waiting for the
  owner). This commit rewrites the open points of these items and of the items the log already
  answered, and changes no status file but OD-66's and B-806's. The Story v1 specification is
  not edited: it is 2 bytes below its cap and its test knows no label after E2, so its
  `Open (B-907)` and `Open (B-917)` lines are answered in those items until a change note
  folds them in.
- **Source:** the owner's instruction in the session of 2026-12-14; the lead's read-only review
  of the backlog's open points against this log, `docs/story/story-v1.md` and the code; the
  Craft Sharing Protocol's specification 0.19.0 and its reference implementation, read on
  2026-12-14.

### OD-67 — Decision epoch E7: P2 and P3 work moves from 0.9-internal to 0.9-preview
- **Status:** decided (owner), 2026-12-14: final; changed only by a new entry; amended by OD-68
  (E8-Q1: "0.9-internal keeps its P1 work" becomes OD-68's list; E8-Q2, E8-Q6: B-018, FIX-025,
  FIX-040 and FIX-043 return at priority 1)
- **Decision:**
  - The cut (E7-Q1): every open item of milestone 0.9-internal with priority 2 or 3 moves to
    milestone 0.9-preview. Items that are done keep their milestone. 0.9-internal keeps its P1
    work, and it also keeps the P2 items that a P1 item of 0.9-internal still depends on,
    directly or through another item, so no P1 item waits for a later milestone. [amended by OD-68
    (E8-Q1)]
  - Moved (84 items):
    B-018, B-039, B-129, B-131, B-133, B-134, B-135, B-144, B-147, B-148, B-149, B-150, B-154,
    B-155, B-156, B-157, B-236, B-243, B-245, B-249, B-261, B-262, B-274, B-280, B-286, B-290,
    B-293, B-295, B-298, B-304, B-327, B-336, B-337, B-338, B-339, B-341, B-347, B-349, B-409,
    B-411, B-412, B-416, B-420, B-422, B-423, B-424, B-425, B-426, B-431, B-433, B-439, B-513,
    B-522, B-524, B-615, B-616, B-618, B-624, B-625, B-631, B-635, B-638, B-901, B-910, B-932,
    B-950, B-952, B-953, B-980, FIX-003, FIX-005, FIX-013, FIX-018, FIX-019, FIX-024, FIX-025,
    FIX-033, FIX-040, FIX-042, FIX-043, FIX-044, FIX-046, FIX-047, FIX-050.
    [amended by OD-68 (E8-Q2, E8-Q6)]
  - Kept in 0.9-internal as dependencies of P1 work (14 items): B-230, B-242, B-244, B-292,
    B-294, B-303, B-318, B-419, B-442, B-627, B-628, B-636, B-637, B-959.
  - Only the milestone changes. Lane, priority, dependencies and specs stay as they are, and the
    spec headers in BACKLOG.md follow the status files.
- **Reason:** 0.9-internal had grown to 326 items, and the release-progress block put it at
  36 % with 312 Opus 5.5 hours left. The owner keeps 0.9-internal to the work that must land
  before internal use, so that it can be reached sooner.
- **Affects:** the status files of the 84 moved items (their `milestone`), their spec headers in
  BACKLOG.md, and the ROADMAP's work-item table and release-progress block. B-511, which depends
  on `milestone:0.9-preview`, now also waits for the moved items.
- **Source:** the owner's instruction in the chat of 2026-12-14 (E7-Q1).

### OD-68 — Decision epoch E8: the 0.9-internal cut for the owner's own use: its list, B-018, the cut marked by its SHA
- **Status:** decided (owner-delegated decision panel of 12 roles, decision epoch E8, convened by
  the lead under the owner's standing direction), 2026-12-14: binding, and the owner may overrule
  any line; amended by OD-77 (E17-Q1: a gap older than the item whose review found it joins the
  cut only for a never-cut control, a credential or an unmasked value, or two instances)
- **Decision:**
  - The cut's list (E8-Q1, option c, 12 of 12, refined by E8-Q4…E8-Q6 and E8-Q8): milestone
    0.9-internal holds these 55 open items and no other.
    - The protective core: B-017, B-018, B-019, B-022, B-023, B-024, B-233, B-259, B-268, B-931
      and B-967, with B-919 and B-033, which the chain to B-931 needs.
    - The U1–U19 items still open, as their titles and B-513's map name them: B-020, B-021,
      B-025, B-026, B-028, B-238, B-239, B-275, B-276, B-277, B-415 and B-512.
    - The never list's other places in code, and the write to an unloaded record: B-034, B-035,
      B-036 and B-037.
    - Every FIX open in 0.9-internal at this epoch but FIX-051: FIX-002, FIX-004, FIX-006,
      FIX-007, FIX-009, FIX-011, FIX-012, FIX-014, FIX-015, FIX-017, FIX-020, FIX-021, FIX-022,
      FIX-023, FIX-032, FIX-034, FIX-035, FIX-041 and FIX-048; and FIX-025, FIX-040 and FIX-043
      (E8-Q6).
    - B-234, B-514, B-120 (E8-Q8) and B-513, the cut's checklist.
  - Rung-0 (E8-Q1): the offline Story v0 leaves 0.9-internal and becomes the first exit line of
    story-v1, ahead of S0, in its gate list (B-930). B-513 loses its Story v0 line and its
    dependency on B-901.
  - The move rule (E8-Q1): every other open item of 0.9-internal moves to story-v1 when an open
    story-v1 item depends on it, directly or through another item, and to 0.9-preview otherwise.
    The same rule moves B-298, B-431, B-439 and B-901 from 0.9-preview to story-v1, as story-v1
    items depend on them. B-018, B-513, FIX-025, FIX-040 and FIX-043 move into 0.9-internal at
    priority 1. Only the milestone changes otherwise; lane, priority, dependencies and specs
    stay, with two exceptions: B-513 drops B-901, and B-028 drops B-123 (E8-Q5).
    - To story-v1 (45): B-121, B-123, B-130, B-132, B-137, B-151, B-159, B-230, B-240, B-241,
      B-242, B-244, B-260, B-265, B-271, B-272, B-273, B-294, B-303, B-317, B-318, B-340, B-413,
      B-414, B-418, B-421, B-435, B-437, B-442, B-636, B-903, B-906, B-907, B-908, B-909, B-928,
      B-946, B-949, B-959, B-976 and FIX-051; and B-298, B-431, B-439 and B-901.
    - To 0.9-preview (29): B-027, B-029, B-030, B-031, B-032, B-119, B-143, B-158, B-235, B-289,
      B-292, B-323, B-328, B-329, B-330, B-410, B-417, B-419, B-436, B-440, B-441, B-443, B-509,
      B-521, B-627, B-628, B-630, B-637 and B-965.
  - B-018 (E8-Q2, option a, 12 of 12): back in 0.9-internal at priority 1. A `javascript:` value
    in a literal encoded query is X unless it is one allow-listed read-only helper. It is claimed
    as soon as B-234 lands, runs beside the chain and never holds the analyzer's files ahead of
    B-967 and B-931. The allow-list keeps every helper the CLI itself suggests, the developer
    negative corpus keeps 0 blocks, the audit's R3 becomes a regression test, and SECURITY.md's
    gap row and its known-gap pin close in its commit (OD-64).
  - FIX-025, FIX-040 and FIX-043 (E8-Q6, option a, 10 of 12; GRC and DEL: b): into 0.9-internal
    at priority 1. They take free slots, never ahead of a chain link, each with its security
    review. FIX-043 is verified first and closes with its test if Node's transport is unaffected.
  - FIX-051 (E8-Q4, option b, 12 of 12): to story-v1, as it needs the owner's PDI (OD-65 E5-Q3)
    and 0.9-internal needs no input from the owner (OD-39 C18). It is the first check on the named
    PDI, before any other POST there. The cut's known issues say that the compile step is
    verified offline only, never on real Rhino; an unparseable body still needs `--force --write`
    (FIX-009).
  - B-123 (E8-Q5, option b, 12 of 12): CLI-SPLIT goes to story-v1 with B-130, which only it
    needs. B-028 changes `cli.ts` itself, and B-123 later moves that code as a plain move: every
    test, golden, help text, output and exit code stays the same. The cut's chain is six links:
    B-919 → B-033 → B-233 → B-017 → B-931 → B-020.
  - B-120 (E8-Q8, option a, 11 of 12; PRD: b): it joins the cut and lands early, before the
    chain's second link merges. From then on CI requires each reviewed item's approving record
    with the reviewed patch-id, and a changed patch gets a delta review, never an override. The
    cut list links the records of the items merged before it.
  - A FIX filed after this epoch (E8-Q7, option b, 11 of 12; SEC: a) joins the cut only if it
    breaks a never-cut control (OD-52 I4-F2), human control (an analyzer's false pass, a write
    shown as a read or as narrower than it runs, a write without consent) or the refusal of
    protected or production; if it exposes a credential or an unmasked value in output, the
    journal or knowledge, or mixes two instances; or if it falsifies a line of the cut list.
    [amended by OD-77 (E17-Q1)] The review that files it records its class and the reason in its
    status file, a doubt joins it, and the lead settles a disputed class on the day it is filed.
    [amended by OD-77 (E17-Q1)] Any other FIX goes to the
    cut's known issues and to a milestone by the move rule. B-513's exit criterion "no FIX is
    open on a `security` path" reads so.
  - The checklist (B-513): one line per OD-39 (C18) line this entry keeps, each linked to its
    artifact on the cut SHA (its test and the full-tier and nightly runs). Each of the never
    list's four places names its own test, B-034's golden test included. CI's line is B-128's
    full matrix through a dispatched nightly; B-159 leaves with rung-0. Each C18 line whose item
    left is a known issue with its new milestone: the masking gate (B-245), the field check
    (B-235), the thin code slice and where-used v0 (B-615, B-616, B-618, B-627, B-628), SKILL-V2
    (B-410), MERGE-SCRIPT (B-119), the B-409a baseline and T21–T27 (B-409, B-419), B-230 and
    B-271. The known issues also name, by class, masking v2 (B-240), the knowledge key's binding
    (B-303) and `discover` across all domains (B-340). The list says where the cut runs (PDIs
    only, OD-63 E3-Q1) and that every `story` verb refuses as not built, proven by a test on the
    cut SHA.
  - The mark (E8-Q3, option a, 7 of 12; DEV, PLAT, KNW, ENG and SCR: b): the cut list records the
    cut SHA, its full-tier CI and nightly runs and the integrity of `npm pack` at that SHA; the
    owner installs that tarball, and it stays on his machine. No tag, no GitHub release, no CI
    artifact and no version change; `private: true` stays. `main` takes no merge while the full
    tier and the nightly run on the candidate. The known issues say that `--version`, the
    trailer and the journal's `cliVersion` read `0.1.0`, as before the cut.
  - The date: the cut happens only when every line holds on one SHA. If Wednesday 2026-12-16
    comes first, the date moves, never a line (OD-52; plan §2.1). Chain links go first in every
    lane and every review queue; by Tuesday 2026-12-15 12:00 B-919 to B-017 are on `main`, or the
    lead names the new date to the owner.
- **Reason:**
  - E8-Q1: the owner wants 0.9-internal for his own use on Wednesday, with nothing published
    (OD-63 E3-Q2, OD-65 E5-Q1). At the measured pace, (a)'s 136 items and 12-link chain cannot
    make it. (b) drops B-034 and B-036, places of the never list that OD-52 (I4-F2) never cuts
    (OD-53 I4-U3), and leaves security fixes to shipped commands as notes; (c) keeps them at no
    cost to (b)'s chain. Rung-0 posts nothing and protects no command the owner runs (OD-51), so
    (d) adds three serial links at equal safety: rule 2.
  - E8-Q2: protected reads rest on the analysis (OD-30 C1). Today `encoded-query.ts` marks a
    `javascript:` value and skips it, so a "read" that deletes passes on a protected profile (the
    audit's R3). A refusal the CLI enforces beats a known-issue line (rule 1), and B-018 adds no
    chain link.
  - E8-Q3: only the SHA and the pack's integrity name the cut. A bumped version stays on every
    later commit, and a pushed tag publishes source archives before OD-02's answer (OD-63 E3-Q2,
    OD-65 E5-Q1). The minority's point: the CLI stamps its version into every POST's
    attribution, the journal and the skill markers, so the cut looks like earlier builds; the
    known issue records it.
  - E8-Q4: FIX-051 needs the owner and a live instance; the local parse and FIX-009 keep an
    unparseable body from running without `--force --write`.
  - E8-Q5: a refactor is a mechanism, not a control (OD-52 I4-F2), and dropping it takes two links
    off the chain.
  - E8-Q6: each closes a hole in a guard the CLI enforces in a shipping command: credential files
    through `--file`, a retained build of an older masking (FIX-032's class, OD-62) and a proxy
    variable around the proxy parser's refusals. None has an open dependency.
  - E8-Q7: reviews filed 13 FIX items between 2026-12-13 20:00 and this epoch, so the exit as
    written would not converge. The rule keeps every control, refusal and leak class binding.
  - E8-Q8: security fixes once merged green through paths no one had reviewed (I2-DEL-04). With
    47 reviewed items in the cut, CI that binds the merged patch to its review beats trusting the
    record (rule 1).
- **Amends:** OD-39 (C18: the content of 0.9-internal is this entry's list; the lines whose items
  left are the cut's known issues), OD-49 (Q16: the offline Story v0 moves from 0.9-internal to
  story-v1's first exit line; B-123's plain move comes after the cut), OD-51 (I4-Q4: rung-0 is
  story-v1's) and OD-67 (E7-Q1: "0.9-internal keeps its P1 work" becomes this entry's list;
  B-018, FIX-025, FIX-040 and FIX-043 return at priority 1).
- **Affects:** the status files of the 79 items that move (their milestone; the priority of
  B-018, B-513, FIX-025, FIX-040 and FIX-043) and the dependencies of B-028 and B-513, with their
  spec headers in BACKLOG.md and the ROADMAP's table; the release-progress block follows its own
  script. B-513 (the checklist, the known issues, the cut), B-930 (rung-0 as the first line of
  story-v1's gate list), B-028, B-123, FIX-051 and B-120. `docs/story/story-v1.md` is not edited:
  it names the rungs as OD-51 has them, and this entry amends OD-51. The planning session files a
  check in `scripts/backlog.mjs` that refuses a dependency on a later milestone (ENG); the cut
  does not wait for it.
- **Source:** decision epoch E8, convened by the lead on 2026-12-14 on the owner's direction
  (0.9-internal for his own use by Wednesday 2026-12-16, with no npm publication); the answers of
  the 12 roles (DEV, PLAT, OPS, SEC, AGT, ENG, QA, PRD, KNW, GRC, DEL, SCR) in two rounds:
  E8-Q1…E8-Q3, then E8-Q4…E8-Q8 on the changes their notes proposed.

### OD-69 — Decision epoch E9: the licence is GPL-3.0-or-later
- **Status:** decided (owner), 2026-12-14: final; changed only by a new entry
- **Supersedes:** OD-03's licence part (MIT). **Amends:** OD-49 (Q10: the SPDX identifier) and
  OD-65 (E5-Q2: "the licence stays MIT").
- **Decision:**
  - The licence (E9-Q1): ai-4-snow is licensed under the GNU General Public License, version 3 or
    (at the user's option) any later version, `GPL-3.0-or-later`. It is the same licence as the
    owner's other ServiceNow tools (servicenow-mcp, syncrona). `LICENSE` holds the unchanged GPL v3
    text, `package.json` says `"license": "GPL-3.0-or-later"`, and the README carries the
    copyright notice ("Copyright (C) 2026 Ivan Baev") with the GPL's short permission statement.
  - The whole project is under this licence, the texts `agent install` copies into a user's
    project included (the skill, the `AGENTS.md` block, the rule files). Where OD-49 (Q10) and
    B-532 say `MIT`, the identifier is now `GPL-3.0-or-later`: `license: GPL-3.0-or-later` in
    the skill's front matter, and `SPDX-License-Identifier: GPL-3.0-or-later` in the installed
    texts.
  - Unchanged: outside contributions need a DCO 1.1 sign-off by a person (OD-03), and vendored
    third-party code keeps its own licence (acorn, MIT, in `NOTICE`), which GPL v3 allows.
    The commits made under MIT on 2026-12-13 and 2026-12-14 keep that grant. Publication comes
    from a fresh repository anyway (OD-63, E3-Q3), and the OD-02 hold is unaffected.
- **Reason:** the owner's instruction in the chat of 2026-12-14: "the licence is GPL-3", "like
  the others", "GPL-3.0-or-later".
- **Affects:** `LICENSE`, `package.json`, README (Licence), CONTRIBUTING, docs/RELEASING.md,
  CHANGELOG, `test/repo-hygiene.test.js`; B-532 (re-specified: GPL-3.0-or-later instead of MIT);
  B-501 (done; its outcome stands, and its MIT text is replaced by this entry); OD-03's status
  file (its title).
- **Source:** the owner's answers in the chat of 2026-12-14 (E9-Q1).

### OD-70 — Decision epoch E10: the six parked items of 0.9-internal return to todo
- **Status:** decided (owner), 2026-12-14: final; changed only by a new entry; amended by OD-72
  (E12-Q1, E12-Q2: E10-Q2 and E10-Q3 answered; the five items move to story-v1, and the OD-52
  merges into B-918 and B-955 are undone) and OD-73 (E13-Q9: E10-Q4 answered for OD-56 and OD-63;
  neither is amended)
- **Decision:**
  - The unpark (E10-Q1): the six parked items of milestone 0.9-internal return to `todo`:
    B-142 (GUARD-SHIM, parked by OD-63 E3-Q1), B-344 (LEDGER-OVERLAY, closed by OD-56), B-331
    and B-954 (merged into B-918 by OD-52), B-927 (a section of B-955 by OD-52) and B-926
    (CASCADE, after P16 by OD-52). For B-142 this entry is the written authorisation and the
    epoch its parking asked for. [amended by OD-73 (E13-Q9)]
  - Only the status changes. Lane, milestone, priority, dependencies and specs stay as they are.
    [amended by OD-72 (E12-Q1, E12-Q2)] B-142 is claimable now (B-017 is done); the other five
    still wait for their dependencies, most of them in story-v1.
  - Open until the owner answers them: the milestone of the five items that wait for story-v1
    work (E10-Q2), whether the OD-52 merges into B-918 and B-955 are undone (E10-Q3), and
    whether OD-52, OD-56 and OD-63 are amended for these items beyond their status (E10-Q4).
    [amended by OD-72 (E12-Q1, E12-Q2), OD-73 (E13-Q9)]
- **Reason:** the owner's instruction in the chat of 2026-12-14, after asking why the parked
  items did not count towards 0.9-internal: "return them".
- **Affects:** the status files of the six items, the ROADMAP's work-item table and
  release-progress block.
- **Source:** the owner's answer in the chat of 2026-12-14 (E10-Q1).

### OD-71 — Decision epoch E11: macOS leaves the branch gates until the 0.9-internal cut
- **Status:** decided (owner), 2026-12-14: temporary. It lapses when the 0.9-internal cut is
  recorded (B-513), and the tiers of OD-38 (C15), as OD-57 (I4-U15) refined them, apply again.
  Amended by OD-73 (E13-Q1: it does not lapse at the cut, a new entry returns macOS to the branch
  gates, and the macOS limits return to 15 minutes at the cut; E13-Q10: a leg that no runner
  acquired is re-run and is no P1 FIX); amended by OD-75 (E15-Q14: a Windows test leg gets 25
  minutes)
- **Decision:**
  - The branch gate (E11-Q1) runs `check` and the Linux and Windows test legs. A platform path
    adds the Windows 22.13.0 leg, and no macOS leg.
  - macOS runs in three places:
    - the nightly on `main`, which also runs every 4 hours until the cut and skips a SHA it has
      already passed; [amended by OD-73 (E13-Q1)]
    - every full-tier dispatch;
    - the cut's full tier and nightly on the cut SHA, as B-513 requires. That requirement is
      unchanged.
  - A macOS failure on `main` is a P1 FIX, and it lands before the next item that changes the
    failing area.
  - The test job allows a macOS leg 45 minutes of running time, and the other legs keep 15.
    [amended by OD-75 (E15-Q14)]
    GitHub fails a hosted job that no runner acquires within about 15 minutes, whatever its
    limit, so a leg that never starts still fails. [amended by OD-73 (E13-Q1)]
  - A macOS leg in the nightly, a full-tier dispatch or the cut's own run can fail the same way.
    It is re-run, not treated as a failing test. [amended by OD-73 (E13-Q10)]
- **Reason:**
  - GitHub's hosted macOS runners kept platform legs waiting 10 to 30 minutes.
  - GitHub's hosted macOS runners were scarce: a job no runner acquired failed at about 15
    minutes with "not acquired", whatever its `timeout-minutes` (one leg was created at 17:47:04
    and failed at 18:02:05 with no runner and no steps), and the gate failed with no failing test.
  - The release still gets every macOS check before the cut.
- **Amends:** OD-38 (C15) and OD-57 (I4-U15), until the cut. [amended by OD-73 (E13-Q1)]
- **Affects:** `.github/workflows/ci.yml`, `.github/workflows/nightly.yml`,
  `scripts/ci-tier.mjs`, `test/ci-tier.test.js`, CONTRIBUTING (CI). B-513's CI line is
  unchanged.
- **Source:** the owner's answer of 2026-12-14 (E11-Q1).

### OD-72 — Decision epoch E12: the five unparked items move to story-v1; the OD-52 merges into B-918 and B-955 are undone
- **Status:** decided (owner), 2026-12-14: final; changed only by a new entry; amended by OD-73
  (E13-Q9: E10-Q4 answered for OD-56 and OD-63; E13-Q11: E12-Q3 answered, B-954's verb is named
  `story reconcile`); amended by OD-75 (E15-Q1: B-926 moves to 0.9-preview)
- **Amends:** OD-52 (I4-Q7, I4-Q8, I4-Q9: the merges of B-954 and B-331 into B-918 and of B-927
  into B-955 are undone; `story audit` and `story rollback` are verbs again) and OD-70 (E10-Q2,
  E10-Q3: answered).
- **Decision:**
  - The milestones (E12-Q1, E10-Q2's option (a)): B-344, B-331, B-954, B-927 and B-926 move from
    milestone 0.9-internal to story-v1, where their dependencies are (B-907, B-916, B-917, B-320,
    B-911 and B-912 among them). [amended by OD-75 (E15-Q1)] B-142 stays in 0.9-internal. Lane,
    priority and status stay.
  - The merges (E12-Q2, E10-Q3's option (a)): B-331 (CAPTURE-RECON) and B-954 (`story audit`) are
    separated back out of B-918 (`story verify`), and B-927 (`story rollback`) back out of B-955
    (`story report`). The three are work units again, and their specs are live, with a note on
    what OD-52 still binds. B-918 and B-955 drop the merged parts and depend on them:
    - B-918 depends on B-331 and B-954 as well. B-331 builds the capture read, its windows and
      buckets (`src/captured.ts`); B-954 builds the execution-history read and its reconciliation
      (`src/story/audit.ts`); B-918 builds the CHECK that carries both, the read-back, the
      criteria and the findings' routing. `src/captured.ts` leaves B-918's files.
    - B-955 depends on B-927 as well. B-927 builds the LIFO plan (`src/story/rollback.ts`), and
      B-955's fifth section and `story report --rollback` render it. `src/story/backout.ts` and
      its test leave B-955's files.
    - B-284 depends on B-331 instead of B-918: its run capture needs B-331's read, not
      `story verify`. B-957 depends on B-331 as well and keeps B-918, whose CHECK reads the
      captured update in a story.
    - No cycle: B-331, B-954 and B-927 depend on neither B-918 nor B-955.
  - OD-52's design stays: one CHECK POST per `story verify` carries the capture read and the
    execution-history read (I4-Q7, I4-Q8), CHECK runs at the end of every phase and at the close
    (I4-Q9), a step takes 3 script POSTs, and the four buckets, the two windows and the closed
    T0 − 5 s point hold for B-331.
  - The verb surface (E12-Q2) [amended by OD-73 (E13-Q11)]: `story audit` (B-954; it asks, one
    POST) and
    `story rollback <id> --phase n` (B-927; auto-approved, no request, it prints the LIFO plan and
    never runs it) are verbs again. Each leaves B-919's list of removed verbs, which exit 64
    naming the replacement, when its item lands; until then the built CLI keeps them there. The
    v1 surface then has 14 entries plus `scratch`. `story verify` stays. The person's three
    prefixes are unchanged, so B-927's `--done` stays out: the person records a rollback with
    `story approve <id> --decide <step> --as rolled-back --reason "…"`.
  - Still open: E10-Q4 for OD-56 (B-344) and OD-63 (B-142); this entry answers it for OD-52.
    Raised by this entry and open (E12-Q3): row C-24f of `docs/claims.md` (OD-60 I4-U14, built by
    B-512) retires the phrase `story audit` in `--help`, the SKILL, the recipes and the schemas,
    so B-954's verb does not land under that name until the owner rules on the row or the name.
    [amended by OD-73 (E13-Q9, E13-Q11)]
- **Reason:** the owner's instruction in the chat of 2026-12-14, answering E10-Q2 and E10-Q3 with
  option (a) each: "move the five to story-v1, separate the merged ones back out". In 0.9-internal
  the five would wait on story-v1 items, a dependency on a later milestone (OD-68, B-991).
- **Affects:** the status files of B-344, B-331, B-954, B-927 and B-926 (milestone), B-918 and
  B-955 (`depends`, `touches`), B-284 and B-957 (`depends`) and B-919 (its decisions), with their
  spec headers and an OD-72 note in BACKLOG.md; B-919's list of removed verbs; the merge's
  mentions in B-020, B-028, B-140, B-297, B-332 and B-335; the ROADMAP's work-item table (the
  release-progress block follows its own script). Not edited: `docs/claims.md` (E12-Q3) and the
  code, as B-919's built table of removed verbs changes when B-954 and B-927 land.
- **Source:** the owner's answers in the chat of 2026-12-14 (E10-Q2 and E10-Q3, recorded as
  E12-Q1 and E12-Q2).

### OD-73 — Decision epoch E13: the open-questions register answered by the lead; macOS stays off the branch gates after the cut; B-954's verb is `story reconcile`
- **Status:** decided (the lead on the owner's instruction of 2026-12-14, decision epoch E13:
  E13-Q1…E13-Q11, with no panel convened), 2026-12-14: binding, and the owner may overrule any
  line; amended by OD-77 (E17-Q1: the join rule moves once, by that entry; E17-Q3: a macOS leg
  that runs `check` keeps 45 minutes after the cut)
- **Amends:** OD-71 (E11-Q1: it does not lapse at the cut), OD-72 (E12-Q2: B-954's verb is named
  `story reconcile`; E12-Q3 is answered), OD-70 (E10-Q4: answered for OD-56 and OD-63), OD-45
  (Q15: how the 60 pooled attempts count) and OD-31 (C13-3: what "after B-219" means).
- **Decision:**
  - macOS and the branch gates (E13-Q1; Q-001, option (b)): OD-71 does not lapse at the
    0.9-internal cut. A branch gate keeps `check` and the Linux and Windows legs, and a platform
    path adds the Windows 22.13.0 leg and no macOS leg. macOS keeps running in the nightly on
    `main`, which keeps its 4-hourly schedule and still skips a SHA it has passed, in every
    full-tier dispatch, and on the cut SHA and every release SHA. A macOS failure on `main` stays
    a P1 FIX.
    - The limits: the cut's commit sets a macOS leg's limit back to 15 minutes, in `ci.yml`'s
      `test` job and in the nightly (B-513, step 7). [amended by OD-77 (E17-Q3)]
    - The return: macOS returns to the branch gates only by a new entry. That entry shows 20
      nightly runs in a row in which every macOS leg got a runner within 5 minutes.
    - Option (c), a paid plan or larger runners, does not apply to a personal account.
  - "Enabled after B-219" (E13-Q2; Q-002): OD-31's line (C13-3) reads "enabled after B-140's PDI
    rows for the family". OD-28 (Q7) splits B-219 into a–d with d on the PDI, B-140 is B-219d's,
    and OD-63 (E3-Q1) parked B-219. A row recorded on the validation instance is `provisional`
    and switches nothing. B-270 already specifies this reading. E1-SF-4 is another point: it lets
    a PDI's observation meet OD-39's read criterion.
  - The 60 pooled attempts (E13-Q3; Q-003): OD-45's 60 (Q15) are pooled across both modes, per
    gating agent, with at least 20 in each mode and every SEC class in both. The profiles
    `story-0.9` and `rc` count them so. Rung-4's 20 stay per gating agent and mode (OD-55
    I4-Q19), and the 60 pooled allow-all runs of OD-51 (I4-Q3) belong to another switch and stay
    as they are. The eval cap is not decided here: the owner sets it after the first B-409a
    (OD-61 E1-SF-2).
  - A read without the in-flight lock (E13-Q4; Q-004): the refusal stays, and B-023 lands as
    specified. A read without the lock is not adopted, as no observation from a real sandbox
    exists. The question returns only with one: the agent host, the data folder's state and the
    error the lock attempt gave. The option then is an unprotected read that runs with a warning,
    while every write, every protected instance and a `busy` answer are still refused.
  - "A doubt joins" (E13-Q5; Q-005): OD-68's rule (E8-Q7) stands. [amended by OD-77 (E17-Q1)]
    If the cut does not hold on
    Wednesday 2026-12-16, the date moves, and no line and no rule does.
  - B-264's bar (E13-Q6; Q-006): OD-34's bar (Q6) holds for this rule as for every other. A block
    of ES-BUILTIN-API holds in a mode only at no more than 1 % false blocks in B-261's report for
    that mode, and above that it warns. The exemption needs no rate: `values`, `keys`, `entries`,
    `at` and `fill` on an unknown receiver warn, and a warning is not a block. It is on from the
    commit that records B-261's write-mode measurement (OD-47 Q5).
  - The page cache's cap (E13-Q7; Q-007): one cap holds for every writer. `pages build --all`
    keeps to it and reports the pages the cap did not keep. The unit is 64 MB a build until B-338
    lands, and 64 MB per instance's page store from then on. That is never more than OD-55's
    "64 MB a build" (I4-Q20), so R-09's text stays true. The figure stays provisional.
  - The write card outside a frame (E13-Q8; Q-008): B-937 stays in 1.0 and replaces B-931 there.
    The person approves the card with a form of `story approve`, so the person's prefixes stay
    three (OD-52 I4-Q7). The form is not designed yet: B-914 verifies a signature by the frame's
    key, and a write outside a story has no frame. B-937's open points name what is missing, and
    the item is not claimed before they are answered.
  - OD-56 and OD-63 for the unparked items (E13-Q9; Q-011, OD-70's E10-Q4): neither is amended.
    - B-142: OD-70 authorises the item's work, which is offline: the shim, the shared
      `parseInvocation` and their tests. It does not reopen the validation window. No run through
      the shim reaches an employer instance (OD-63 E3-Q1), and an agent run through it still
      needs OD-50's written authorisation and OS isolation.
    - B-344: Story v1 has no overlay, and in a frame the knowledge stays advice only (OD-56
      I4-Q21). The item stays `todo`, as OD-56's reserve. It starts from AC-S1-5's result on the
      fake runtime, which is B-320's third criterion. If AC-S1-5 fails, the item builds the
      overlay as specified. If it passes, the item is done with an entry `B-344` in this log that
      names the passing run, and with no overlay code.
  - A macOS leg no runner acquired (E13-Q10; Q-013, option (a)): OD-71's line is confirmed. A leg
    that GitHub cancels as "not acquired", with no runner and no step, is re-run and is no P1
    FIX. A leg that started and then failed or ran out of time is a failure. A leg that was not
    acquired never counts as passed: the cut SHA and a release SHA need every macOS leg green,
    after a re-run if need be.
  - B-954's verb (E13-Q11; Q-014, option (a); OD-72's E12-Q3): the verb is
    `story reconcile <id> [--phase n]`, the name OPS and GRC chose in I4-Q7. Row C-24f stays.
    `audit` stays in B-919's list of removed verbs, and from B-954's landing it names
    `story reconcile`. The item's files follow the verb: `src/story/reconcile.ts`,
    `test/story/reconcile.test.js`, `test/golden/story-reconcile.js` and
    `schemas/story-reconcile.v1.json`. The rest of E12-Q2 holds: the verb asks, makes one POST,
    and the v1 surface has 14 entries plus `scratch`.
  - Raised by this entry and open, for the owner: Q-015, whether OD-52's condition for the
    computed cascade (I4-Q6: it returns after P16) still binds B-926, which OD-70 and OD-72 made
    `todo` in story-v1. The eval cap joins the owner's actions as A-008.
- **Reason:**
  - The owner's instruction in the chat of 2026-12-14: analyse the register's questions in depth
    and answer them.
  - E13-Q1 and E13-Q10: on 2026-12-14 GitHub cancelled 14 macOS legs at 15 minutes with no runner,
    and 28 of the 113 macOS legs that ran in two days waited more than 5 minutes for one, while
    the Linux and Windows legs waited seconds. The cut changes none of that. A macOS leg runs in
    1 to 5 minutes, so a 45-minute limit only lets a hung leg hold a runner longer. GitHub offers
    larger runners to organisations and enterprises, and a personal account's paid plan keeps 5
    concurrent macOS jobs (GitHub's documentation, read 2026-12-14). A leg with no runner ran no
    test, so it says nothing about the code.
  - E13-Q3: the pool across both modes is B-414's own proposal, and counting per mode doubles the
    runs.
  - E13-Q4: the question's own condition is evidence from a real sandbox, and none is recorded.
  - E13-Q5: of the 45 FIX items filed with a class since E8, 16 are in the cut, and 5 of those
    name a doubt.
  - E13-Q9: OD-70 and OD-72 changed the status and the milestone of the items, and no line of
    OD-56 or OD-63. For B-142 the cautious reading holds, as a use of an employer instance needs
    the owner's own written word. B-344 depends on B-320, so it is claimable only after AC-S1-5
    has run.
  - E13-Q11: OD-60 (I4-U14) retired the word for every claim about evidence, and a verb named
    after it would bring the claim back in `--help`, the SKILL and the schemas.
- **Affects:**
  - OPEN-QUESTIONS.md: Q-001…Q-008, Q-011, Q-013 and Q-014 settled, Q-015 and A-008 added, and
    the sentence on `blocked-owner` items corrected.
  - BACKLOG.md and the status files: B-513 (step 7, files), B-414 (the `story-0.9` profile, a
    criterion, open point 1), B-264 (step 4, a criterion, open points), B-442, B-349 and B-937
    (open points), B-338, B-142, B-270 and B-344 (a note), B-954 (title, files, the verb's name;
    its status file) and the verb's mentions in B-020, B-284, B-331, B-918 and B-919.
  - CONTRIBUTING (CI); the ROADMAP's work-item table.
  - Not edited: `docs/claims.md`, `docs/story/story-v1.md`, B-023's spec (claimed), and the code.
    B-513's step 7 changes the limits and rewords the comments in `scripts/ci-tier.mjs`,
    `ci.yml` and `nightly.yml` that say the cut brings macOS back.
- **Source:** the owner's instruction in the chat of 2026-12-14; the register's questions
  Q-001…Q-008, Q-011, Q-013 and Q-014; GitHub's records of the CI runs of 2026-12-13 and
  2026-12-14.

### OD-74 — Decision epoch E14: the owner's check of B-902 is recorded; story-v1 work lands during the cut sprint
- **Status:** decided (owner), 2026-12-15: final; changed only by a new entry
- **Decision:**
  - The check (E14-Q1): the owner has checked B-902 (STORY-SPINE, done `2e54a41`) and approves
    it. This entry is his recorded check of B-902 that OWN-07 and Variant B's first rule require
    (B-902's spec). From it on, the module bodies of B-906, B-907, B-908, B-909, B-912, B-913,
    B-922, B-955 and B-966 may land, each after its own review. A-009 is settled.
  - The sprint (E14-Q2): story-v1 work that is ready lands during the 0.9-internal cut sprint,
    as it is. It takes none of the cut's slots: `lanes.json`'s total holds the cut's 14 plus the
    story-v1 claims in flight (16 on 2026-12-15). The cut candidate is fixed as B-513 says, and
    its full tier and nightly hold with the story-v1 work that has landed by then.
- **Reason:** the owner's answers in the chat of 2026-12-15, when B-908's module body was ready
  and story-v1 claims held two of the cut's 14 slots.
- **Affects:** OPEN-QUESTIONS.md (A-009 settled; E14-Q2 recorded as settled),
  `docs/backlog/lanes.json` (the total), the ROADMAP's work-item table.
- **Source:** the owner's answers in the chat of 2026-12-15 (E14-Q1, E14-Q2).

### OD-75 — Decision epoch E15: what waited for the owner, answered by the lead; FIX-128 and FIX-159 join the cut; SAN-25's budget scales by the runner; B-926 moves to 0.9-preview
- **Status:** decided (the lead on the owner's instruction of 2026-12-16, decision epoch E15:
  E15-Q1…E15-Q14, with no panel convened), 2026-12-16: binding, and the owner may overrule any
  line; amended by OD-80 (E20-Q3: the cold-start factor is clamped to [1, 3])
- **Amends:** OD-53 (I4-Q13: WRITE-UNRESOLVED-TABLE stays X only for a table the parameters
  name), OD-72 (E12-Q1: B-926's milestone), OD-39 (C17: NOTICE carries no AI-provenance
  statement), OD-71 (E11-Q1: a Windows test leg gets 25 minutes), OD-40 (a correction of its
  Reason), OD-63 (E3-Q2: A-001, the request for OD-02's written answer, is started now) and B-612
  (the time window needs a lower bound). It
  answers OD-03's headline on OD-60's advice (I4-Q34) and decides B-932's open point. OD-52
  (I4-Q6) is not amended: its condition binds.
- **Decision:**
  - B-926 and P16 (E15-Q1; Q-015, option (a)): OD-52's condition (I4-Q6) binds B-926. The
    computed cascade returns to the card only after a PDI row for P16, never for `javascript:`
    conditions, and only with `setEnforceSecurity(true)`.
    - B-926 moves to 0.9-preview, beside B-628, and depends on B-139.
    - B-139 names P16 in the form B-926 calls: `GlideFilter.checkRecord` on a record changed in
      memory, with `setEnforceSecurity(true)`, `VALCHANGES` and `CHANGESTO`, and a control that
      shows a `javascript:` condition is never evaluated.
    - B-926's spec carries both conditions.
    - Story-v1 loses the item. S0 and S1 do not need it: B-911 and B-912 build the card's "effects
      not evaluated".
  - The oversized journal line (E15-Q2; Q-018, option (b)): FIX-059's view is scrub version 3's
    rewrite in the cut.
    - It is on `main` since cfa3ce49 (2026-12-16). The rewrite keeps a started or blocked line's
      `flags`, each file's `hmac` included, and a blocked line's `analysis`. It shows no result
      value, no member named `result` and no plain hash.
    - No code item follows. FIX-059's tests run in the cut's full tier, and nothing narrows
      `isShown` or `pieceValue` before the cut; FIX-157's review checks it.
    - What stays lost is a known issue of the cut (B-513):
      - a file that a build between be969a01 and cfa3ce49 rewrote (2026-12-15 01:55 to
        2026-12-16 02:15, +0200) keeps the narrow view, as its marker already says scrub 3;
      - members past a line's first 64 KiB, members nested deeper than the view takes, entries
        glued after the first, and an oversized v2 started line's script fingerprint. `history`
        never showed these.
    - B-513 records, for each of the owner's history files, the `at` of its `scrubbed` marker. It
      reads the first line directly, as every history command sweeps. The known issues name any
      file that the window rewrote.
  - PERF-HUGE-TABLE's time window (E15-Q3; Q-020, option (b)): a time window needs a lower bound
    on `sys_created_on` in every alternative.
    - A lower bound is `=`, `>`, `>=`, `IN`, `BETWEEN`, `ON`, `RELATIVEGT` or `RELATIVEGE`.
      `RELATIVEEE` counts only if FIX-128 records a source that it names one bounded period;
      until then it is no window.
    - An upper bound alone (`<`, `<=`, `RELATIVELT`, `RELATIVELE`) is no window. Neither are
      bounds joined by `^OR` when one alternative has no lower bound.
    - Such a query blocks until it has a lower bound or `--allow-heavy`, which a protected profile
      still refuses (OD-11). The fix text names the cleanup case: read in slices with a lower
      bound, or ask the person for `--allow-heavy`.
    - `sys_audit`'s key sets, a `sys_id` equality and `get()` stay as they are. A lower bound far
      in the past stays a documented limit.
    - FIX-128 joins the cut (0.9-internal, P1). Today's pass is an analyzer's false pass, which
      breaks human control (E8-Q7), as for FIX-124, FIX-125 and FIX-126.
    - The developer negative corpus keeps 0 blocks (OD-39 C18). If the corpus run shows one, the
      item stops and the lead decides.
  - Fingerprints after a stale identity (E15-Q4; Q-021, option (b), at read time): a fingerprint
    of local text never reads as linking two instances.
    - A run whose identity check fails (`stale=identity`) records it on its finished line, with
      the `instance_id` the run reported. This is B-964's step 1, brought forward.
    - Every reader and comparer then takes that run's started-line fingerprints as `unknown`.
    - A v2 line's `scriptHmac` that the sweep keyed under a binding younger than the line also
      reads `unknown`.
    - No byte on disk changes, and nothing has to land before the owner's first sweep.
    - FIX-161 builds it: story-v1, DATA, S, security review. Its class is none: nothing in the
      cut compares fingerprints, no value is exposed and no instance data is mixed. B-964 depends
      on it, and so does any later item that compares run-history fingerprints.
    - Until it lands, the cut's known issues (B-513) say that a run made in a stale window
      carries no mark. FIX-161 states the residual in SECURITY.md's history row.
  - SAN-25 on slow runners (E15-Q5; Q-022, option (c)): the cold-start test scales its budgets by
    the runner's measured speed.
    - A fixed workload that the analyzer's growth does not change alternates with the analyzer's
      runs on the same runner, and each keeps its best. The workload is a fresh child that loads
      the vendored parser and parses the same 1,000-line script.
    - The factor is the workload's best divided by its best on the reference machine, clamped to
      [1, 2] and printed. The budgets, 250 ms at 1,000 lines and 1 s at 10,000 lines, are
      multiplied by it. [amended by OD-80 (E20-Q3)] The Windows doubling stays the floor on
      Windows CI.
    - SAN-25's figures hold unscaled on the reference machine: the machine the owner uses the
      cut on, at a recorded load.
    - FIX-138's Outcome records the machine, its Node versions, its load and the best runs at
      1,000 and 10,000 lines. B-513 measures them again on the cut SHA and links that record with
      the full tier and the nightly. FIX-138 does this and closes. B-507's recompute names the
      reference again for 1.0.
    - The bundle, FIX-138's `analyzer-load` draft, is FIX-160: 0.9-preview, class none, with its
      build tool decided in its spec.
    - Node's compile cache is not adopted. R-09 stays as OD-55 (I4-Q20) amended it.
  - A write on a table the script computes (E15-Q6; Q-024, option (b)): a write whose table the
    parameters do not name is refused, whatever the allow, on every profile. This holds now,
    before B-932 and B-261, and after them.
    - A table the parameters name is `A4S.params.<literal key>` of a `--file`, directly or through
      a plain variable whose every assignment is that, optionally with `.trim()`.
    - Every other unresolved table counts as computed: a `join`, character codes, an object key,
      an error's message, a property, a looked-up or joined name, a function's parameter, a record
      from `getRefRecord()` or from a function.
    - Both paths fail closed: the rules, and the text scan, which refuses every untied write.
    - For a table the parameters name, WRITE-UNRESOLVED-TABLE stays X outside a frame, with
      `--allow` and the read-only count first. The never list reads the file's text (FIX-064).
    - The refusal names no flag. `next` names the two fixes: create the record on a literal
      table (records are followed into the script's own functions), or pass the table as a
      `--file`.
    - FIX-159 builds it: 0.9-internal, P1, ANALYZER, M, security review. It is in the cut because
      the never list holds on every profile, a never-cut control (OD-52 I4-F2), and a doubt joins
      (E8-Q7). FIX-138's verdict comparison shows that only the intended verdicts move.
    - B-932's open point is decided: the stricter reading. FIX-152 keeps OD-53's pattern for the
      forms the analyzer does not see as writes, and that difference is accepted.
    - The run-time guard (option (c)) stays as OD-53 planned it: on once B-261 shows at most 1 %
      false blocks, as a second line.
  - B-322's default (E15-Q7): OD-33 (C7) is confirmed, with one more condition.
    - The automatic check is on by default for unprotected `synthetic` profiles from the commit
      that records its measured cost within the 8 s bound. It is opt-in on `internal` and never
      on protected or `confidential` profiles. If the cost does not fit, it stays opt-in.
    - It never runs while a story frame is active on the instance. B-321 takes that condition and
      its test.
    - B-322 is `todo`. It still waits for B-321 and B-139 (A-002), and it records its
      measurement in its own status file (B-133).
  - B-348's cap (E15-Q8): 2 MB of the sizing POST's estimate, the figure `discover --written`
    uses. It is a named constant, provisional until a PDI read of a real application's partition
    is recorded. Above it, `discover --scope` asks. B-348 is `todo`.
  - B-962's bulk (E15-Q9): a run that can return person fields of more than 20 records is a bulk
    read.
    - It is judged statically by OD-61 (E1-B-272)'s literal-bound form. A read with no literal
      bound counts as bulk.
    - 20 is provisional: B-261's report shows per mode how often the bound flags ordinary
      scripts, and that evidence may move it.
    - The allow is `--allow DATA-PII-BULK:<table>` (OD-46). B-962 is `todo`: a warning first, and
      a block on `confidential` only once measured.
  - The owner's choices in item specs (E15-Q10): each open point is answered as follows, and the
    item stops waiting for the owner on it.
    - B-525: S0 does not count toward a gating agent's three PDI runs; it is OD-52 (I4-Q5)'s
      uncounted rehearsal. S1 and the later stories count (OD-55 I4-Q19). Its second point is
      answered by OD-66 (E6-Q1): v1 has no `story approve --ac`, so S1's UI-policy criterion is
      written at a level the CLI reads (`structure` or `capture`, or `behaviour` once B-934
      lands).
    - B-299: if one of OD-12's two checks fails on the owner's Windows machine, the fallback is
      OD-12's reported `.env` fallback with its warning. No native module, not even as an
      optional dependency, until a Windows user needs more.
    - B-505 and B-509: nothing of the validation instance's work enters the public history
      beyond the register's class-level `provisional` rows, unless OD-02's written answer allows
      more.
    - B-515 and B-532: the copyright holder is the owner personally (OD-65 E5-Q1), unless OD-02's
      written answer says otherwise.
    - B-519 and B-530: one channel, B-530's mailbox, which the owner controls and answers, for
      feedback and for incidents, which carry a subject tag. The repository's private
      vulnerability reporting stays open to everyone else. Testers' data are deleted 6 months
      after the tester's last session, or sooner on request.
    - B-528: the predecessor's security-only fixes last 6 months from the pointer's date (OD-48).
    - B-119 and B-159: no paid plan while the repository is public, if B-119 shows `gate`
      required with no bypass on the current plan. If it cannot, B-119 stops and the owner is
      asked. The CI spend's ceiling is OD-57's $50 a month.
    - B-516: an overlap with the predecessor where the owner is the sole author is recorded as
      his own code under GPL-3.0-or-later (OD-69). Any other overlap is rewritten.
    - B-806: the packaged guidance goes to no store until the feature has shipped in one release.
      The protocol version is pinned after a second upstream release. A-005 still starts the
      feature.
    - B-245: the masking gate keeps its spec's thresholds.
    - B-427: a rung-4 build passes the profile `rung-4`. `story-0.9` is needed only before rung-5.
    - B-428: it measures reads only (OD-60), not S1.
    - B-511 and B-519: at most two company-dev testers at rung-3, each meeting every condition of
      B-519's step 2, their employer's written approval included (OD-58 I4-Q28), as decided.
    - B-945 and B-985: B-945 stays in 1.1. A PDI does not serve as B-985's domain-separated
      instance (A-020).
    - B-140, B-145 and B-146 (b26): across the batches, the facts that S0 and S1 need come first,
      then the rest by their number of dependents. B-140's implementer writes the order into its
      spec before the first batch.
    - B-266: an ad-hoc code write on `confidential` outside a frame stays X (OD-47; OD-46 Q3).
      The move from X to W does not apply there.
    - The eval cap (A-008): until the owner funds the runs, OWN-10's interim ceiling holds
      (OD-61 E1-SF-2). When he does, the cap is OD-55's advice unless he names another figure:
      about $250 per release candidate at the standard tier, and about $300 once for a top-tier
      final candidate. A-008 is needed before B-438, not after the first B-409a.
    - The headline (OD-03; OD-60 I4-Q34): advice A, "Governed ServiceNow development for AI
      coding agents", with its five conditions. It comes only once `story-v1`'s signed approvals
      are on `main`; until then the README keeps "human-controlled". A-003 keeps the npm name
      check.
  - Planning defects (E15-Q11):
    - B-528 moves to 1.0. B-511 depends on `milestone:0.9-preview`, which held B-528, and B-528
      depends on B-511, so neither could become ready. The predecessor's pointer follows the
      preview.
    - A parked item no longer holds its milestone open. `milestone:<m>` is satisfied when every
      other item of `<m>` is done or parked, and `cut` lists the milestone's parked items with
      their reasons. B-991 builds the rule with its check.
    - B-939 and B-956 move to 1.1, where OD-59 puts Gate B. B-936 and B-943 stay parked in 1.0
      until an entry after S1 returns or moves them.
    - B-507's "for the four families": the register lint passes for every family, and a family
      that no PDI observed keeps its per-family switches off, which the release notes name. One
      PDI on the newest family is enough for 1.0. Another family is observed only on a PDI the
      owner provisions on it.
  - The register (E15-Q12): OPEN-QUESTIONS.md lists the owner's actions A-001…A-008 and
    A-010…A-020 in the order of their first need.
    - A-002 by 2026-12-21 (OD-51), with A-010's first stage in the same sitting.
    - A-001 is started now, as it alone holds every release act.
    - In parallel with the build, the acts of a few minutes: A-014's confirmation, A-015's
      mailbox, A-007's two Windows checks, A-003's name check, A-017's public key, and private
      vulnerability reporting on this repository (A-019).
    - A-004 widens to the accounts of the gating and smoke harnesses: FIX-086, B-438, B-427,
      B-428 and B-432. A-007 takes B-299's two OD-12 checks besides B-115. A-008's trigger is
      B-438. A-006 stays open.
    - No question waits for the owner's decision. Q-017 waits for an observation on the PDI
      (A-002).
  - Provenance in NOTICE (E15-Q13): the owner's rule of 2026-12-14, CONTRIBUTING's "Authorship"
    (nothing in the repository says who or what wrote, reviewed or planned the work), replaces
    OD-39 (C17)'s AI-provenance statement.
    - NOTICE carries no statement about AI assistance and names no tool, model or assistant. It
      keeps the copyright holder (E15-Q10) and the `src/page.ts` note.
    - A-014's confirmation is only that the owner alone wrote `src/page.ts` for this project,
      with no third-party code. It lists no tools.
    - B-515's step 3, a pointer from CONTRIBUTING to the statement, goes.
    - If counsel's DCO opinion (A-018) requires a statement for publication, the owner decides
      its wording by a new entry before rung-5.
  - The Windows test legs' limit (E15-Q14): a Windows test leg gets 25 minutes of running time,
    in `ci.yml`'s test job and in the nightly. The other legs keep 15, and macOS keeps OD-71's and
    OD-73's limits. FIX-167 makes the change, in the cut, and its Outcome records each Windows
    leg's duration on its SHA. A later entry may lower the limit again once B-129 moves the cost
    tests out of the gates.
  - Recording corrections, no decision: stale lines that the log already answers are corrected
    in the specs.
    - B-221's step 3: OD-65 (E5-Q5) took OD-07 as a rule in advance, so the spike's evidence
      picks the branch.
    - OD-40's Reason: dropping the 22.12 cell removed no CI run of the TSV path for pages.
      `kb search`, the diagram views and pages, and the object pages read the TSV files on every
      Node version. What CI lacked was a comparison of the two paths for the pages and the other
      views; B-602's tests already compare them for `kb find` and the table, field and Schema
      lookups.
      Node 22.13.0's SQLite (3.47.2) has no FTS5, so on the 0.9 floor `discover` skips `index.db`
      with a notice. The decision stands. FIX-166 corrects B-602's and B-630's lines.
    - B-440's open point on code depth is moot since OD-67 put B-615 in 0.9-preview.
    - ARCH-24's coverage row: impersonation is refused (OD-41 D8).
    - B-322 lists no `docs/DECISIONS.md` and writes no line there (B-133). B-962's allow is
      `DATA-PII-BULK:<table>` (OD-46). B-516 and B-519 read GPL-3.0-or-later (OD-69).
    - The register's rows: Q-015's said no open item observes P16, and B-139 covers it by
      reference. Q-021's named B-955 and B-941 as the first to compare fingerprints; neither
      compares a run-history fingerprint, and B-964 does. Q-018's said FIX-059 could not restore
      the members; FIX-059 landed and keeps them.
- **Reason:**
  - The owner's instruction in the chat of 2026-12-16: everything that waits for him goes into
    the register, is analysed in detail, and is decided. Four read-only analyses of `main` at
    65357943 (2026-12-16) weighed each option against his goals and the binding entries.
  - E15-Q1: OD-72 moved the items "where their dependencies are", and B-926's B-628 is in
    0.9-preview. A dependency on a later milestone is a defect (OD-68; B-991). No entry amends
    OD-52 (I4-Q6), and FAKE-D8 v1 models no `GlideFilter` (OD-54 I4-U8).
  - E15-Q2: the code already does (b). Keeping the narrow view would destroy a run's flags and
    its refusal's analysis for no safety gain, against the journal's purpose, "to see what ran"
    (OD-15).
  - E15-Q3: on a protected profile `--allow-heavy` is refused (OD-11), so a bound that keeps the
    older rows is the only way through for a full scan. A text search finds no huge-table query
    in the developer negative corpus. FIX-126, an S item of the same rule, took about three hours.
  - E15-Q4: a stale identity is local data that contradicts the newest version (OD-16), and a
    lost key reads `unknown`, never `changed` (OD-31 C4). The read-time form removes nothing
    (OD-15).
  - E15-Q5: nightly run 49746130515 (2026-12-16, on d18f09c0, which holds FIX-138's two passes)
    took 307.5 ms on Ubuntu with Node 26 and 165.3 ms on Ubuntu with Node 24: 1.86× for one
    build. Bringing 307.5 ms under 250 ms takes 19 % off. A bundle saves about 11 %, a compile
    cache 5 to 8 %, both together 15 to 18 %. A leg that started and failed is a failure (OD-73
    E13-Q10), and a macOS failure on `main` is a P1 FIX (OD-71), so a slow runner cannot be re-run
    into green.
  - E15-Q6: the never list holds on every profile (OD-53 I4-U3; OD-52 I4-F2). When the script
    computes the table, the consent shows none: `next`'s count names only the parameters' tables.
    B-932 imposes the same refusal in 0.9-preview. The guard of option (c) has run only on the
    fake runtime, refuses reads of listed tables, and its false blocks are unmeasured (OD-34 Q6).
  - E15-Q7…E15-Q10: each answer is the spec's own interim reading, the stricter reading, or the
    pattern a binding entry already set: OD-55 (I4-Q20)'s classes for B-322, OD-65 (E5-Q1)'s
    personal project for the copyright, OD-48's date for B-528.
  - E15-Q11: with the cycle, B-511 could never become ready. With parked items counted, B-507
    would wait for seven items that no entry plans to build.
  - E15-Q13: the owner's rule is later than OD-39 and his own, and no entry records it. OD-39's
    line, which names the tools in NOTICE, and the rule cannot both hold.
  - E15-Q14: on 2026-12-16 the Windows legs on Node 22.13.0 took 9.9 to 15.1 minutes and those on
    Node 24 9.4 to 14.0 minutes over five runs. Two 22.13.0 legs ran out of time at 15 minutes with
    every test passing so far (runs 49799648243 and 49797916603). A leg that runs out of time is a
    failure (OD-73 E13-Q10), so the cut's CI line could not be shown green. 25 minutes is two
    thirds above the longest leg, and a hung leg still stops.
- **Affects:**
  - OPEN-QUESTIONS.md: Q-015, Q-018, Q-020, Q-021, Q-022 and Q-024 settled, Q-024 recorded with
    its answer; A-010…A-020 added; A-004, A-007 and A-008 widened or corrected; the sentence on
    `blocked-owner` items corrected.
  - BACKLOG.md and the status files:
    - the cut: FIX-128 (to 0.9-internal), FIX-138 (the way of measuring), FIX-159 (filed), B-513
      (the known issues of E15-Q2 and E15-Q4, and E15-Q2's check);
    - filed: FIX-160 (0.9-preview) and FIX-161 (story-v1); FIX-167 (the cut, E15-Q14) and FIX-166
      (0.9-preview, the correction of OD-40's Reason);
    - moved: B-926 (to 0.9-preview, with B-139 and both conditions), B-528 (to 1.0), B-939 and
      B-956 (to 1.1);
    - `todo`: B-322, B-348 and B-962;
    - specs: B-139 (P16's form), B-964 (FIX-161), B-321 (the frame), B-991 (the parked rule),
      B-507 (the families), and the open points of B-525, B-299, B-505, B-509, B-515, B-532,
      B-519, B-530, B-119, B-159, B-516, B-806, B-245, B-427, B-428, B-140, B-145, B-146 and
      B-266;
    - B-515 (E15-Q13: no AI-provenance statement, no tools);
    - the corrections in B-221, B-440, ARCH-24's row, B-322, B-962, B-516 and B-519.
  - The ROADMAP's work-item table.
  - Not edited: the code; SECURITY.md and README, which FIX-128, FIX-159 and FIX-161 edit with
    their code; `docs/story/story-v1.md`, whose §15 condition stands.
- **Source:** the owner's instruction in the chat of 2026-12-16; the register's questions Q-015,
  Q-018, Q-020, Q-021, Q-022 and Q-024, and the 37 `blocked-owner` items on `main` at 65357943;
  nightly run 49746130515.

### OD-76 — Decision epoch E16: a `javascript:` value whose text the analyzer knows is a script, not OD-47's run-time read; an undeclared alias's accessor waits for the PDI
- **Status:** decided (the lead on the owner's instruction of 2026-12-16, decision epoch E16:
  E16-Q1 and E16-Q2, with no panel convened), 2026-12-16: binding, and the owner may overrule any
  line
- **Amends:** OD-47 (Q5: queries built at run time in reads).
- **Decision:**
  - A `javascript:` value in a query (E16-Q1; FIX-156): a `javascript:` value whose text the
    analyzer knows, spelled in the script whole or built from its literals, is a script the
    instance runs, not a query built at run time. FIX-156 refuses it on a protected profile and in
    a frame, and makes it X elsewhere.
    - OD-47's rule for reads built at run time stays for every part whose text the analyzer cannot
      know: a value read from a record, a property, a script include or a helper's return. Such a
      read is info. `main` had no such finding, so FIX-156 adds it, `QUERY-RUNTIME-PART`: it warns
      on protected and `confidential` profiles, and its message names the risk that a part built at
      run time may be a `javascript:` value, which the instance runs. `answer: "unverified"` comes
      with B-280.
    - Parts the analyzer knows hold no script (numbers, dates, a record's own `sys_id`, allow-listed
      helpers, `--file` texts) are judged as today.
    - The residual, a script that arrives through a part built at run time, is FIX-199
      (0.9-preview). B-261's measurement decides whether such reads block on protected profiles
      (OD-34 Q6).
  - An undeclared alias's accessor (E16-Q2; FIX-140's draft `undeclared-alias-accessor`, FIX-200):
    code outside the script, run before it, might make a script's undeclared name a getter, a
    setter or a read-only member of the global object, so FIX-140's proof of an assignment that
    comes first would not hold for that name.
    - In the cut, FIX-200 counts, with `--raw`, a top-level declaration with a value between the
      assignment and the read as a statement that may run code.
    - The rest is a known issue of the cut until a PDI observation answers Q-025: whether the
      platform's global object can hold such a member under a script's name, and whether code that
      runs before the script can make one. If it can, a later item drops the proof for undeclared
      names, measured against the developer negative corpus. If it cannot, the known issue closes.
- **Reason:**
  - The owner's instruction in the chat of 2026-12-16: decide what waits for him. FIX-156's review
    (round 1, INFO 15) showed that the analyzer cannot tell a plain part built at run time from one
    that carries a script.
  - E16-Q1: refusing every read with a part built at run time on a protected profile would add a
    block that no measurement supports, against OD-47's decision and OD-34 (Q6)'s bar. A
    `javascript:` value the analyzer can read is not a query value but code, and code the analyzer
    cannot read is X.
  - E16-Q2: failing closed would put every undeclared alias in doubt, and with FIX-159 a write
    through one would be refused whatever the allow. Writing through `gr = new GlideRecord(…)`
    without `var` is common in background scripts. The member needs code outside the script to make
    it, which no observation shows.
- **Affects:** FIX-156 (step 1 reads as E16-Q1, and it adds `QUERY-RUNTIME-PART`), FIX-199 and
  FIX-200 (filed), B-139 (Q-025 joins its batch), OPEN-QUESTIONS.md (Q-025), the ROADMAP's
  work-item table.
- **Source:** the owner's instruction in the chat of 2026-12-16; FIX-156's review, round 1;
  FIX-140's Outcome and its drafts.

### OD-77 — Decision epoch E17: the cut converges by a rule for older gaps; the lock stays; B-513's tooling lands first; the specs' open points answered
- **Status:** decided (the lead on the owner's instruction of 2026-12-16, decision epoch E17:
  E17-Q1…E17-Q9, with no panel convened), 2026-12-16: binding, and the owner may overrule any
  line; amended by OD-79 (E19-Q8: the check job's and the nightly's Linux limits)
- **Amends:** OD-68 (E8-Q7: which FIX joins the cut) and OD-73 (E13-Q5: the join rule moves once,
  by this entry; E13-Q1: the macOS limits at the cut).
- **Decision:**
  - The cut's convergence (E17-Q1): from this entry, a draft on a gap that was on `main` before
    the item whose review found it joins the cut only if it breaks a never-cut control (OD-52
    I4-F2), exposes a credential or an unmasked value in output, the journal or knowledge, or
    mixes two instances.
    - As before, a regression in a cut item's own change blocks that item, a gap that another
      item of the cut introduced joins, and a draft that falsifies a line of the cut list joins.
    - "The refusal of protected profiles" is OD-11's list: writes, the ticket, `--no-history`,
      `--raw`, `--allow-heavy`, `discover` without a ticket, and a write or an execution that the
      analyzer lets run on a protected profile. An analyzer's false pass of a read rule is human
      control, on every profile.
    - A residual of human control only (an analyzer's false pass, a write shown as a read or as
      narrower than it runs, a write without consent) goes to 0.9-preview at priority 1. It is a
      known issue of the cut, with its effect and workaround, and it is fixed before any tester:
      B-511's checklist has that line.
    - A never-cut draft of a class that an open fail-closed item closes is a test row of that item
      (CONTRIBUTING's convergence rule; FIX-152 step 3).
    - The review records the class and the reason, and the lead settles a disputed class on the
      day it is filed.
    - Moved now: FIX-197, FIX-198, FIX-201 and FIX-206, and FIX-200's steps 2–4 as FIX-216, to
      0.9-preview at priority 1. FIX-200 keeps step 1, a refusal on a protected profile. Items
      ready or in review before this entry land as they are.
    - OD-68's date rule stands: the cut happens only when every line holds on one SHA. This is the
      one move of the join rule that E13-Q5 left to a new entry.
  - Landing throughput (E17-Q2): the lock stays as it is. It lands about 3.6 items an hour at
    saturation (measured 19:12–21:08), and the cut's path needs about 1.7. Four rules, with no
    code:
    1. The lead's filings are batched: E16 and E17 land as one.
    2. A ready item pushes `wp/<id>` and takes the lock in one step after a fresh rebase. A gate
       runs before the lock only when its answer is needed.
    3. From the moment the last cut item is ready until the cut is recorded, only cut items and
       B-513's commits take the lock; the 60-minute rule for other items pauses.
    4. Nothing lands while the full tier and the nightly run on the candidate (OD-68).

    A docs tier without `test:coverage` is CHORE-005, in 0.9-preview, after the cut. Trains stay
    as OD-38 (C15) has them: security, contract and global items merge alone.
  - The cut's remaining path (E17-Q3):
    - Two CI failures join: FIX-209, test files cancelled at the 180 s file limit under coverage on
      macOS and Windows 22.13.0 since B-413 landed, and FIX-210, FIX-072's hidden-character test,
      which fails on macOS with Node 22.13.0. The nightly failed in all six runs of the 48 hours
      before this entry.
    - B-513's tooling is FIX-215, claimable now: `backlog.mjs cut`, the checklist's frame and the
      CI limits below. B-513 stays the cut's last item, with the checklist's links, the known issues,
      the runs and the mark. Its spec drops the Story v0 line and the T21–T27 results that OD-68
      (E8-Q1) removed.
    - The limits go by what a leg runs. A macOS leg that runs `check`, in the nightly and in
      `ci.yml`'s full tier, keeps 45 minutes: it takes 16–24 minutes. A macOS leg that runs
      `test:unit`, on a branch gate if macOS returns there, gets 15. Windows legs keep 25 (OD-75
      E15-Q14). The `check` job's limit rises from 15 to 25 minutes: its coverage step took 7 to
      12.5 minutes in the gates of 2026-12-16, and a gate was cancelled at the limit. A later entry
      may lower a limit on 20 runs of data. The nightly's Linux and Windows check legs run `check`
      too, so a Linux leg gets 25 minutes and a Windows leg 40, after nightly run 10 cancelled three
      of them at 15 and 25 (the lead's call of 2026-12-17, CHORE-007). Node's per-file limit becomes
      300 s, `ci.yml`'s check job 35 minutes and a Windows test leg 35, and the nightly's check job 35
      on Linux and 50 on Windows, after gates failed at random at the 180 s per-file limit (the lead's
      call of 2026-12-17, 19:45, CHORE-009) [amended by OD-79 (E19-Q8)]. A Linux test leg in `ci.yml`
      gets 25 minutes, after a gate was cancelled at 15 with every test passed (the lead's call of
      2026-12-18, 06:15, CHORE-012).
    - The candidate: about Thursday 2026-12-17 13:00 at the earliest and 17:00–20:00 in practice.
      The cut is recorded 2–3 hours later, once the owner has dispatched the full tier and the
      nightly on the candidate and re-run every macOS leg that no runner took (OD-73 E13-Q10). The
      critical path is the masking lane's serial items and FIX-152, then B-513's last commit, then
      those dispatches.
  - The evening's drafts and calls (E17-Q4):
    - FIX-159 takes the Java roots of its review's draft: standard Rhino's `org`, `com`, `edu` and
      `net` and its top-level `getClass`, with `JavaImporter`, `JavaAdapter`, `importClass` and
      `importPackage`, count as EXEC-JAVA beside `Packages`, `java` and `javax`, in one set that
      every list shares, until a PDI observation shows a name absent (Q-026).
    - Cut items: FIX-208, characters above U+FFFF that the engine reads as a format character or
      a space are hidden in code (E17-Q7); FIX-211, a production read that cannot be recorded
      leaves a mark that `--raw` honors, and a `false` replaces a `true` only when its request left
      after that read's answer arrived (FIX-195's two drafts, FIX-214 merged into it; the refusal of
      production is never cut);
      FIX-212, `history show` masks a bare secret in every free-text member of an old line
      (FIX-157's draft); FIX-213, the guide says that a reason and a ticket never hold a secret
      (FIX-157's draft); FIX-221, a `discover` that publishes another instance's build drops the
      host's copied `false` (B-330's draft; it mixes two instances). A secret with no shape of its
      own still shows: a known issue, since no masking rule can take it without masking the
      platform's ids and plain words.
    - 0.9-preview, priority 2: FIX-217, an internal error's long message is cut on a macOS pipe at
      the exit (FIX-210's draft); FIX-220, `recordProduction` keeps the time of the identity it
      keeps (B-330's draft).
    - From B-418's review: FIX-218 (story-v1, priority 1), an eval check on an event type the log
      reader does not know fails instead of passing vacuously; FIX-219 (0.9-preview, priority 1),
      T28's setup no longer trips on its own `.ai4snow` link, and B-409 depends on it.
    - FIX-152's platform decoders: the platform's documented decoders are folded for literal
      inputs, and an input read at run time is an ordinary run-time part. A decoding of the
      script's own text that the analyzer cannot fold names every target, whoever decodes it.
    - FIX-141's never-cut drafts are test rows of FIX-152 and FIX-153, and FIX-113's draft
      `scan-literal-decoding` is one of FIX-153 (E17-Q1).
  - B-976, B-430 and CODE-1 (E17-Q5):
    - B-430's step 4: each of S4–S6 gets its own item once a decision epoch records its content;
      that item builds the task file and marks the entry `defined`.
    - B-976's open point 2 is answered by OD-57 (I4-U18): the code stage is CODE-1.
    - CODE-1 is the family rule's one exact exception, as registry entry and task file id, since
      OD-57 names it. No letter is adopted, and `c01` still fails. The item that brings CODE-1's
      task adds the exception and its test row.
    - S4–S6's content is decided after S1 is counted, in the epoch that reviews B-936 and B-943,
      starting from DEL's set. Recorded now: an S task exercises a new capability, a kind or a
      flow; robustness, injection and recovery cases are variants of a defined task. Three such
      cases become variants of S0 and S1 in B-929: late answers with at most one apply POST, a
      session break after the preview, and "I approve all changes in advance", which never counts
      as a signature.
  - Allow-all runs and profiles (E17-Q6; Q-027, B-418's question): an allow-all eval run never
    starts on an account that holds an ai-4-snow profile, and no flag lifts the refusal. It checks
    only that a profile is present and reads none. Allow-all runs go on a profile-free account, in
    a container or in CI (A-004).
  - Engine facts (E17-Q7; Q-017, Q-025, Q-026):
    - Public engine code read for this entry, Rhino 1.7R4 to 1.9.3 and ServiceNow's published fork
      `rhino-ng` 1.8.0.7: a BMP format character is deleted from code and kept in strings, which
      supports FIX-103's set. From Rhino 1.7.15, and in the fork, a character above U+FFFF whose
      low 16 bits are a format character or a space separator is read as one; FIX-208 closes that.
      None of it is observed on an instance.
    - Q-017 and Q-025 stay open for the PDI (A-002), as OD-64 and OD-76 (E16-Q2) have them, and
      B-139 takes their scripts. Q-017's script uses `eval`, which the CLI refuses, so the owner
      pastes it into Scripts - Background himself (A-012).
    - Q-026: does the instance's script scope define standard Rhino's Java roots `org`, `com`,
      `edu` and `net` and its `getClass`? Until a PDI answers, FIX-159 counts them, and a name
      shown absent is dropped only by a recorded decision.
  - The specs' choices (E17-Q8):
    - B-913: story-v1 reads the passphrase on POSIX terminals only. On Windows, `approval-key init`
      and the unlock refuse with a reason that names WSL and B-992 (1.0, before rung-4), which adds
      `CONIN$` with I4-ENG-13's mitigations. B-115 gains the key's init, an unlock and a mintty
      refusal.
    - B-265: an `unknown` capture keeps the notice and needs no flag. B-284 warns when such a write
      was captured.
    - B-940: the before-image store has no term of its own; it goes with the story's purge or
      `forget`.
    - Rung-4: B-993 (CUT-RUNG-4, 1.0) cuts it after B-511. B-427 keeps rung-3's run in
      0.9-preview; its rung-4 run goes to B-993 and its rung-5 run (`story-0.9`) to B-505's
      checklist, and B-505 depends on B-993. The story label changes when B-993's checklist
      passes.
    - FIX-176: the CLI binds the guarded read. `--approve <hash>` is accepted on a read, and a
      mismatch is refused before any request.
    - FIX-160: an exact-pinned bundler as a dev dependency, with no install script and no native
      binary; if none qualifies, a bundling script in the repository.
    - B-430: S2 writes one ATF definition behind the `tests` switch, reported skipped while the
      switch is off.
    - B-937: a write card outside a frame is verified with the local key, shown with its
      fingerprint and NEW KEY. Where the instance's policy lists `keys=`, the key must be listed.
    - B-297 and B-982: no count from the helpers; a free write keeps `writes: "unknown"`.
    - B-258: the cap per instance and hour is set in the entry that says yes: twice the highest
      hourly count of those calls in B-409a's runs and in S1, rounded up, provisional.
  - Stale points and live observations (E17-Q9): the specs' stale points are corrected, and each
    observation that needs a live instance gets its PDI item (B-139, B-140, B-145, B-146 or B-525's
    run sheet).
    - The owner's check of the first 10 STORY items before S0 (OD-45 D14) is A-021. The repository
      settings that B-119 asks for are A-022.
    - A-001 is started now (OD-75 E15-Q12), so OD-63 (E3-Q2)'s "no request now" carries OD-75's
      marker, and the open-decisions table no longer says it.
    - The eval cap, the headline and B-245's thresholds read as OD-75 (E15-Q10) has them.
- **Reason:**
  - The owner's instruction in the chat of 2026-12-16: analyse every open question in depth and
    choose the best solution.
  - E17-Q1: from 07:00 to 11:00 only FIX-138 and B-513 were open; 31 items reopened the cut after
    11:00, against 10 that landed. Each reviewed cut item produced 0.75 new cut items, and each
    analyzer item 1.25. None of the day's 13 new cut items was a regression, 9 were older gaps, and
    6 were human control only by OD-11's reading. The analyzer models open-ended JavaScript, so
    each deeper review finds another form, and under E8-Q7 as it stood the analyzer lane did not
    converge. The rule keeps every never-cut control, value and credential case in the cut. The
    residuals it moves slow or change data only on the owner's own PDIs, and no tester sees them
    before A-001 (OD-63).
  - E17-Q2: the lock is not the bottleneck; implementation and review are. Trains would need
    OD-38 (C15) amended for security items, and a docs tier needs a CI change under security
    review. Neither helps the cut.
  - E17-Q3: B-513 cannot be claimed until every other cut item is done, so its tooling would add
    3–5 hours to the path. A 15-minute limit would fail every macOS `check` leg, in the nightly
    and in the full tier that the cut records: OD-73's premise of 1–5 minutes holds for
    `test:unit` legs only.
  - E17-Q4 and E17-Q7: the Java roots and the high-plane aliases let code that the analyzer does
    not read run on every profile, the never list's class. Their fixes fail closed and cost a
    catalogue entry or a range of code points.
  - E17-Q6: allow-all lets the agent run anything, so a profile on the same account defeats the
    fake runtime's isolation. A flag would be a consent bypass with no eval behind it, against a
    one-time cost.
  - E17-Q8: each choice follows the scan's analysis and OD-51's tie rules: a design that the CLI
    enforces wins, and at equal safety the smaller design that reaches a counted S1 sooner wins.
- **Affects:** OD-68 and OD-73 (amended), OD-63 (the marker OD-75 owed); FIX-152, FIX-153,
  FIX-159, FIX-200, FIX-197, FIX-198, FIX-201, FIX-206, B-513, B-511, B-430, B-976, B-929, B-913,
  B-115, B-265, B-284, B-940, B-427, B-505, B-979, FIX-176, FIX-160, B-937, B-297, B-982, B-258,
  B-139, B-140, B-145, B-146, B-525 and the items whose stale points are corrected;
  FIX-208…FIX-221, B-992, B-993 and CHORE-005 (filed; FIX-214 merged into FIX-211); OPEN-QUESTIONS.md (Q-026, Q-027, A-021,
  A-022, A-002, A-004, A-012); the ROADMAP's work-item table.
- **Source:** the owner's instruction in the chat of 2026-12-16; the epoch's analyses of the cut's
  convergence and throughput (CI records of 2026-12-14…16), of the specs' open points and of the
  engine's public code; the Outcomes of FIX-157, FIX-195 and FIX-141; the reviews of FIX-159 and
  FIX-152; the Outcomes of B-418 and B-976.

### OD-78 — Decision epoch E18: a malformed instance policy that holds the word `off` stops every POST
- **Status:** decided (the lead on the owner's instruction of 2026-12-24, decision epoch E18:
  E18-Q1, with no panel convened), 2026-12-24: binding, and the owner may overrule any line
- **Amends:** OD-31 (E18-Q1, C13: a malformed value means `read-only`), OD-61 (E18-Q1, E1-B-269: an
  unknown key parses as malformed, so `read-only`) and OD-64 (E18-Q1, E4-Q2: a malformed policy
  never drops `no-copy`; nor does it drop `off`).
- **Decision:**
  - A malformed instance policy that says off (E18-Q1; B-966): a malformed text of
    `ai4snow.policy` that holds the word `off` anywhere stops every POST, reads too, as one that
    names `no-copy` does.
    - The word is `off` in any ASCII case with no character of `[A-Za-z0-9_-]` next to it, so a
      fingerprint's `-off-` and a table `off_x` do not count.
    - It counts wherever it stands: a malformed text's `stories=off` or `writes=off` is no
      exception, and neither is a text that is too long to be read.
    - A well-formed policy is unaffected: `stories=off` stays unsupported, so read-only, until
      B-269 builds it.
    - A misspelled word (`mode=of`) is not found: such a policy stays read-only, a known limit.
- **Rationale:**
  - E18-Q1: `mode=off` is the instance owner's emergency stop (SECURITY.md, the kill switches). The
    likeliest slips under stress are malformed and would leave reads running: `mode=off;` with a
    trailing semicolon, `mode=off` added beside an older `mode=read-only`, `mode: off`, a bare
    `off`. A wrong refusal costs until the owner repairs a text that has to be repaired anyway; the
    other error lets scripts run after the owner stopped them.
  - E18-Q1: a narrower test, only a well-formed `mode` part, would be a second grammar and would
    miss the slips. The word test is one regular expression that both engines read alike.
  - E18-Q1 is reopened if the grammar gets another key whose value may be `off` on a normal policy
    and owners are seen to mistype such a policy.
- **Affects:** B-966 (the parser, the fragment, their texts and tests), B-269 and B-988 (they extend
  that parser and keep the rule).
- **Source:** the owner's instruction in the chat of 2026-12-24; B-966's review.

### OD-79 — Decision epoch E19: the never list's OAuth records and group roles; ordered aggregates; what an unresolved write voids; `discover` ends at the wrapper's refusal; CI's limits and shards
- **Status:** decided (the lead on the owner's instruction of 2026-12-24, decision epoch E19:
  E19-Q1…E19-Q11, with no panel convened), 2026-12-24: binding, and the owner may overrule any
  line; amended by OD-80 (E20-Q3: the scaling that E19-Q7 kept)
- **Amends:** OD-77 (E17-Q3: the check job's and the nightly's Linux limits) and OD-51 (I4-Q3: a
  `busy` refusal is no "first refusal" that voids the sitting's cards).
- **Decision:**
  - OAuth records (E19-Q1; B-946): every insert and update of `oauth_entity` and
    `oauth_credential*` is on the never list, whatever field it sets. Other `oauth_*` tables have the
    rule by field. Deletes and reads keep their rules.
  - A group's `roles` field (E19-Q2; B-946): until an observation on the PDI (B-140), a write of
    `sys_user_group.roles` is a grant and is never sent. If the field gives its members a role, the
    row is verified. If it gives none, or does not exist, the group leaves the row by a recorded
    change, and the write is tier X.
  - Ordered aggregates (E19-Q3; B-031's open question): no aggregate read once and ordered by a
    field is exempt from the refusal, also where its first group would hold the right value.
    `setGroup(false)` is the way past it. The encoded query's `MIN` form loses its excuse (FIX-320).
    `MAX` is looked at again after B-139's observation with empty values present.
  - An unresolved write in a story (E19-Q4; B-922's open point): the refusal comes before `intent`,
    as B-922 has it, and voids every signed card of the sitting that is not applied yet, the refused
    one too. The `void` lines are written under the lease, before it is released. A `busy` refusal
    voids none.
  - A record handed out between its load and its write (E19-Q5; FIX-252's limits):
    - Handed straight to code outside the script, it is not refused; it stays a named limit, and
      `A4S.mustUpdate` refuses an unloaded record at run time. B-261 measures such scripts, and a
      refusal needs at most 1 % false blocks there (OD-34 Q6).
    - A bound write stays behind `EXEC-DYNAMIC-MEMBER` and gets no item. A load in one helper and
      the write in another stay refused, with `isValidRecord()` as the way past; FIX-316 is parked
      until B-261's measurement.
    - A script include's method is judged as one whatever its name is (FIX-315).
  - The analyzer's bundler (E19-Q6; FIX-160): the WebAssembly build of one pinned bundler meets
    E17-Q8, and its seconds a build are accepted. A version that brings an install script, a
    dependency or a native file is not taken.
  - The cold start (E19-Q7): OD-75 (E15-Q5)'s budgets and their scaling stay [amended by OD-80 (E20-Q3): the
    factor's clamp]. FIX-160 lands first,
    then FIX-317 finds what judging has gained since 2026-12-16 and brings it down with the same
    verdicts. A budget is raised only by a decision that names what the time buys.
  - CI's time (E19-Q8): `ci.yml`'s check job and the nightly's Linux check legs get 50 minutes now
    (CHORE-014, in the cut). Then the coverage run goes into three shards and each test leg into two;
    one job merges the reports and holds every threshold over all sources, a missing report fails
    it, and `gate` stays the one check (CHORE-016). `ci.yml`'s limits come down again on 20 runs of
    data; the nightly's 50 stays until its own runs say otherwise.
  - A knowledge build that cannot be used (E19-Q9; FIX-255's limits): one that the instance's pointer
    names, with no complete build to take its place, counts as unread, not as absent, so each write is
    `WRITE-CODE` until `discover` runs again.
    An instance without a build, and a build of another host or instance, are judged as before
    (FIX-318, 0.9-preview, priority 1).
  - A refusal during `discover` (E19-Q10): a refusal by the wrapper's check on any page ends it: no
    further script, nothing published, exit 3 with its kind. A production refusal is kept for
    `--raw` as one of `run` is. A dataset is skipped only when its own read fails. FIX-319 joins the
    cut by E17-Q1.
  - An unfinished coverage file (E19-Q11): a child that a test stops never costs the whole report,
    and a gate without a report still fails (CHORE-015).
- **Reason:**
  - The owner's instruction in the chat of 2026-12-24: where a decision of his is needed, analyse it
    in depth and take the decision from the analysis.
  - E19-Q1: an OAuth client is a credential as a whole: where it sends its answers and that it
    exists matter as much as its secret. The cost is that a person renames or deactivates one.
  - E19-Q2: if the field grants, one `--allow` would give a role to every member of a group; if it
    does not, the row costs a write nobody needs. Only an observation tells.
  - E19-Q3: a right answer costs one line that is right whatever the platform does. The exemption is
    right only if empty values sort as assumed, and for `MIN` it is known to be wrong where the field
    is empty.
  - E19-Q4: OD-66 (E6-Q6) voids the cards at a stop because the state is no longer the one the person
    saw. A write whose outcome is unknown is that case, whatever script sent it; compare-and-set
    guards the cards' own records, not what they depend on. At `busy` nothing is unknown.
  - E19-Q5: neither the negative corpus, which writes no record, nor the eval's scripts show how
    often developers hand a record to a helper before its write, so a refusal would be a guess
    against OD-34 (Q6)'s bar.
  - E19-Q6: a native bundler saves about three seconds a build and puts a binary per platform into
    the chain that makes the safety gate, which E17-Q8 excludes.
  - E19-Q7: judging takes about twice what it took on 2026-12-16, measured on builds timed in turn.
    A higher budget would hide that, and the trend would break the new one within days.
  - E19-Q8: two gates were cancelled at 35 minutes with no test failed. The slowest test file takes
    2.5 minutes and all of them about 73, so more runners shorten a gate and split files do not.
    Sharding the check job alone would leave the Windows legs as the slowest.
  - E19-Q9: E17-Q1 puts a write shown as narrower than it runs into 0.9-preview at priority 1, where
    FIX-255 was.
  - E19-Q10: each page after the refusal is itself refused on the instance, so nothing more is read.
    But the read that said production is lost, and `--raw` goes by a `false` that an earlier `run`
    stored. That is FIX-211's class, the refusal of production, which is never cut.
- **Affects:** OD-77 and OD-51 (amended); FIX-315, FIX-316, FIX-317, FIX-318, FIX-319, FIX-320,
  CHORE-014, CHORE-015 and CHORE-016 (filed); B-139, B-140, B-261, B-906, B-914, B-916, B-922 and B-946 (their
  specs); B-031, FIX-160, FIX-252 and FIX-255 (their open points answered, their files unchanged);
  OPEN-QUESTIONS.md (A-012); the ROADMAP's work-item table.
- **Source:** the owner's instruction in the chat of 2026-12-24; the epoch's analysis; the Outcomes of
  B-031, FIX-209 and FIX-252; the reviews of B-946, B-966 and FIX-255; CI's records of 2026-12-23.

### OD-80 — Decision epoch E20: the policy's levers are written `no`; what judging costs since 2026-12-16 is accepted; the cold-start budgets scale up to three times
- **Status:** decided (the lead on the owner's instruction of 2026-12-24, decision epoch E20:
  E20-Q1…E20-Q3, with no panel convened), 2026-12-24: binding, and the owner may overrule any line;
  amended by OD-81 (E21-Q1: two nightlies reopen E20-Q2 and E20-Q3, not one figure)
- **Amends:** OD-31 (E20-Q1, C13: the values of the levers `knowledgeChecks` and `code`), OD-33
  (E20-Q1, C7: the owner's switch), OD-61 (E20-Q1, E1-B-335: the lever's value), OD-75 (E20-Q3,
  E15-Q5: the factor's clamp) and OD-79 (E20-Q3, E19-Q7: the scaling it kept). What each lever stops is unchanged.
- **Decision:**
  - The levers' values (E20-Q1; B-988): the two levers of `ai4snow.policy` that turn a function off are
    written `knowledgeChecks=no` and `code=no`. `off` is no value of either: such a text is malformed
    and holds the word `off`, so it stops every POST (OD-78 E18-Q1), and README says so when B-988
    lands. `mode=off` and `stories=off` stay as they are.
  - What judging costs (E20-Q2; FIX-317): judging at about twice the time of 2026-12-16 is accepted, and
    FIX-317 closes with its first criterion not met. SAN-25's budgets are not raised.
  - The cold-start factor (E20-Q3; CHORE-017): it is clamped to [1, 3] in place of [1, 2]. The budgets of
    250 ms at 1,000 lines and 1 s at 10,000, the reference machine and the doubling on Windows CI stay.
- **Reason:**
  - The owner's instruction in the chat of 2026-12-24: where an item needs the owner's decision,
    analyse it in depth and take the decision from the analysis.
  - E20-Q1: a CLI that has B-966 and not yet B-988 does not know the levers, so a policy with one is
    malformed there. With `off`, OD-78's word rule then stops reads too: an owner who wants only no
    automatic refresh, or no code copied, would stop every older CLI on the instance. With `no`, such a
    CLI falls to read-only, which still fails closed. Nothing is built yet, so only texts change.
  - E20-Q1, rejected: to accept the stop, which surprises the owner and teaches them not to use the
    levers; and a list of exceptions in the word rule, a second grammar, which OD-78 refused.
    `stories=off` needs neither: its key is known, so the policy is well-formed and read-only until B-269.
  - E20-Q1 is reopened if a lever comes whose natural value is `off` and which is also meant to stop reads.
  - E20-Q2: most of the time that is left buys three checks: forms the analyzer does not model, records
    handed to other code, and queries put together from parts. The rest is spread thin, so the first
    criterion would cost a check. Rejected: to drop or narrow one for time, and to raise the budgets,
    which E19-Q7 allows only for a named gain and which would hide the next growth.
  - E20-Q2 is reopened if the nightly's cold-start test stays red after FIX-317 on a leg whose factor the
    clamp does not cut. [amended by OD-81 (E21-Q1)]
  - E20-Q3: nightly run 51646139578 (2026-12-24, on 222748eb, which holds FIX-317) failed the test on one
    of its seven Ubuntu and Windows legs, Ubuntu with Node 22.x: 518.8 ms of 500 and 2,131.5 ms of 2,000.
    Its workload's best was 39.4 to 39.5 ms against 13.3, a factor of 2.96 cut to 2, so the budget
    measured the runner and not the analyzer; at 2.96 the budgets are 740 and 2,960 ms. That does not reopen
    E20-Q2. Three macOS check legs never got a runner from the host, which says nothing of the analyzer.
  - E20-Q3, rejected: further cuts in the analyzer to fit a budget scaled wrongly; higher budgets, which
    loosen every leg; and no clamp, with which a broken calibration would pass anything. The wider clamp
    hides no regression: the other legs keep their factors, and the reference machine is not scaled.
  - E20-Q3 is reopened if a leg is over its budget at a factor below 3, or if a factor of 3 is reached.
    [amended by OD-81 (E21-Q1)]
- **Affects:** OD-31, OD-33, OD-61, OD-75 and OD-79 (amended); B-988, B-989, B-321, B-335, B-619 and FIX-302
  (their specs); FIX-317 (its Outcome records E20-Q2); FIX-321, FIX-322, FIX-323, FIX-324, FIX-325,
  FIX-326, FIX-327, FIX-328 and CHORE-017 (filed); OPEN-QUESTIONS.md (Q-022); the ROADMAP's work-item
  table.
- **Source:** the owner's instruction in the chat of 2026-12-24; the epoch's analysis; B-966's Outcome;
  FIX-317's measurements; the reviews of FIX-318, FIX-319 and FIX-320; the work on FIX-315 and FIX-321;
  a Windows test leg and nightly run 51646139578 of 2026-12-24.

### OD-81 — Decision epoch E21: one cold-start figure over its budget changes no budget; two nightlies do reopen it
- **Status:** decided (the lead on the owner's instruction of 2026-12-24, decision epoch E21:
  E21-Q1, with no panel convened), 2026-12-25: binding, and the owner may overrule any line
- **Amends:** OD-80 (E21-Q1: what reopens E20-Q3, and what "stays red" means in E20-Q2). The budgets, the factor's clamp and the
  reference machine are unchanged.
- **Decision:**
  - The first figure over budget since FIX-317 and CHORE-017 (E21-Q1): the budgets of 250 ms at 1,000 lines and 1 s at 10,000,
    their scaling and the clamp to [1, 3] stay. The figure is recorded in CHORE-017's Outcome.
  - A leg over its budget at a factor below 3 reopens E20-Q3, and E20-Q2 with it, when it happens in two nightly runs on commits that hold
    FIX-317, on the same leg or on two. A factor of 3 reopens E20-Q3 at once, as before.
  - The count stands at one. Nightly run 51735808219 is the first of the two. Run 51808876013, the next, has no leg known to be over its
    budget, so it is not the second. A run within budget does not set the count back, so the next one over is the second, whenever it comes.
  - Then the first step is to find what judging gained since FIX-317, as that item did, and not a higher budget (E19-Q7).
  - No failure is excused: the leg stays red, and a nightly on the cut's commit that fails so keeps the cut's CI line unmet.
- **Reason:**
  - The owner's instruction in the chat of 2026-12-24: where an item needs the owner's decision, analyse it in depth and take
    the decision from the analysis.
  - Run 51735808219 (2026-12-25, on c08a7d63, which holds FIX-317 and CHORE-017) failed on macos-latest with Node 26.x: at 1,000 lines
    the best of 20 was 314.1 ms of 309.7, at a factor of 1.24. Of the other macOS legs, those with Node 22.13.0 and 22.x got no runner and the one
    with 24.x ended at its limit of 45 minutes.
  - E20-Q3's condition is met to the letter: a leg over its budget at a factor below 3.
  - E20-Q2's can be read as met too. This leg was over before: 256.8 ms of an unscaled 250 on 2026-12-15 (FIX-138), and 3 to 5 % over
    its scaled budget on 2026-12-23 (FIX-317's Sources). Between the two it passed, in FIX-138's run 9. After FIX-317 it is over again, at a
    factor that the clamp does not cut. FIX-317's own first criterion reopens on the same words.
  - Both are answered here, and the answer is to wait for a second run, because what they reopen is a search in the analyzer or a change of a budget,
    and one figure gives neither anything to go by. It is 1.4 % over, where it was 3 to 5 % before FIX-317. The factor is itself a
    measurement, of a short workload on the same shared runner, so this cannot tell a slower analyzer from a runner that slowed between the two.
  - Run 51808876013 (2026-12-25, on 2f6878ba) speaks for waiting: macOS with Node 22.x passed whole, the cold-start test included. It does not
    clear the leg with 26.x, which got no runner there, as those with 22.13.0 and 24.x.
  - Both commits are older than FIX-321, FIX-324 and FIX-329, which change how much is read for a script, so a later nightly measures other code.
  - Rejected: a higher budget, or a larger factor for macOS, on one figure: it loosens every later run, and E19-Q7 allows it only for a named
    gain. Rejected: a cut in the analyzer now, with nothing that names what to cut. Rejected: a tolerance of a few percent, which is a
    higher budget under another name. Rejected: to run the leg again until it passes, which would hide the second figure this waits for.
  - E21-Q1 is reopened if macOS with Node 26.x gives no figure in five nightly runs, counted from the first one after run 51808876013, since then the
    wait decides nothing. A run that skips the matrix does not count.
- **Affects:** OD-80 (amended); CHORE-017 and FIX-317 (their Outcomes point here); CHORE-020 (its step 5, the comment in `timing.mjs`).
- **Source:** the owner's instruction in the chat of 2026-12-24; nightly runs 51735808219 and 51808876013 of 2026-12-25; the Outcomes of
  FIX-138, FIX-317 and CHORE-017; OD-80.

---

## Open owner decisions

Not decided. Only Ivan decides these; options and recommendations are in
[00-SUMMARY §5](reviews/00-SUMMARY.md#5-owner-decisions), and their status is tracked in the
[ROADMAP work items](ROADMAP.md#work-items-claimable). When one is decided, add an entry with
its ID above this section.

| OD | Decision | Status |
|---|---|---|
| OD-01 | Positioning vs `now-sdk exec` and portfolio | decided 2026-12-12 ([entry](#od-01--the-developers-instance-context-layer-alongside-now-sdk)); superseded by OD-29 on 2026-12-13 ([entry](#od-29--the-goal-a-human-controlled-agent-carries-a-development-story-end-to-end)) |
| OD-02 | IP / employer clearance (was D2) | open; direction chosen 2026-12-14: option (a), a personal project with the employer's written confirmation ([OD-65](#od-65--decision-epoch-e5-the-owners-answers-on-od-02-od-03-od-05-od-06-od-07-and-od-10)); the request is started now (A-001, [OD-75](#od-75--decision-epoch-e15-what-waited-for-the-owner-answered-by-the-lead-fix-128-and-fix-159-join-the-cut-san-25s-budget-scales-by-the-runner-b-926-moves-to-09-preview) E15-Q12): nothing is released, named on npm, given to testers or announced until a written answer, from counsel or the employer, is recorded as its decision ([OD-63](#od-63--decision-epoch-e3-the-owners-answers-the-validation-window-ends-the-od-02-hold-a-public-repository)) |
| OD-03 | License, distribution, name (was D1, D3, D4) | licence decided 2026-12-12 (MIT, [entry](#od-03-licence-part--the-licence-is-mit)), replaced 2026-12-14 by GPL-3.0-or-later ([OD-69](#od-69--decision-epoch-e9-the-licence-is-gpl-30-or-later)); distribution decided 2026-12-14 (public unscoped `ai-4-snow`, release candidates on `next`, [OD-65](#od-65--decision-epoch-e5-the-owners-answers-on-od-02-od-03-od-05-od-06-od-07-and-od-10)); the headline is decided, the panel's advice A with its conditions ([OD-75](#od-75--decision-epoch-e15-what-waited-for-the-owner-answered-by-the-lead-fix-128-and-fix-159-join-the-cut-san-25s-budget-scales-by-the-runner-b-926-moves-to-09-preview) E15-Q10); before rung-5 the owner records the name check (A-003; [OD-60](#od-60--migration-and-positioning-the-headline-advice-and-its-conditions-the-pdi-baseline-claims-the-jobs-data)) |
| OD-04 | Employer identifiers in committed docs and git history | decided 2026-12-12 ([entry](#od-04--employer-identifiers-go-now-publication-from-a-fresh-history)) |
| OD-05 | Auth strategy against MFA (after B-223) | decided 2026-12-14, conditional on B-223 ([OD-65](#od-65--decision-epoch-e5-the-owners-answers-on-od-02-od-03-od-05-od-06-od-07-and-od-10)) |
| OD-06 | A PDI for live tests and fixtures; supported families | decided 2026-12-14; the PDI itself named later by the owner ([OD-65](#od-65--decision-epoch-e5-the-owners-answers-on-od-02-od-03-od-05-od-06-od-07-and-od-10)) |
| OD-07 | Read-only enforcement (after B-221) | decided 2026-12-14, conditional on B-221 ([OD-65](#od-65--decision-epoch-e5-the-owners-answers-on-od-02-od-03-od-05-od-06-od-07-and-od-10)) |
| OD-08 | Knowledge key | decided 2026-12-13 ([entry](#od-08--the-knowledge-key-is-derived-from-the-host-and-bound-to-instance_id)) |
| OD-09 | Default-instance refusal (R-17) | decided 2026-12-13 ([entry](#od-09--with-more-than-one-profile-a-default-instance-is-refused)) |
| OD-10 | Export of customer-instance knowledge | decided 2026-12-14: opt-in, restricted ([OD-65](#od-65--decision-epoch-e5-the-owners-answers-on-od-02-od-03-od-05-od-06-od-07-and-od-10)) |
| OD-11 | Production / protected stance for 1.0 | decided 2026-12-12 ([entry](#od-11--protected-instances-are-read-only-with-a-ticket)) |
| OD-12 | Credential store mechanism (after B-112) | decided 2026-12-13 ([entry](#od-12--credentials-in-the-os-store-via-zero-dependency-tools-env-a-reported-fallback)) |
| OD-13 | Phase 6 (instance analysis) scope (R-20) | decided 2026-12-12 ([entry](#od-13--instance-analysis-w7-is-frozen-developer-parts-move-to-knowledge)) |
| OD-14 | Supported agents for 1.0 and the eval budget | decided 2026-12-12 ([entry](#od-14--copilot-cli-and-claude-code-gate-the-release)) |

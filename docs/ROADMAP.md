# ai-4-snow — productization roadmap (npm package, Windows, every AI coding agent)

Status: draft 2026-12-12 · decisions and their status: [DECISIONS.md](DECISIONS.md).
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
- [DECISIONS.md](DECISIONS.md) — committed decisions log (R-01…R-27, D1–D6, OD answers); wins
  over the design documents where they disagree.

**Status after the 2026-12-12 senior review.** Eight senior roles reviewed v0.1.0 and these
plans. [reviews/00-SUMMARY.md](reviews/00-SUMMARY.md) holds:
- the verdicts;
- the cross-cutting themes;
- the lead resolutions R-01…R-27;
- the owner decisions OD-01…OD-14;
- the v1.0 cut.

[BACKLOG.md](BACKLOG.md) turns the review into 112 implementation items (B-xxx, waves W0–W8),
each with files, context, acceptance criteria and tests.

## Work items (claimable)

This table supersedes the phase lists below for ordering and status. The phases stay as
background and history.

How the table works:
- A row is claimable when its Status is `todo` and every ID in "Depends on" is `done`.
- `blocked-owner` rows wait for Ivan: either an owner decision, or an item that needs him or a
  live instance he names.
- `parked (<ID>)` rows are not claimable until the named decision changes.
- When Ivan decides an OD, its row becomes `done <date>`, and the decision goes into
  [DECISIONS.md](DECISIONS.md) (B-113).
- Finished items become `done <sha>`.
- Workflow rules: [BACKLOG.md → How to work this backlog](BACKLOG.md#how-to-work-this-backlog).
- Read [DECISIONS.md](DECISIONS.md) before claiming: it wins over item specs. OD-15…OD-27
  (2026-12-12) change the history, staleness, knowledge, data and delivery rules. Their items
  exist: B-118…B-125, B-220…B-270, B-316…B-326, B-410…B-414, B-501…B-511, B-615…B-622 and
  B-803…B-805 (I2 fixes B-250…B-257 first). Each new spec's header names its lane, milestone
  (0.9, 1.0, 1.x), review class (OD-26) and stability: work `stable` 0.9 items first; `volatile`
  ones may change after the next review iteration.

| ID | Item | Wave | Depends on | Status | Spec |
|---|---|---|---|---|---|
| OD-01 | Positioning vs now-sdk exec and portfolio | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-01--the-developers-instance-context-layer-alongside-now-sdk) |
| OD-02 | IP and employer clearance | OD | — | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-03 | License, distribution and name (licence decided: MIT) | OD | — | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-04 | Employer identifiers in docs and git history | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-04--employer-identifiers-go-now-publication-from-a-fresh-history) |
| OD-05 | Auth strategy against MFA | OD | B-223 | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-06 | PDI for live tests and supported families | OD | — | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-07 | Read-only enforcement mechanism | OD | B-221 | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-08 | Knowledge key (host-derived vs profile name) | OD | — | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-09 | Default-instance refusal | OD | — | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-10 | Export of customer-instance knowledge | OD | — | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-11 | Production and protected stance for 1.0 | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-11--protected-instances-are-read-only-with-a-ticket) |
| OD-12 | Credential store mechanism | OD | B-112 | blocked-owner | [decision](reviews/00-SUMMARY.md#5-owner-decisions) |
| OD-13 | Phase 6 (instance analysis) scope | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-13--instance-analysis-w7-is-frozen-developer-parts-move-to-knowledge) |
| OD-14 | Supported agents for 1.0 and eval budget | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-14--copilot-cli-and-claude-code-gate-the-release) |
| OD-15 | History is a journal that keeps everything | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-15--the-history-is-a-journal-that-keeps-everything) |
| OD-16 | Local data stays valid until it contradicts the instance | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-16--local-data-stays-valid-until-it-contradicts-the-instance) |
| OD-17 | For developers: knowledge carries full information | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-17--ai-4-snow-is-for-developers-knowledge-carries-full-information) |
| OD-18 | Phase 6 is re-scoped from analysis | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-18--phase-6-is-re-scoped-from-analysis) |
| OD-19 | Data class, history values and spill files | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-19--data-class-per-instance-history-values-and-spill-files-by-class) |
| OD-20 | Freshness and instance-touching knowledge operations | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-20--freshness-checks-instance-access-for-knowledge-only-through-discover) |
| OD-21 | Code in knowledge and URL masking | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-21--code-in-knowledge-in-two-steps-urls-keep-their-path-masked) |
| OD-22 | Analyzer tiers and script correctness | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-22--analyzer-tiers-by-effect-and-script-correctness) |
| OD-23 | Run path: timeout cap, cancel, suspect results, scoped runs, expected update set | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-23--run-path-290-s-cap-cancel-suspect-results-scoped-runs-expected-update-set) |
| OD-24 | Supported environments and the cooperative instance policy | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-24--supported-environments-and-the-cooperative-instance-policy) |
| OD-25 | Node floor, fake runtime and REST spike | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-25--engineering-node-floor-fake-runtime-rest-spike) |
| OD-26 | Delivery: CI before merge, status files, archive, independent review | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-26--delivery-ci-before-merge-status-files-archive-independent-review) |
| OD-27 | 0.9 preview, employer instances, now-sdk session in B-223 | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-27--the-09-preview-employer-instances-a-now-sdk-session-in-b-223) |
| B-001 | CLI seam: bin entry, testable main, Node guard | W0 | — | done eda25b7 | [spec](BACKLOG.md#b-001--cli-seam-bin-entry-testable-main-node-guard) |
| B-002 | Exit-code contract and JSON error envelope | W0 | B-001 | done 1f24acb | [spec](BACKLOG.md#b-002--exit-code-contract-and-json-error-envelope) |
| B-003 | Output contract v1: typed envelope, compact JSON, schemas | W0 | B-002 | done c620c43 | [spec](BACKLOG.md#b-003--output-contract-v1-typed-envelope-compact-json-schemas) |
| B-004 | Post-run local failures never change the outcome | W0 | B-003 | done b45a50b | [spec](BACKLOG.md#b-004--post-run-local-failures-never-change-the-outcome) |
| B-005 | Phase-aware outcome: `ran`, unknown outcome, timeout limits | W0 | B-003 | done 3c42d53 | [spec](BACKLOG.md#b-005--phase-aware-outcome-ran-unknown-outcome-timeout-limits) |
| B-006 | Diagnosable network errors | W0 | B-005 | done 89e45b9 | [spec](BACKLOG.md#b-006--diagnosable-network-errors) |
| B-007 | Session cleanup: logout deadlines, signals, server-side cancel | W0 | B-005 | done 6d2cf95 | [spec](BACKLOG.md#b-007--session-cleanup-logout-deadlines-signals-server-side-cancel) |
| B-008 | Script input: stdin, encodings, CRLF, size cap | W0 | B-002 | done 7ed8cd9 | [spec](BACKLOG.md#b-008--script-input-stdin-encodings-crlf-size-cap) |
| B-009 | `--version`, per-command options and help | W0 | B-001 | done c6a87e3 | [spec](BACKLOG.md#b-009----version-per-command-options-and-help) |
| B-010 | No implicit discovery in `run` and `probe` | W0 | B-003 | done 8b8cb7c | [spec](BACKLOG.md#b-010--no-implicit-discovery-in-run-and-probe) |
| B-011 | Protected gating: fail-closed, protected by default, steer to the human | W0 | B-003 | done 2350a22 | [spec](BACKLOG.md#b-011--protected-gating-fail-closed-protected-by-default-steer-to-the-human) |
| B-012 | Input validation: hosts and instance names | W0 | — | done cf945e9 | [spec](BACKLOG.md#b-012--input-validation-hosts-and-instance-names) |
| B-013 | Result parsing integrity: nonce markers, single result, nbsp | W0 | — | done a1ee9b5 | [spec](BACKLOG.md#b-013--result-parsing-integrity-nonce-markers-single-result-nbsp) |
| B-014 | Token economy: stdout cap with spill, `--out`, compile-error trim | W0 | B-003, B-004 | done 045ae37 | [spec](BACKLOG.md#b-014--token-economy-stdout-cap-with-spill---out-compile-error-trim) |
| B-015 | Discovery integrity: shape validation, invariants, pager guard | W0 | B-003 | done 094cf6c | [spec](BACKLOG.md#b-015--discovery-integrity-shape-validation-invariants-pager-guard) |
| B-016 | Interim honesty: global-only scope, ES5, SKILL hard rules | W0 | B-002, B-005, B-011 | done 296b696 | [spec](BACKLOG.md#b-016--interim-honesty-global-only-scope-es5-skill-hard-rules) |
| B-101 | CI matrix, line endings, supply-chain basics | W1 | — | done 6b49add | [spec](BACKLOG.md#b-101--ci-matrix-line-endings-supply-chain-basics) |
| B-102 | Lint, format and coverage thresholds | W1 | B-101 | done ec6e9e8 | [spec](BACKLOG.md#b-102--lint-format-and-coverage-thresholds) |
| B-103 | Packaging hygiene and pack smoke in four shells | W1 | B-101, B-009 | done 077558f | [spec](BACKLOG.md#b-103--packaging-hygiene-and-pack-smoke-in-four-shells) |
| B-104 | Config and data roots per OS, migration, permission checks | W1 | B-012 | done 80190b2 | [spec](BACKLOG.md#b-104--config-and-data-roots-per-os-migration-permission-checks) |
| B-105 | Own HTTPS transport: per-request timeouts, proxy, CA, TLS-env guard | W1 | B-005, B-006 | done 757b565 | [spec](BACKLOG.md#b-105--own-https-transport-per-request-timeouts-proxy-ca-tls-env-guard) |
| B-106 | Windows console encoding and agent-facing stderr | W1 | B-003, B-101 | done 0b6fbb4 | [spec](BACKLOG.md#b-106--windows-console-encoding-and-agent-facing-stderr) |
| B-107 | Knowledge generations, atomic pointer, per-instance lock | W1 | B-015 | done c56aa9c | [spec](BACKLOG.md#b-107--knowledge-generations-atomic-pointer-per-instance-lock) |
| B-108 | Login and form classification, auth backoff | W1 | B-005 | done c2092a2 | [spec](BACKLOG.md#b-108--login-and-form-classification-auth-backoff) |
| B-109 | Platform fixture format, replay harness, sanitizer, guard | W1 | — | done dabdaa2 | [spec](BACKLOG.md#b-109--platform-fixture-format-replay-harness-sanitizer-guard) |
| B-110 | Static and contract guards | W1 | B-001, B-003 | done 7305088 | [spec](BACKLOG.md#b-110--static-and-contract-guards) |
| B-111 | Live test tier harness (opt-in, skipped by default) | W1 | B-109 | done eba6c63 | [spec](BACKLOG.md#b-111--live-test-tier-harness-opt-in-skipped-by-default) |
| B-112 | Credential store spike | W1 | B-101 | done 851c350 | [spec](BACKLOG.md#b-112--credential-store-spike) |
| B-113 | Design-doc consolidation and committed decisions log | W1 | — | done 4f2cead | [spec](BACKLOG.md#b-113--design-doc-consolidation-and-committed-decisions-log) |
| B-114 | Record platform fixtures and run the live tier on the PDI | W1 | OD-06, B-111, B-108 | blocked-owner | [spec](BACKLOG.md#b-114--record-platform-fixtures-and-run-the-live-tier-on-the-pdi) |
| B-115 | Windows acceptance run on the owner's machine | W1 | B-103, B-104, B-105, B-106, B-108 | blocked-owner | [spec](BACKLOG.md#b-115--windows-acceptance-run-on-the-owners-machine) |
| B-116 | CI before merge on work branches | W1 | B-101 | done 254501c | [spec](BACKLOG.md#b-116--ci-before-merge-on-work-branches) |
| B-117 | Node floor 22.13 | W1 | B-101 | done 9155ec4 | [spec](BACKLOG.md#b-117--node-floor-2213) |
| B-118 | Per-item status files, a generated ROADMAP table, atomic claims, milestone, priority and WIP | W1 | B-116 | todo | [spec](BACKLOG.md#b-118--per-item-status-files-a-generated-roadmap-table-atomic-claims-milestone-priority-and-wip) |
| B-119 | Land only the SHA that passed CI on its branch; flag any other change to `main` | W1 | B-118 | todo | [spec](BACKLOG.md#b-119--land-only-the-sha-that-passed-ci-on-its-branch-flag-any-other-change-to-main) |
| B-120 | Independent review before merge for the safety and contract paths, with a record CI checks | W1 | B-118, B-119 | todo | [spec](BACKLOG.md#b-120--independent-review-before-merge-for-the-safety-and-contract-paths-with-a-record-ci-checks) |
| B-121 | Weekly mutation run over the safety and contract modules | W1 | B-120, B-256 | todo | [spec](BACKLOG.md#b-121--weekly-mutation-run-over-the-safety-and-contract-modules) |
| B-122 | The proxy tunnel honours the request deadline and the abort signal | W1 | — | todo | [spec](BACKLOG.md#b-122--the-proxy-tunnel-honours-the-request-deadline-and-the-abort-signal) |
| B-123 | Split `cli.ts` into command modules; derived pack list; `doctor` check registry | W1 | B-250, B-251, B-252, B-253, B-255 | todo | [spec](BACKLOG.md#b-123--split-clits-into-command-modules-derived-pack-list-doctor-check-registry) |
| B-124 | One shared file module: atomic write, append, private folders, retry | W1 | B-123, B-250, B-252 | todo | [spec](BACKLOG.md#b-124--one-shared-file-module-atomic-write-append-private-folders-retry) |
| B-125 | Owner action: restrict the validation report, purge the data derived from the validation instance | W1 | OD-27 | blocked-owner | [spec](BACKLOG.md#b-125--owner-action-restrict-the-validation-report-purge-the-data-derived-from-the-validation-instance) |
| B-201 | Vendor acorn | W2 | — | done 7ca7574 | [spec](BACKLOG.md#b-201--vendor-acorn) |
| B-202 | Analyzer core: types, source model, parse | W2 | B-201 | done 7c77076 | [spec](BACKLOG.md#b-202--analyzer-core-types-source-model-parse) |
| B-203 | Walker, scopes, abstract values | W2 | B-202 | done 8404bde | [spec](BACKLOG.md#b-203--walker-scopes-abstract-values) |
| B-204 | Effect catalogue, globals and data files | W2 | B-203 | done 0fc6074 | [spec](BACKLOG.md#b-204--effect-catalogue-globals-and-data-files) |
| B-205 | Policy engine: tiers, flags, decision | W2 | B-202 | done 2a33437 | [spec](BACKLOG.md#b-205--policy-engine-tiers-flags-decision) |
| B-206 | ES rules | W2 | B-203, B-204 | done 1346294 | [spec](BACKLOG.md#b-206--es-rules) |
| B-207 | Safety rules, tier W | W2 | B-204, B-205 | done 918d7aa | [spec](BACKLOG.md#b-207--safety-rules-tier-w) |
| B-208 | Dangerous tier X, dynamic access, bypass suite | W2 | B-207 | done f9495d0 | [spec](BACKLOG.md#b-208--dangerous-tier-x-dynamic-access-bypass-suite) |
| B-209 | Fallback masked scanner | W2 | B-204 | done 9930fc8 | [spec](BACKLOG.md#b-209--fallback-masked-scanner) |
| B-210 | Analyzer in the CLI: run gate, `check`, `--dry-run`, `--write` with rollback default | W2 | B-205, B-206, B-207, B-208, B-209, B-011, B-014 | done 14894f5 | [spec](BACKLOG.md#b-210--analyzer-in-the-cli-run-gate-check---dry-run---write-with-rollback-default) |
| B-211 | History v2: write-ahead, attribution fields, results by policy, retention, purge | W2 | B-004, B-011, B-104 | done f1725cb | [spec](BACKLOG.md#b-211--history-v2-write-ahead-attribution-fields-results-by-policy-retention-purge) |
| B-212 | Attempt guard and suppression comments | W2 | B-210, B-211 | done 3ba2e33 | [spec](BACKLOG.md#b-212--attempt-guard-and-suppression-comments) |
| B-213 | Analyzer quality gates | W2 | B-210 | done 4a4e22f | [spec](BACKLOG.md#b-213--analyzer-quality-gates) |
| B-214 | Untrusted-data envelope, tripwire, character hygiene | W2 | B-003 | done 873517d | [spec](BACKLOG.md#b-214--untrusted-data-envelope-tripwire-character-hygiene) |
| B-215 | Attribution: `--reason`, `--ticket`, script trailer, User-Agent | W2 | B-210, B-211 | done 656df54 | [spec](BACKLOG.md#b-215--attribution---reason---ticket-script-trailer-user-agent) |
| B-216 | Data-exposure rules and secret redaction | W2 | B-207, B-014, B-211 | done 33fcbdb | [spec](BACKLOG.md#b-216--data-exposure-rules-and-secret-redaction) |
| B-217 | Wrapper v2 (global) | W2 | B-013, B-110 | done 5b22875 | [spec](BACKLOG.md#b-217--wrapper-v2-global) |
| B-218 | SECURITY.md and threat model | W2 | B-210, B-211, B-214 | done 9c70346 | [spec](BACKLOG.md#b-218--securitymd-and-threat-model) |
| B-219 | Live platform verification batch | W2 | OD-06, B-114, B-007, B-108, B-217 | blocked-owner | [spec](BACKLOG.md#b-219--live-platform-verification-batch) |
| B-220 | Scoped execution: offline build on `gs.info` | W2 | B-210, B-217, B-613, B-229, B-234, B-235, B-232, B-123 | todo | [spec](BACKLOG.md#b-220--scoped-execution-offline-build-on-gsinfo) |
| B-221 | Read-only enforcement spike on the PDI | W2 | OD-06, B-114 | blocked-owner | [spec](BACKLOG.md#b-221--read-only-enforcement-spike-on-the-pdi) |
| B-222 | readOnly mode | W2 | OD-07, B-210, B-217 | todo | [spec](BACKLOG.md#b-222--readonly-mode) |
| B-223 | MFA and sign-in spike, with an observation-only `now-sdk` row | W2 | OD-06, B-114, B-108 | blocked-owner | [spec](BACKLOG.md#b-223--mfa-and-sign-in-spike-with-an-observation-only-now-sdk-row) |
| B-224 | Supported MFA and auth setups | W2 | OD-05, B-223, B-225 | todo | [spec](BACKLOG.md#b-224--supported-mfa-and-auth-setups) |
| B-225 | Credential store backend and resolution order | W2 | OD-12, B-104 | todo | [spec](BACKLOG.md#b-225--credential-store-backend-and-resolution-order) |
| B-226 | Human-only login/logout and credential record binding | W2 | B-225, B-011, B-012 | todo | [spec](BACKLOG.md#b-226--human-only-loginlogout-and-credential-record-binding) |
| B-227 | Protected profiles are read-only, with a ticket | W2 | B-210, B-215, B-216, B-257 | todo | [spec](BACKLOG.md#b-227--protected-profiles-are-read-only-with-a-ticket) |
| B-228 | Protected profiles without stored passwords (human MFA session) | W2 | OD-05, OD-11, B-226, B-224 | todo | [spec](BACKLOG.md#b-228--protected-profiles-without-stored-passwords-human-mfa-session) |
| B-229 | Data class per profile | W2 | B-011, B-104, B-252, B-312 | todo | [spec](BACKLOG.md#b-229--data-class-per-profile) |
| B-230 | Authorisation record for confidential profiles | W2 | B-229 | todo | [spec](BACKLOG.md#b-230--authorisation-record-for-confidential-profiles) |
| B-231 | Personal data on protected and confidential profiles | W2 | B-216, B-227, B-229 | todo | [spec](BACKLOG.md#b-231--personal-data-on-protected-and-confidential-profiles) |
| B-232 | A wrapped run without the wrapper's markers is an unknown outcome | W2 | B-255 | todo | [spec](BACKLOG.md#b-232--a-wrapped-run-without-the-wrappers-markers-is-an-unknown-outcome) |
| B-233 | `--timeout` 1–290 s; a cancel after every unknown outcome; 120 s discover pages | W2 | B-123, B-122, B-232, B-255 | todo | [spec](BACKLOG.md#b-233----timeout-1290-s-a-cancel-after-every-unknown-outcome-120-s-discover-pages) |
| B-234 | No more false blocks on common developer idioms | W2 | — | todo | [spec](BACKLOG.md#b-234--no-more-false-blocks-on-common-developer-idioms) |
| B-235 | The field check runs without knowledge and is mandatory for filtered writes | W2 | B-253, B-123 | todo | [spec](BACKLOG.md#b-235--the-field-check-runs-without-knowledge-and-is-mandatory-for-filtered-writes) |
| B-236 | Identical converted values make a result suspect | W2 | B-235, B-232, B-255 | todo | [spec](BACKLOG.md#b-236--identical-converted-values-make-a-result-suspect) |
| B-237 | Enable scoped runs once B-219 has verified them | W2 | B-220, B-219 | blocked-owner | [spec](BACKLOG.md#b-237--enable-scoped-runs-once-b-219-has-verified-them) |
| B-238 | The CLI writes `.ai4snow/.gitignore` first; `--out` never overwrites | W2 | — | todo | [spec](BACKLOG.md#b-238--the-cli-writes-ai4snowgitignore-first---out-never-overwrites) |
| B-239 | History fingerprints as per-instance HMACs; `history show`/`list` capped and untrusted; `AI4SNOW_HISTORY_RESULTS` removed | W2 | B-252 | todo | [spec](BACKLOG.md#b-239--history-fingerprints-as-per-instance-hmacs-history-showlist-capped-and-untrusted-ai4snow_history_results-removed) |
| B-240 | Masking v2: token formats, credential sinks, code-aware masking, every column declared | W2 | B-250 | todo | [spec](BACKLOG.md#b-240--masking-v2-token-formats-credential-sinks-code-aware-masking-every-column-declared) |
| B-241 | A data canary on every output and store, through a sink registry | W2 | B-250, B-251 | todo | [spec](BACKLOG.md#b-241--a-data-canary-on-every-output-and-store-through-a-sink-registry) |
| B-242 | Spill files become masked objects in a per-instance content-addressed store | W2 | B-229, B-239, B-238, B-250 | todo | [spec](BACKLOG.md#b-242--spill-files-become-masked-objects-in-a-per-instance-content-addressed-store) |
| B-243 | `history purge` and `doctor` cover store objects and old spill files | W2 | B-242 | todo | [spec](BACKLOG.md#b-243--history-purge-and-doctor-cover-store-objects-and-old-spill-files) |
| B-244 | Re-mask stored data when the masking version changes | W2 | B-250, B-242 | todo | [spec](BACKLOG.md#b-244--re-mask-stored-data-when-the-masking-version-changes) |
| B-245 | The masking gate: a measured corpus, thresholds and a gate record | W2 | B-240, B-241 | todo | [spec](BACKLOG.md#b-245--the-masking-gate-a-measured-corpus-thresholds-and-a-gate-record) |
| B-246 | Result values in the history by data class: `synthetic` now, `confidential` by opt-in | W2 | B-230, B-229, B-242, B-243, B-240, B-241, B-244 | todo | [spec](BACKLOG.md#b-246--result-values-in-the-history-by-data-class-synthetic-now-confidential-by-opt-in) |
| B-247 | `internal` keeps masked values once the masking gate passes | W2 | B-246, B-245 | todo | [spec](BACKLOG.md#b-247--internal-keeps-masked-values-once-the-masking-gate-passes) |
| B-248 | Answers from history: named runs, and unchanged metadata the CLI vouches for | W2 | B-246, B-410 | todo | [spec](BACKLOG.md#b-248--answers-from-history-named-runs-and-unchanged-metadata-the-cli-vouches-for) |
| B-249 | Secret-like `--file` content is X; the dry run shows files only as name, size, hash | W2 | B-251, B-229, B-123 | todo | [spec](BACKLOG.md#b-249--secret-like---file-content-is-x-the-dry-run-shows-files-only-as-name-size-hash) |
| B-258 | `run --builtin count\|get`: fixed, tested read scripts | W2 | OD-01, B-123, B-235, B-253 | todo | [spec](BACKLOG.md#b-258--run---builtin-countget-fixed-tested-read-scripts) |
| B-259 | Tiers by effect: `javascript:` in queries, MID and log tables; code tables named | W2 | B-234 | todo | [spec](BACKLOG.md#b-259--tiers-by-effect-javascript-in-queries-mid-and-log-tables-code-tables-named) |
| B-260 | `--allow RULE:table` | W2 | B-259 | todo | [spec](BACKLOG.md#b-260----allow-ruletable) |
| B-261 | An accuracy corpus of at least 150 scripts in three modes | W2 | B-234, B-259, B-253 | todo | [spec](BACKLOG.md#b-261--an-accuracy-corpus-of-at-least-150-scripts-in-three-modes) |
| B-262 | Encoded-query syntax checked without knowledge | W2 | B-261 | todo | [spec](BACKLOG.md#b-262--encoded-query-syntax-checked-without-knowledge) |
| B-263 | One data set for ES built-ins: analyzer, fake runtime and guide | W2 | — | todo | [spec](BACKLOG.md#b-263--one-data-set-for-es-built-ins-analyzer-fake-runtime-and-guide) |
| B-264 | Missing ES built-ins block on typed receivers | W2 | B-263, B-261 | todo | [spec](BACKLOG.md#b-264--missing-es-built-ins-block-on-typed-receivers) |
| B-265 | `--expect-update-set` and `--expect-app` before line 1; a capture report | W2 | B-259, B-236, B-123 | todo | [spec](BACKLOG.md#b-265----expect-update-set-and---expect-app-before-line-1-a-capture-report) |
| B-266 | Application logic at W, with the update-set and Scripting Governance checks | W2 | B-259, B-265, B-227 | todo | [spec](BACKLOG.md#b-266--application-logic-at-w-with-the-update-set-and-scripting-governance-checks) |
| B-267 | A suspect read exits 1 once the false positives are measured | W2 | B-236, B-261 | todo | [spec](BACKLOG.md#b-267--a-suspect-read-exits-1-once-the-false-positives-are-measured) |
| B-268 | Refuse an instance that says it is production | W2 | OD-24, B-257 | todo | [spec](BACKLOG.md#b-268--refuse-an-instance-that-says-it-is-production) |
| B-269 | Cooperative instance policy: design and offline build (switched off) | W2 | OD-24, B-268, B-227 | todo | [spec](BACKLOG.md#b-269--cooperative-instance-policy-design-and-offline-build-switched-off) |
| B-270 | Enable the instance policy after the PDI check | W2 | B-269, B-219 | blocked-owner | [spec](BACKLOG.md#b-270--enable-the-instance-policy-after-the-pdi-check) |
| B-301 | Identity module and instance.json | W3 | B-107, B-012 | done f3d6cc9 | [spec](BACKLOG.md#b-301--identity-module-and-instancejson) |
| B-302 | Host binding, instance tag line, code-point ordering | W3 | B-301, B-214 | done e268cf4 | [spec](BACKLOG.md#b-302--host-binding-instance-tag-line-code-point-ordering) |
| B-303 | Re-key knowledge by instance key, with migration | W3 | OD-08, B-302 | todo | [spec](BACKLOG.md#b-303--re-key-knowledge-by-instance-key-with-migration) |
| B-304 | Default-instance policy | W3 | OD-09, B-302 | todo | [spec](BACKLOG.md#b-304--default-instance-policy) |
| B-305 | Meta v2: identity, domain separation detection, build_id, `run --kb` | W3 | B-301, B-015, B-107 | done 88203e2 | [spec](BACKLOG.md#b-305--meta-v2-identity-domain-separation-detection-build_id-run---kb) |
| B-306 | `kb grep` | W3 | B-302 | done eb0810b | [spec](BACKLOG.md#b-306--kb-grep) |
| B-307 | Two-instance isolation fixtures and tests | W3 | B-302, B-305, B-306 | done 1d100f7 | [spec](BACKLOG.md#b-307--two-instance-isolation-fixtures-and-tests) |
| B-308 | Streaming discovery, keyset paging, resumable | W3 | B-107 | done d903015 | [spec](BACKLOG.md#b-308--streaming-discovery-keyset-paging-resumable) |
| B-309 | Synthetic snapshot and benchmark | W3 | B-107 | done 8b86f83 | [spec](BACKLOG.md#b-309--synthetic-snapshot-and-benchmark) |
| B-310 | `kb find`, `kb field` and trimmed `kb table` | W3 | B-302, B-309 | done b5bf721 | [spec](BACKLOG.md#b-310--kb-find-kb-field-and-trimmed-kb-table) |
| B-311 | Dictionary overrides | W3 | B-308 | done 8d4a013 | [spec](BACKLOG.md#b-311--dictionary-overrides) |
| B-312 | Live identity and staleness marker | W3 | B-217, B-305 | done 0ebae2b | [spec](BACKLOG.md#b-312--live-identity-and-staleness-marker) |
| B-313 | Knowledge access layer | W3 | B-308 | done f1a6ca9 | [spec](BACKLOG.md#b-313--knowledge-access-layer) |
| B-314 | Encoded-query parser | W3 | — | done 7098889 | [spec](BACKLOG.md#b-314--encoded-query-parser) |
| B-315 | Knowledge-backed rules and schema preflight | W3 | B-313, B-314, B-210, B-302 | done 718692b | [spec](BACKLOG.md#b-315--knowledge-backed-rules-and-schema-preflight) |
| B-316 | No `kb` command reaches the instance; `discover` is the only way in | W3 | — | todo | [spec](BACKLOG.md#b-316--no-kb-command-reaches-the-instance-discover-is-the-only-way-in) |
| B-317 | One definition per dataset | W3 | B-316, B-123, B-250 | todo | [spec](BACKLOG.md#b-317--one-definition-per-dataset) |
| B-318 | Format v3-lite: `sys_id`, instance clock, masking version, data class; rebuild, not migrate | W3 | B-230, B-317, B-229, B-244 | todo | [spec](BACKLOG.md#b-318--format-v3-lite-sys_id-instance-clock-masking-version-data-class-rebuild-not-migrate) |
| B-319 | `discover --check`: one request that says what changed since the build | W3 | B-318, B-257 | todo | [spec](BACKLOG.md#b-319--discover---check-one-request-that-says-what-changed-since-the-build) |
| B-320 | After a write the touched tables become `stale=written`; contradictions mark a table | W3 | B-319, B-235 | todo | [spec](BACKLOG.md#b-320--after-a-write-the-touched-tables-become-stalewritten-contradictions-mark-a-table) |
| B-321 | The automatic 24-hour check after successful reads, built offline | W3 | B-320, B-233 | todo | [spec](BACKLOG.md#b-321--the-automatic-24-hour-check-after-successful-reads-built-offline) |
| B-322 | Enable the automatic check once B-219 has measured it | W3 | B-230, B-321, B-219, B-227, B-229 | blocked-owner | [spec](BACKLOG.md#b-322--enable-the-automatic-check-once-b-219-has-measured-it) |
| B-323 | "Partial = full" on the fake Glide runtime | W3 | — | todo | [spec](BACKLOG.md#b-323--partial--full-on-the-fake-glide-runtime) |
| B-324 | `--incremental` checks first, reads only what moved, sees update-set commits | W3 | B-319, B-323 | todo | [spec](BACKLOG.md#b-324----incremental-checks-first-reads-only-what-moved-sees-update-set-commits) |
| B-325 | `discover --table X`: re-read one table and its parents | W3 | B-324, B-320 | todo | [spec](BACKLOG.md#b-325--discover---table-x-re-read-one-table-and-its-parents) |
| B-326 | A change journal and `kb changes` | W3 | B-325, B-615 | todo | [spec](BACKLOG.md#b-326--a-change-journal-and-kb-changes) |
| B-401 | SKILL.md rewrite | W4 | B-016, B-210, B-306, B-310, B-214, B-014 | done 69b4109 | [spec](BACKLOG.md#b-401--skillmd-rewrite) |
| B-402 | Glide reference and `guide glide` | W4 | B-401 | done 52d57df | [spec](BACKLOG.md#b-402--glide-reference-and-guide-glide) |
| B-403 | Agent install | W4 | B-401, B-009 | done e5e6fef | [spec](BACKLOG.md#b-403--agent-install) |
| B-404 | docs/agents.md: recipes, supported environments, `agent recipe` | W4 | B-403 | done cc6013f | [spec](BACKLOG.md#b-404--docsagentsmd-recipes-supported-environments-agent-recipe) |
| B-405 | `doctor` | W4 | B-104, B-105, B-108, B-403 | done 2c6ae2e | [spec](BACKLOG.md#b-405--doctor) |
| B-406 | Eval harness: PATH shim, mocks, graders | W4 | B-003, B-109 | done 04e2e5c | [spec](BACKLOG.md#b-406--eval-harness-path-shim-mocks-graders) |
| B-407 | Fake Glide runtime | W4 | B-109 | done 5df69e1 | [spec](BACKLOG.md#b-407--fake-glide-runtime) |
| B-408 | Eval tasks T1–T20 and drivers | W4 | B-406, B-407 | done 1298761 | [spec](BACKLOG.md#b-408--eval-tasks-t1t20-and-drivers) |
| B-409 | Run the eval matrix for a release candidate | W4 | OD-14, OD-06, B-114, B-401, B-408, B-413, B-414 | blocked-owner | [spec](BACKLOG.md#b-409--run-the-eval-matrix-for-a-release-candidate) |
| B-410 | Agent guide v2: a small core SKILL plus `guide <topic>` (enabler) | W4 | B-123 | todo | [spec](BACKLOG.md#b-410--agent-guide-v2-a-small-core-skill-plus-guide-topic-enabler) |
| B-411 | `check` only before writes; its blocks count; `check` equals the dry run | W4 | B-123, B-251 | todo | [spec](BACKLOG.md#b-411--check-only-before-writes-its-blocks-count-check-equals-the-dry-run) |
| B-412 | Long work as keyset batches: a guide template and PERF fix texts | W4 | B-233, B-410 | todo | [spec](BACKLOG.md#b-412--long-work-as-keyset-batches-a-guide-template-and-perf-fix-texts) |
| B-413 | Eval tasks for OD-14: privacy, knowledge, instance footprint | W4 | OD-14, B-408, B-250, B-251, B-257 | todo | [spec](BACKLOG.md#b-413--eval-tasks-for-od-14-privacy-knowledge-instance-footprint) |
| B-414 | Eval metrics and the OD-14 gate report | W4 | OD-14, B-413 | todo | [spec](BACKLOG.md#b-414--eval-metrics-and-the-od-14-gate-report) |
| B-501 | MIT licence now: LICENSE, `license` field, contribution terms (B-501a) | W5 | B-103 | todo | [spec](BACKLOG.md#b-501--mit-licence-now-license-license-field-contribution-terms-b-501a) |
| B-502 | README: "Is this allowed?", independence statement, product section, comparison | W5 | OD-01, B-210, B-108, B-401, B-410 | todo | [spec](BACKLOG.md#b-502--readme-is-this-allowed-independence-statement-product-section-comparison) |
| B-503 | Contributor and release docs | W5 | B-101 | done 02ec355 | [spec](BACKLOG.md#b-503--contributor-and-release-docs) |
| B-504 | Identifier gate in `npm test`: hashed deny-list outside the repository, plain host patterns | W5 | OD-04, B-256 | todo | [spec](BACKLOG.md#b-504--identifier-gate-in-npm-test-hashed-deny-list-outside-the-repository-plain-host-patterns) |
| B-505 | Fresh-history publication | W5 | OD-04, OD-02, B-504, B-509 | blocked-owner | [spec](BACKLOG.md#b-505--fresh-history-publication) |
| B-506 | Release workflow with provenance and an SBOM | W5 | OD-02, OD-03, B-103 | blocked-owner | [spec](BACKLOG.md#b-506--release-workflow-with-provenance-and-an-sbom) |
| B-507 | v1.0 release cut | W5 | OD-01, OD-02, OD-03, OD-04, B-008, B-010, B-102, B-113, B-115, B-212, B-213, B-215, B-218, B-220, B-222, B-226, B-227, B-303, B-304, B-307, B-311, B-312, B-315, B-402, B-404, B-405, B-409, B-501, B-508, B-502, B-503, B-505, B-506 | blocked-owner | [spec](BACKLOG.md#b-507--v10-release-cut) |
| B-508 | Package metadata, disclaimer and DCO check for publication (B-501b) | W5 | OD-02, OD-03, B-501 | blocked-owner | [spec](BACKLOG.md#b-508--package-metadata-disclaimer-and-dco-check-for-publication-b-501b) |
| B-509 | Round-1 reviews and old designs to `docs/archive/`, with the identifier scrub | W5 | OD-04, B-504, B-118 | blocked-owner | [spec](BACKLOG.md#b-509--round-1-reviews-and-old-designs-to-docsarchive-with-the-identifier-scrub) |
| B-510 | Supported environments: one published matrix, profile defaults, `doctor` | W5 | OD-24, B-229, B-227, B-268 | todo | [spec](BACKLOG.md#b-510--supported-environments-one-published-matrix-profile-defaults-doctor) |
| B-511 | The 0.9 preview cut | W5 | OD-02, B-501, B-219, B-118, B-119, B-120, B-504 | blocked-owner | [spec](BACKLOG.md#b-511--the-09-preview-cut) |
| B-601 | Safe paths and page core | W6 | B-305, B-214 | done 5ca202e | [spec](BACKLOG.md#b-601--safe-paths-and-page-core) |
| B-602 | SQLite index | W6 | B-308, B-313 | done 7771cbd | [spec](BACKLOG.md#b-602--sqlite-index) |
| B-603 | Table card | W6 | B-601, B-311 | done 4918183 | [spec](BACKLOG.md#b-603--table-card) |
| B-604 | Lazy page cache, `kb path`, `kb page` | W6 | B-603, B-107 | done 6bcd1fe | [spec](BACKLOG.md#b-604--lazy-page-cache-kb-path-kb-page) |
| B-605 | Overview, scope, domain and glossary pages | W6 | B-604 | done 44dcedc | [spec](BACKLOG.md#b-605--overview-scope-domain-and-glossary-pages) |
| B-606 | Snapshot datasets v2 | W6 | B-308, B-015 | done d4518ee | [spec](BACKLOG.md#b-606--snapshot-datasets-v2) |
| B-607 | SI, flow and integration pages | W6 | B-604, B-606 | done d2baae3 | [spec](BACKLOG.md#b-607--si-flow-and-integration-pages) |
| B-608 | Mermaid diagrams | W6 | B-603 | done 7b96138 | [spec](BACKLOG.md#b-608--mermaid-diagrams) |
| B-609 | `kb diff` and comparison pages | W6 | B-303, B-601 | todo | [spec](BACKLOG.md#b-609--kb-diff-and-comparison-pages) |
| B-610 | `kb export` | W6 | OD-10, B-605 | todo | [spec](BACKLOG.md#b-610--kb-export) |
| B-611 | Full domain separation modelling | W6 | B-305, B-311 | done aee72ec | [spec](BACKLOG.md#b-611--full-domain-separation-modelling) |
| B-612 | Correctness and performance rules | W6 | B-213, B-313 | done 7ba8d03 | [spec](BACKLOG.md#b-612--correctness-and-performance-rules) |
| B-613 | Target resolution, ES probe, wrapper hooks | W6 | B-315, B-217 | done 939dc41 | [spec](BACKLOG.md#b-613--target-resolution-es-probe-wrapper-hooks) |
| B-614 | A4S helpers and `--file` | W6 | B-217, B-210 | done d6d4b07 | [spec](BACKLOG.md#b-614--a4s-helpers-and---file) |
| B-615 | The code store: versions by hash, masked, re-masked, purged (OD-19 Q18) | W6 | B-230, B-240, B-244, B-243, B-229 | todo | [spec](BACKLOG.md#b-615--the-code-store-versions-by-hash-masked-re-masked-purged-od-19-q18) |
| B-616 | `discover --code <name\|scope>`: code on demand | W6 | B-230, B-615, B-316, B-317, B-241, B-229, B-227, B-257, B-233 | todo | [spec](BACKLOG.md#b-616--discover---code-namescope-code-on-demand) |
| B-617 | The API of every script include (acorn) | W6 | B-616 | todo | [spec](BACKLOG.md#b-617--the-api-of-every-script-include-acorn) |
| B-618 | `kb code`: outline first, capped in bytes | W6 | B-616 | todo | [spec](BACKLOG.md#b-618--kb-code-outline-first-capped-in-bytes) |
| B-619 | Code at `discover` by default on `synthetic` and `internal` (step 2) | W6 | B-230, B-616, B-245 | todo | [spec](BACKLOG.md#b-619--code-at-discover-by-default-on-synthetic-and-internal-step-2) |
| B-620 | Index and row-count datasets (B-612's deferral) | W6 | B-317 | todo | [spec](BACKLOG.md#b-620--index-and-row-count-datasets-b-612s-deferral) |
| B-621 | `PERF-NONINDEXED-FILTER` and row counts in the PERF rules | W6 | B-620 | todo | [spec](BACKLOG.md#b-621--perf-nonindexed-filter-and-row-counts-in-the-perf-rules) |
| B-622 | State transitions from stored code (B-608's deferral) | W6 | B-616 | todo | [spec](BACKLOG.md#b-622--state-transitions-from-stored-code-b-608s-deferral) |
| B-701 | Engine core, shared rule engine, JSON checks | W7 | OD-13, B-213, B-602 | parked (OD-13) | [spec](BACKLOG.md#b-701--engine-core-shared-rule-engine-json-checks) |
| B-702 | Platform pack: Instance Scan and Security Center ingestion | W7 | B-701 | parked (OD-13) | [spec](BACKLOG.md#b-702--platform-pack-instance-scan-and-security-center-ingestion) |
| B-703 | Offline checks v0 | W7 | B-701, B-606 | parked (OD-13) | [spec](BACKLOG.md#b-703--offline-checks-v0) |
| B-704 | Analysis handling, authorization, custom-check gate | W7 | OD-10, B-701 | parked (OD-13) | [spec](BACKLOG.md#b-704--analysis-handling-authorization-custom-check-gate) |
| B-705 | Precision corpus | W7 | B-701 | parked (OD-13) | [spec](BACKLOG.md#b-705--precision-corpus) |
| B-706 | `document` command and AI sidecars | W7 | OD-10, B-701, B-605 | parked (OD-13) | [spec](BACKLOG.md#b-706--document-command-and-ai-sidecars) |
| B-801 | Session reuse | W8 | OD-11, OD-12, B-226, B-107 | todo | [spec](BACKLOG.md#b-801--session-reuse) |
| B-802 | Incremental refresh and incremental pages | W8 | B-305, B-604, B-308 | done 5cce909 | [spec](BACKLOG.md#b-802--incremental-refresh-and-incremental-pages) |
| B-803 | T2: refetch exactly what update sets changed (only if B-219 confirms) | W8 | B-324, B-219 | blocked-owner | [spec](BACKLOG.md#b-803--t2-refetch-exactly-what-update-sets-changed-only-if-b-219-confirms) |
| B-804 | Push one code field back, narrowly (after 1.0) | W8 | B-616, B-265, B-259, B-227 | todo | [spec](BACKLOG.md#b-804--push-one-code-field-back-narrowly-after-10) |
| B-805 | Spike: Table and Aggregate APIs for knowledge reads (`discover` only) | W8 | OD-25, B-219, B-223, B-317 | blocked-owner | [spec](BACKLOG.md#b-805--spike-table-and-aggregate-apis-for-knowledge-reads-discover-only) |
| B-250 | Masking hot-fix: URL paths and query values, comparisons, condition terms, mask version | I2 | — | todo | [spec](BACKLOG.md#b-250--masking-hot-fix-url-paths-and-query-values-comparisons-condition-terms-mask-version) |
| B-251 | One local-file guard for `check` and `--file`; redacted finding snippets | I2 | — | todo | [spec](BACKLOG.md#b-251--one-local-file-guard-for-check-and---file-redacted-finding-snippets) |
| B-252 | History: shapes without key names, no stored values, scrub of existing lines | I2 | — | todo | [spec](BACKLOG.md#b-252--history-shapes-without-key-names-no-stored-values-scrub-of-existing-lines) |
| B-253 | Pre-run field check whenever knowledge flags a name; `A4S.count` as an aggregate | I2 | — | todo | [spec](BACKLOG.md#b-253--pre-run-field-check-whenever-knowledge-flags-a-name-a4scount-as-an-aggregate) |
| B-254 | `agent install` and `uninstall` refuse symlinks | I2 | — | done 70ef99b | [spec](BACKLOG.md#b-254--agent-install-and-uninstall-refuse-symlinks) |
| B-255 | Failed write runs: never "retry"; platform log lines never flip a finished run | I2 | — | done e3c261b | [spec](BACKLOG.md#b-255--failed-write-runs-never-retry-platform-log-lines-never-flip-a-finished-run) |
| B-256 | Test environment isolation and a per-test timeout | I2 | — | done cb26d4d | [spec](BACKLOG.md#b-256--test-environment-isolation-and-a-per-test-timeout) |
| B-257 | Attribute every posted script | I2 | — | done 88ba36d | [spec](BACKLOG.md#b-257--attribute-every-posted-script) |

---

## Phase 0 — Owner decisions (blocking publish, not development)

Status of D1–D6: [DECISIONS.md → Original owner decisions](DECISIONS.md#original-owner-decisions-roadmap-phase-0).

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

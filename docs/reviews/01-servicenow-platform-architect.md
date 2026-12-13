# Review 01: ServiceNow platform architecture

Date: 2026-12-12 · Reviewer lens: platform correctness and platform risk (CMA level) ·
Baseline: v0.1.0 code on `main` plus every design doc in `docs/`. This review builds on
[DESIGN-REVIEW.md](../DESIGN-REVIEW.md) and does not repeat C1–C8, P1–P8, S1–S6 or X1–X6
unless it challenges or extends them.

Facts marked **(verify)** are platform behaviour I am confident about but that must be confirmed
on the target family (Australia) before code depends on them. Every other platform claim is
either standard platform behaviour or cited from ServiceNow documentation (see "Sources").

---

## 1. Verdict

The transport is well built: pure parsers, one session per run, explicit instance selection.
The ES5 wrapper and the windowed metadata extraction are sound on a dev instance. The product
rests on assumptions about the platform that no longer hold on current releases, though:

- Local UI logins have needed MFA by default since Yokohama.
- Scripts - Background is gated by `glide.script_processor.admin` (default
  `background_script_admin`), not by `admin`.
- Zurich adds Scripting Governance on top of that.

Below the login, the docs do not model what a background script does to an instance:

- Writes commit row by row.
- A client timeout does not cancel the server transaction.
- Metadata writes are captured into the update set of whichever human owns the account.
- The planned sandbox ignores writes silently instead of refusing them.
- Scoped `gs.info` output persists into the log tables.
- Domain separation filters every query without telling anyone.

None of this is visible in a PDI test, so it all has to be designed in before the npm publish,
not found in the field.

## 2. What is right

- **The channel choice.** Scripts - Background is the only stock, install-nothing route to
  server-side JavaScript. Using it with a cookie session, the form CSRF token and a parsed
  completion marker is the correct, minimal integration (`runner.ts:71-128`, `page.ts:77-96`).
- **The ES5 wrapper with line-1 prefix** (`protocol.ts:25-40`). It works in global "traditional"
  mode and keeps the platform's line numbers.
- **`quota_managed_transaction=on`** (`runner.ts:100`). It matches the UI default
  ("Cancel after 4 hours"), so a runaway script is bounded server-side.
- **Metadata via `GlideRecord` + `getValue` + windowing** (`extract.ts:126-145`).
  It uses no dot-walking, returns compact arrays, and the `isValid`/`isValidField` probes make
  datasets tolerant across families.
- **Protected instances are never auto-scanned** (`cli.ts:113-119`). The 07 validation was
  done with read-only scripts, and its schema corrections are accurate. `sys_metadata_customization`
  for customised OOB records and `disposition` codes for skips are the right sources.
- **The design already says "accident guard, not a boundary"** (CORE §2). That honesty is
  correct and should be kept.

## 3. Findings

| ID | Sev | Title | Evidence | Impact | Recommendation | Effort |
|---|---|---|---|---|---|---|
| ARCH-01 | blocker | Local UI login + password is no longer an MFA-free path on current releases | `session.ts:49-56`; `README.md:49-50`; `runner.ts:85`; ROADMAP §Risks l.218; MFA enforcement docs (Yokohama+) | On Yokohama/Zurich/Australia instances every local/LDAP interactive login needs MFA once the self-enrolment/relaxation window ends. The channel stops working on most customer instances, and today it fails as a generic `auth` failure. | Make MFA a first-class supported mode (TOTP or exempt account); classify MFA pages; document the platform exemption path and its security cost. See §4. | M |
| ARCH-02 | high | Required role is not `admin`: `glide.script_processor.admin` (default `background_script_admin`) + Zurich Scripting Governance | `runner.ts:85`; `README.md:49-50`; SKILL.md has no prerequisite; hardening doc "Restrict access to background script" | A hardened instance renders no form for a plain admin. The CLI reports "login was not accepted"/"form did not render", which misleads the agent and the user. If the property names an elevated role (`security_admin`), the CLI cannot elevate at all. | Detect and report the gating role; document the prerequisites per family; add `auth.role` classification with the property value when it is readable. | S |
| ARCH-03 | high | Ambiguous outcomes are reported as "the script did not run"; writes are not atomic | `runner.ts:105-114` (`transport` message), `runner.ts:152-159`; SKILL.md:121-126 | Background scripts commit each `insert/update/delete` immediately. There is no transaction around the script. A response with no completion marker (quota cancel, node restart, proxy 504, Java exception that escapes the wrapper) can follow partial writes. Telling the agent "did not run" invites a blind re-run and duplicate writes. | Three-valued outcome: `not-run` (proved pre-execution), `ran`, `unknown`. Never claim "did not run" after the POST body was sent. See §4. | S |
| ARCH-04 | high | Client timeout does not stop the server transaction, and the session is abandoned | `runner.ts:141-163` (abort, then no logout at l.162); CORE §7; 06 §3 "retry once with half page size" | The script keeps running up to 4 h (quota) holding a semaphore and the DB connection. The authenticated session stays alive until idle timeout. The 06 retry policy then starts a *second* heavy query while the first still runs. | On timeout call `cancel_my_transaction.do` on the same cookie jar **(verify)**, then `logout.do`. Never retry before cancellation is confirmed. See §4. | M |
| ARCH-05 | high | Metadata writes are captured into the human's current update set and application; switching it races the human's browser | CORE §6 l.129-134; ROADMAP l.128-129 (`GlideUpdateSet.set` switched current app); `config.ts` (one user per profile, no notion of a dedicated account) | The CLI signs in as the user's own account, so any application-file write lands in whatever update set that user has selected for the scope. That can be a deliverable set headed for production, or `Default`, where it is lost to promotion. CORE §6 switches the user preference, which is per user, not per session. The human's open browser session then records its own edits into the AI's set. The in-script restore does not run when a Java exception escapes `try/catch` (the C1 lesson). | Report the captured update-set context on every run; require `--update-set` for metadata writes; restore from the CLI in a separate POST; recommend a dedicated account. See §4. | M |
| ARCH-06 | high | The planned read-only sandbox does not behave like the CORE §2 test plan assumes | CORE §2 l.68-72; ROADMAP Phase 2.2 l.75-77; Script sandbox docs | Documented behaviour: writes are disallowed and calls such as `current.update()` are **ignored**, not refused. Only script includes marked *Sandbox enabled* are callable; *Glide AJAX enabled* SIs are not accessible from Xanadu on. Most direct DB APIs and some `gs` methods (`getProperty`) are blocked. Zurich P9 adds a stricter guarded evaluator. "Expect refusal" will look like success, and many legitimate read scripts (`INSTANCE_SCRIPT`, meta marker, SI-based helpers) will break. | Redesign the test plan: assert *no row created* instead of "refused", and add a read-compatibility matrix. Do not make the sandbox the default until the matrix passes. See §4. | M |
| ARCH-07 | high | Wrapper v2's scoped printer (`gs.info`) persists every result into `syslog`/`syslog_app_scope`, and the replacer calls `getClass` in scope | CORE §1 l.22-31 (printer, 512 KB chunks), l.28 (replacer) | `gs.print` (global) does not write the syslog table. `gs.info` does, in scoped runs too. Scoped results, including record data and chunked 512 KB payloads, become log rows any `admin`/log reader can see, and they bloat a rotated table. `x.getClass` on a Java object is a restricted member in scoped scripts **(verify)**, which is the same failure class as the `gs.print` lesson. | Scoped transport without syslog persistence (see §4); a replacer without Java reflection; a size cap for scoped output. | M |
| ARCH-08 | medium | Scoped runs have cross-scope side effects and are never checked against the requested scope | `cli.ts:218-220`, `runner.ts:99,121` (`page.scope` returned, never compared); SKILL.md:75-76, 96 | (a) Under *Runtime access tracking = Tracking/Enforcing*, a scoped read of a global table creates `sys_scope_privilege` (and RCA `sys_restricted_caller_access`) records. Those are application files captured to update sets **(verify per family)**. (b) A denied cross-scope read returns zero rows plus a log warning, and the CLI reports `ok:true`. (c) An unknown/invalid `sys_scope` value may silently run in another scope. | Assert completed-scope == requested scope (resolve name via `scopes.tsv`). Surface "Security restricted"/"cross-scope" lines as `warnings` and set `ok:false` with `--strict`. Document the tracking side effect. | S |
| ARCH-09 | high | Domain separation is not modelled anywhere | No `sys_domain`/`sys_overrides` in `extract.ts:22-123`; no session-domain capture in `INSTANCE_SCRIPT` (`extract.ts:147-158`); no mention in any doc | On a domain-separated instance (MSPs, many enterprise customers) every GlideRecord in a run is filtered by the session's domain (and by the domain picker). BRs, client scripts, UI policies, notifications and ACL-like process records exist as per-domain overrides. The knowledge then shows duplicates or the wrong winner, PERF-MANY-BR double-counts, and agent counts are silently partial. | Detect DS (plugin `com.glide.domain*` active / `sys_domain` exists); record the session domain in meta and in every run; add `sys_domain`, `sys_overrides` columns to process datasets; collapse overrides in `kb table`. See §4. | M |
| ARCH-10 | high | `probe` and the first `run` silently trigger a ~25-script discovery; instances default to unprotected; prod-data clones look like dev | `cli.ts:32` ("runs nothing") vs `cli.ts:176`; `cli.ts:231`; `config.ts:122` and `addInstance` default `false`; README l.102-108 | `probe` is documented as a side-effect-free sign-in check but runs `INSTANCE_SCRIPT` plus 12+ windowed scans over `sys_dictionary` (285k rows). Every one is recorded in `sys_script_execution_history`. A customer instance added without `--protected` is scanned on first contact. A sub-prod cloned from prod carries prod data and prod admin credentials but is treated as dev. | `probe` never scans. The first discovery needs explicit consent (`discover`, or `run --discover`). Split the profile into `writeProtected` and `dataClass` (`dev-synthetic`/`prod-copy`/`prod`). See §4. | S |
| ARCH-11 | medium | Offset paging (`chooseWindow`) on live metadata: inconsistent snapshots, O(n²) cost, and parallel sessions as the wrong first optimisation | `extract.ts:134-135,195-211`; DESIGN-REVIEW P2; 01 §6 "up to 3 sessions" | `chooseWindow(250000, 275000)` with `ORDER BY name, element, sys_id` re-sorts and skips 250k rows per page. A field added or removed mid-run shifts windows, giving duplicates or misses. Three parallel sessions take three default semaphores, often on one node (sticky LB cookie per session), while a busy node's pool is small. | Keyset paging (`name>X ^OR name=X^element>Y`) with a stable order on an indexed key. Single session first; then measure semaphore wait (`syslog_transaction`) before adding sessions. | S |
| ARCH-12 | medium | The incremental refresh design (`sys_updated_on > last`) misses plugin and store-app loads and most deletions | 01 §7 l.192-202 (precondition "same build tag") | Plugin activation, store-app install/upgrade and family upgrades load records with **package** timestamps, not "now" **(verify)**. Plugin/app installs do not change `glide.buildtag`. `sys_metadata_delete` only covers tracked deletions, not table drops, plugin deactivation or `setWorkflow(false)` deletes. Incremental snapshots will drift silently. | Fingerprint per scope: build tag + `v_plugin`/`sys_store_app` versions + per-dataset `COUNT` + `MAX(sys_updated_on)`. Any non-timestamp change → full refresh of the affected scope. | S |
| ARCH-13 | medium | `--rollback` is off by default (the platform UI default is on) and its limits are not documented | `runner.ts:102`; SKILL.md:61-62 "Run writes with `--rollback`"; Scripts - Background docs ("Record for rollback? Selected by default") | Agents treat rollback as a full undo. It does not undo external effects (events already processed, emails, outbound REST, flows/async BRs run in other transactions) or DDL side effects of dictionary writes. Retention of rollback contexts is limited **(verify property)**. Bulk `updateMultiple`/`deleteMultiple` coverage must be verified per family. | With `--write` (Phase 2), `record_for_rollback=on` by default (`--no-rollback` to opt out), and return `historyId` plus the rollback link. Document what rollback does not cover in SKILL.md and SECURITY.md. | S |
| ARCH-14 | medium | Write failures are mostly silent: `ok:true` with nothing written | `protocol.ts:29-40` (only thrown errors are caught); SKILL.md:59-62 | `insert()` returns null and `update()` returns null/false without throwing on: BR `setAbortAction(true)`, data policies, unique-index violations, "Security restricted" (cross-scope / RCA), and writes that need the elevated `security_admin` (e.g. `sys_security_acl`), which the CLI cannot elevate. The messages go to session messages or the log, not to the wrapper. | The epilogue collects `gs.getErrorMessages()`/session messages **(verify API in global)** into `platformMessages`. The guide requires checking return values; helper `A4S.mustInsert(gr)` throws on null. | S |
| ARCH-15 | medium | Audit trail is weak and the docs overstate it | `README.md:96-98`; `session.ts:31` (UA only); `history.ts` (local only); ROADMAP 2.5 | Instance admins see runs as ordinary `sys_script_execution_history` rows by the human user, one `login`/`logout` per run, and `syslog_transaction` rows. Nothing links an instance row to the local history line. Each run updates `last_login_time` of the account, which corrupts the planned SEC-DORMANT-ADMINS check when the analyst's own account is used. Whether a history row is written when rollback is off is not verified (README asserts it). | Correlation ID: a trailing comment `/* ai-4-snow <version> run=<uuid> */` appended after the wrapper suffix (line numbers unchanged), stored in local history and returned. A dedicated account named `ai-4-snow.<owner>`. Verify the README claim. | S |
| ARCH-16 | medium | No instance identity, so clones, zBoot and hibernation-reset make knowledge, credentials and protection stale | `store.ts:157-180` (meta keyed only by profile name); P7 uses build tag only | After a clone the target keeps its host and build but gets the source's metadata, users and passwords. After zBoot everything is base-system. The knowledge stays "fresh" by build tag, and the profile password may now be the *prod* password. | Identity fingerprint in meta: `instance_name`, `instance_id` **(verify property)**, build, last clone marker (target-side clone history **(verify)**), dictionary count/max. Mismatch → `knowledge.stale=true` with reason `clone-or-reset`, plus a warning to re-check credentials and data classification. | S |
| ARCH-17 | medium | The check catalogue re-implements platform tools instead of reading them, and "instance-scan" collides with a product name | 03 catalogue; 07 §2 l.57-60 (`instance-scan` logic type); DESIGN-INSTANCE-ANALYSIS §5.3 | Instance Scan (`scan_check` family, `scan_finding`, `scan_result`) and Security Center hardening checks (scope `sn_vsc` **(verify)**) already hold curated, version-aware findings that customers trust. Contradicting them (e.g. a different `glide.script.use.sandbox`/`glide.script_processor.admin` expectation) destroys credibility. Calling a regex scan "instance-scan" will be misread as the platform feature. | Add a `platform` pack that reads existing `scan_finding`/Security Center results read-only and maps them to the finding schema. Rename the logic type to `server-regex`. Map own checks to OOB check IDs where they overlap and suppress duplicates. | M |
| ARCH-18 | medium | ACL checks ignore how ACLs actually evaluate | 03 l.54-58 (SEC-TABLE-NO-READ-ACL "for the table or `table.*`", SEC-SI-CLIENT-CALLABLE); 07 §4 | ACLs are inherited from parent tables (`task` → `incident`) and from wildcard `*`/`*.*` rules. Deny-Unless ACLs (`decision_type`, Washington DC+) and `glide.sm.default_mode` change the outcome, and `admin_overrides` matters. Since Xanadu "Client callable" was renamed *Glide AJAX enabled* and new CCSIs get ACLs. Without walking the hierarchy and wildcards the check floods false positives on every custom `task` child. | Model ACL resolution: hierarchy walk + wildcard + decision type + default mode. Severity derived from the effective result, not from "no row for this table". Treat CCSI exposure as "any authenticated user" unless `isPublic()` returns true. | M |
| ARCH-19 | medium | Live checks and agent scripts on rotated/huge tables are costed on a dev instance | 07 §2 (2.5 s health on a dev instance); 03 l.44, 84-91; 06 §1; SKILL.md:57-58 | `syslog`, `syslog_transaction`, `sysevent`, `sys_audit`, `sys_email`, `ecc_queue` are rotated or huge on prod (tens of millions of rows per day). A 24 h `GlideAggregate` by `source`/`url` there is a multi-minute full shard scan. `sys_audit` without `tablename`+`documentkey` is a known node killer. The SKILL only says "bound queries". | A huge-table list in the static guard (Phase 2.1): refuse without a `sys_created_on` window, or `tablename`+`documentkey` on `sys_audit`, unless `--allow-heavy`. Live checks do a pre-count over 1 h and extrapolate before the 24 h query; default window 1 h on protected instances. | S |
| ARCH-20 | medium | The meta marker on every run (CORE §1) is not free and is not scope-safe | CORE §1 l.33-35 | `MAX(sys_updated_on)` over 285k `sys_dictionary` rows on **every** run runs inside the user's transaction. In a scoped run it is a cross-scope read of a global table (ARCH-08 side effects). | Emit only `glide.buildtag` per run (a cached property read, no DB). Run the dictionary fingerprint once per session and only in global, or once per N minutes, tracked locally. | S |
| ARCH-21 | low | SKILL.md claims ES2021 syntax works with `--scope` for `es_latest` apps; unverified | SKILL.md:75-76; `scopes.tsv js_level` | Community reports conflict for background scripts. Global background scripts are ES5 ("traditional") on all families. A wrong claim costs agent retries. | Verify on Australia per scope mode (`traditional`, `helsinki_es5`, `es_latest`); state the result in SKILL.md; until then say "ES5 everywhere". | S |
| ARCH-22 | low | Upgrade checks use incomplete platform semantics | 03 l.73-74; 07 l.30-33 | Skipped records accumulate across *all* upgrades until resolved (`resolution_status`), not only the latest. "Customised OOB" in the platform means a customer `sys_update_xml` with `replace_on_upgrade=false` for an OOB update name (which is what makes the upgrade skip it). `sys_metadata_customization` is good, but must be reconciled with that. | UPG-SKIPPED-RECORDS: all upgrades, unresolved by `resolution_status`, grouped by latest disposition. UPG-CUSTOMIZED-OOB: `sys_metadata_customization` joined to `sys_update_xml.replace_on_upgrade=false`. | S |
| ARCH-23 | low | Database views and remote tables may be missing from knowledge; virtual tables can loop the pager | `extract.ts:31-46,116-122,209`; SKILL.md:17-18 ("never guess" + kb) | Database views (`sys_db_view`) and their virtual fields do not appear as normal `sys_dictionary` rows **(verify)**, so the agent concludes a view does not exist. Remote/`v_*` tables may ignore `chooseWindow`, and a page that always returns `pageSize` rows never terminates. | Add a `db_views` dataset (`sys_db_view`, `sys_db_view_table`); mark remote tables. Max-page guard plus a duplicate-page detector in `extract()`. | S |
| ARCH-24 | low | DESIGN-REVIEW §6 accepts "admin-only, no ACLs" too early | DESIGN-REVIEW.md:88-89 | Inside a background script, `gs.getSession().impersonate(userSysId)` + `GlideRecordSecure` gives an ACL-enforced "answer as user X" mode. That is valuable for "why can't user X see this record?" questions and as a least-privilege read mode. Impersonation is audited and must be reverted. | Spike an `--as-user <user_name>` read-only mode: impersonate, use `GlideRecordSecure` in helpers, revert in a separate POST, log the impersonation in output. Off for protected instances. | M |

---

## 4. Detail for blocker and high findings

### ARCH-01: MFA on local UI logins (blocker)

**Platform fact.** From Yokohama on, MFA is enforced for interactive username/password and
LDAP logins of internal users (not `snc_external`). Each user gets a self-enrolment window,
30 days by default and 90 at most
(`glide.authenticate.multifactor.self_enrolment_period`; the name is inconsistent across doc
versions, so verify). There is also a post-upgrade relaxation window of up to 270 days
(`glide.authenticate.multifactor.enforcement.max_relaxation_period`). Basic-auth API calls are
not covered (`glide.authenticate.multifactor.for_integrations`). The platform's own exemption
is the **MFA Exempted User Group**, intended for RPA bots. A login still works today on
the validation instance probably because of a window or an existing adaptive-auth policy, not because the
channel is MFA-free.

**Design direction.**
1. **Classify first** (extends C3). After `login.do`, detect the MFA enrolment page and the MFA
   challenge page **(verify page names on Australia: enrolment vs `validate_multifactor_auth_code`)**.
   Detect adaptive-auth denials (policy context "UI login"), IP access control denials
   (`ip_access`) and SSO auto-redirects. Map them to `auth.mfa_enrol`, `auth.mfa`, `auth.policy`,
   `auth.ip`, `auth.sso`.
2. **Supported setup A (recommended for teams): dedicated automation account in the MFA Exempted
   User Group**, holding only the role that `glide.script_processor.admin` names. Document it as
   a customer security decision: it exempts a script-capable account from MFA, so it needs IP
   restriction (adaptive auth policy limited to the user's egress IPs) and a sub-prod-only
   policy.
3. **Supported setup B (single developer): TOTP in the CLI.** `ai-4-snow login -i X` stores the
   TOTP seed next to the password in the OS keyring (Phase 1.3). The CLI answers the challenge
   with RFC 6238 (no dependency: HMAC-SHA1 in `node:crypto`). State the trade-off: seed and
   password in one store reduce MFA to "possession of this machine's keyring".
4. **Setup C: borrow a browser session** (ROADMAP risk l.218). Import `JSESSIONID` +
   `glide_user_route` + `BIGipServerpool_*` from the user's browser via a manual paste. This is
   the only option on SSO-only instances. Short-lived, never stored in files.
5. Remove "no MFA" as a hard prerequisite from README/SKILL. Replace it with the setup matrix.

**Acceptance criteria.**
- Recorded fixtures of the enrolment page, the challenge page, an adaptive-auth denial, an
  IP-ACL denial and an SSO redirect map to distinct `failure` values. None of them consumes a
  failed-login attempt more than once (no retry).
- With a TOTP seed configured, `probe` succeeds against a PDI whose MFA policy is enforced
  (relaxation set to 0), and fails with `auth.mfa` without the seed.
- README contains the A/B/C matrix with the property and group names, plus the security note.

### ARCH-02: Role gating and Scripting Governance (high)

**Platform fact.** `glide.script_processor.admin` decides which role opens Scripts -
Background. Security Center's recommended and default value is `background_script_admin`, and
the property is "safe harbor" (non-revertible once changed). Older hardening guidance used
`security_admin`, which is an elevated role: not active at login, it must be elevated per
session. Zurich adds the Scripting Governance Tool (`glide.security.scripting_governance.enabled`,
enabled by default per docs), which assigns users to Conditional Script Writer groups.

**Design direction.** `openForm` (`runner.ts:71-87`) distinguishes three cases. (a) The login
page comes back: credentials. (b) The UI renders, but `sys.scripts.do` redirects or renders
"security restricted"/no form: role. For the role case, try reading
`glide.script_processor.admin` through a cheap UI endpoint the user can reach **(verify; may need
a list view of `sys_properties`)**, or just name the property in the message. (c) The form
renders without the token: page format change. Add `requirements` to `doctor` (Phase 4.5)
listing the property, the role, the SGT state and MFA. Do not attempt programmatic elevation in
v1. Report `auth.elevation_required` when the gating role is elevated.

**Acceptance criteria.**
- The failure message names `glide.script_processor.admin`, and names `background_script_admin`
  as the default role.
- README/SKILL prerequisites say "the role configured in `glide.script_processor.admin`", not
  "admin".
- On a PDI with the property set to `background_script_admin` and a user holding only `admin`,
  `probe` returns `failure: "auth"` with `reason: "role"` (not "login was not accepted").

### ARCH-03: Ambiguous outcome after the POST (high)

**Platform fact.** A background script has no enclosing DB transaction. Every GlideRecord write
commits immediately. A quota cancellation, a node restart, an uncaught Java exception or an
LB/proxy timeout after the POST can follow any number of committed writes.

**Design direction.** In `postScript` (`runner.ts:89-128`) the answer is only `not-run` when
it is proven pre-execution:
- the CSRF rejection body `not authorized`,
- the login page returned to the POST (session not authenticated; the processor never ran).

Everything else without a completion marker, any thrown network error after `fetch` started
sending, and the timeout path all become `failure: "unknown"` (new exit code 3, or exit 2 with
`executed: "unknown"`), with the message "the script may have run partially; check its effects
before re-running". Add `executed: "no" | "yes" | "unknown"` to `ExecResult`. With ARCH-15's
correlation ID, `unknown` can be resolved by a follow-up read-only query of
`sys_script_execution_history` for that ID **(verify the table stores the script text)**.

**Acceptance criteria.**
- Unit tests: a 502 HTML body, a 200 body without the marker, a fetch rejection after the
  request was sent, and an abort all give `executed: "unknown"`. `not authorized` and the login
  page give `executed: "no"`.
- SKILL.md: "On `unknown` never re-run a write; run the resolution query first."
- The string "the script did not run" appears only for `executed: "no"`.

### ARCH-04: No server-side cancellation (high)

**Platform fact.** Closing the HTTP connection does not cancel a running transaction. The
quota manager cancels it after 4 h (the box the CLI ticks). A user can cancel their own running
transaction from the same session through `cancel_my_transaction.do`, which the platform's
"transaction in progress" page uses **(verify on Australia; the endpoint is community-documented)**.
Admins can also kill it from Active Transactions (`v_cluster_transaction`).

**Design direction.**
- Use per-request timeouts (C4) with a **separate** cancel path. On POST timeout, keep the
  cookie jar and send `GET cancel_my_transaction.do` with a fresh 15 s signal. Then confirm
  through a second short read (or simply `logout.do`) and report
  `cancel: "requested" | "confirmed" | "failed"`.
- `withExecutor` (`runner.ts:160-163`) must always log out, also after an abort (with its own
  timeout), so orphaned sessions do not linger.
- 06 §3 "retry once with half page size" applies only after `cancel: "confirmed"`. Otherwise
  stop with a checkpoint.
- Discovery uses a per-page budget well below the CLI deadline (e.g. 120 s), so a cancel always
  happens before 4 h.

**Acceptance criteria.**
- A fake-fetch test: the POST hangs, the timeout fires, the jar's cookies are sent to
  `cancel_my_transaction.do`, then `logout.do`. The output has `failure: "timeout"`,
  `executed: "unknown"` and `cancel` set.
- A live dev test (owner-approved) with `gs.sleep(600000)` and `--timeout 10`: the transaction
  is gone from Active Transactions within 30 s.

### ARCH-05: Update-set and application capture (high)

**Platform facts.**
- Writes to application files (`sys_metadata` descendants) are captured into the session
  user's *current update set for the record's scope* (user preferences `sys_update_set` and
  `updateSetForScope<scope_sys_id>`). The current application is `apps.current_app`.
- These are **user** preferences and are shared by every session of that user, including the
  human's browser.
- `GlideUpdateSet.set()` also switches the current application (observed live, ROADMAP l.129).
- Data-table writes are not captured, and `setWorkflow(false)` changes capture behaviour
  **(verify)**.

**Design direction.**
1. **Every run reports its capture context** cheaply in the epilogue: current application, the
   current update set for the run scope (name, sys_id, state), and after the script the
   `sys_update_xml` rows created by this user since run start
   (`sys_created_on>=start^sys_created_by=<user>`, `setLimit(200)`), grouped by update set.
   Output `captured: [{updateSet, count, types}]`. This turns silent contamination into a
   visible fact.
2. **Guard.** When the static write guard (Phase 2.1) sees a write and the target table is
   known as an application file, require `--update-set <name|sys_id>` or `--no-capture-check`.
3. **Switching and restoring happen from the CLI, not in-script**: POST 1 reads and records the
   prior preferences; POST 2 switches; POST 3 runs the user script; POST 4 restores (in a
   `finally` in TypeScript, so it runs even when POST 3 died from a Java exception); POST 5
   verifies. Report `restored: true|false`.
4. **Dedicated account by default.** `add` warns when `SN_USER` equals a known human login
   pattern. SECURITY.md explains the preference race and policies that end concurrent sessions
   per user **(verify which property applies on the target family)**.

**Acceptance criteria.**
- A run that inserts one `sys_script_include` in a PDI reports `captured` with the right set
  and count.
- With `--update-set X`, the user's `sys_update_set` and `apps.current_app` preferences after
  the command equal their values before it, also when the script throws a Java-level exception
  (simulate with a scoped `gs.print`).
- A metadata write without `--update-set` is refused (exit 64) and names the matched token and
  table.

### ARCH-06: Sandbox semantics (high)

**Platform facts** (Script sandbox environment docs):
- Insert, update and delete are disallowed, and calls like `current.update()` are ignored.
- Only script includes marked *Sandbox enabled* are callable. *Glide AJAX enabled* (formerly
  Client callable) are not accessible from Xanadu on; upgrades from Washington DC set Sandbox
  enabled on CCSIs.
- Most direct DB APIs and certain `gs` methods (including `getProperty`) are blocked. The full
  list is in KB2944435.
- Zurich P9 adds a stricter guarded evaluator for some contexts.
- The Scripts - Background checkbox is documented as "sandbox-like restrictions"; whether it
  uses the same list must be tested.

**Design direction.** Replace CORE §2's plan with a two-sided matrix on Australia:
- **Writes:** for each of `insert`, `update`, `deleteRecord`, `updateMultiple`, `deleteMultiple`,
  `GlideSysAttachment.write`, `gs.eventQueue`, `RESTMessageV2.execute`, `gs.setProperty` and
  `savePreference`, the assertion is that **the row or the effect does not exist afterwards**,
  checked from a non-sandbox session. Not "an error appears".
- **Reads:** for `GlideRecord.query`, `GlideAggregate`, `chooseWindow`, `gs.getProperty`,
  `GlideDigest`, `GlideTableHierarchy`, a non-sandbox-enabled global SI, `JSON.stringify` and
  `gs.print`, assert that it works.
- **Outcome rule:** if the sandbox silently ignores writes, it may become the default *only*
  together with a post-check that reports `sandboxIgnoredWrites` (via the ARCH-05 `captured`
  query for metadata, and the `insert()` return value for data). If reads the agent needs are
  blocked, the sandbox stays opt-in (`--sandbox`) and the static guard stays the only default
  layer.

**Acceptance criteria.**
- The matrix result is committed to `docs/analysis/` with the family and patch.
- `run --sandbox` on a script that calls `insert()` returns `ok:false`, or a warning stating
  the write was ignored. Never a plain `ok:true`.
- Discovery and `INSTANCE_SCRIPT` either run outside the sandbox, or are proven to work inside it.

### ARCH-07: Scoped printer persists results (high)

**Platform facts.**
- `gs.print` (global only) writes to the node log, not to the `syslog` table.
- `gs.info` writes `syslog` rows (and, in scoped apps, `syslog_app_scope`, depending on
  `<scope>.logging.destination/verbosity`).
- The CORE §1 design therefore stores every scoped result, possibly record data and in 512 KB
  chunks, as log rows that any `admin`/log reader sees and that stay until table rotation.

**Design direction (pick after a live spike).**
1. **Preferred:** global wrapper, scoped body. The CLI posts in global (the `gs.print` transport
   stays). The user script runs in the target scope through `GlideScopedEvaluator` on an
   in-memory (never inserted) record whose `sys_scope` is the target **(verify that unsaved
   records are accepted)**. The value comes back to the global wrapper.
2. **Fallback:** keep `gs.info` but cap scoped output (e.g. 64 KB, otherwise refuse and point to
   `--out` + a global run). Mark the output `persistedToSyslog: true`, and document it in
   SKILL.md and SECURITY.md. Never chunk 512 KB into syslog.
3. **Replacer:** do not touch Java reflection. Detect wrapped Java objects with
   `Object.prototype.toString.call(x) === '[object JavaObject]'` **(verify Rhino tag)** or
   `typeof x === 'object' && !(x instanceof Object)`, then `String(x)`. Test it in global and in
   a scoped run.

**Acceptance criteria.**
- After a scoped run that returns 10 KB, `syslog` and `syslog_app_scope` contain no row with
  the result marker (option 1), or exactly the capped rows (option 2), checked with a read-only
  query.
- A scoped run returning `gr.sys_id` (GlideElement) yields a string and does not die with a
  security exception.

### ARCH-09: Domain separation (high)

**Design direction.**
- `INSTANCE_SCRIPT` adds: whether the DS plugin is active
  (`GlidePluginManager.isActive('com.glide.domain')` **(verify plugin id: `com.glide.domain.msp_extensions`)**),
  the session domain (`gs.getSession().getCurrentDomainID()`) and the user's domain.
- Every run's meta marker carries `domain` when DS is active, and the output says
  `domainScoped: true`.
- The datasets for `sys_script`, `sys_script_client`, `sys_ui_action`, `sys_ui_policy`,
  `sysevent_email_action` and `sys_hub_flow` gain the `sys_domain`, `sys_overrides` and
  `sys_domain_path` columns (`isValidField`-guarded).
- `kb table` shows the base record and lists overrides under it. Analysis counts only effective
  records per domain.
- SKILL.md rule: on DS instances, use `GlideRecord.queryNoDomain()` **(verify availability per
  family)** or state the session domain in answers involving counts.

**Acceptance criteria.**
- On a DS-enabled PDI (plugin activated), `kb status` shows `domainSeparated: true` and the
  session domain.
- A BR with a domain override appears once with an `overrides` sub-list, not as two independent
  rules.
- A count run in a sub-domain session reports `domain` in the output.

### ARCH-10: Implicit discovery, default protection and data class (high)

**Design direction.**
- `probe` runs nothing (`cli.ts:176` removed) and prints `knowledge.status` plus a hint.
- `run` on an instance with no knowledge prints a hint and does **not** scan, unless
  `--discover` is given or the profile says `SN_AUTODISCOVER=true`.
- `add` requires `--protected` or `--unprotected` explicitly (no silent default). A new field
  `SN_DATA=synthetic|prod-copy|prod` drives the S5 rules: `prod-copy`/`prod` imply "aggregates
  only" guidance and no result bodies in history.
- When the ARCH-16 fingerprint changes (a clone), the CLI downgrades the profile to "needs
  confirmation" until the owner reruns `add --confirm`.

**Acceptance criteria.**
- `probe` produces exactly 1 login + 1 GET + 1 logout (fake-fetch request log).
- The first `run` without `--discover` makes one script POST.
- `add` without a protection flag exits 64 with a message.

---

## 5. Open questions for the owner

1. **MFA strategy (ARCH-01).** Which setups will the product officially support: an exempt
   dedicated account, CLI-side TOTP, browser-session import? Is storing a TOTP seed in the OS
   keyring acceptable to you and to the customers you work with?
2. **Who is the run identity?** Can we require a dedicated automation account per person
   (ARCH-05, ARCH-15), or must it also work with the human's own account? This decides whether
   capture and preference races are "documented risks" or "refused configurations".
3. **Which families must work?** Yokohama and later only (MFA, `background_script_admin`,
   Scripting Governance), or also older customer instances (Washington DC/Xanadu), which
   doubles the verification matrix?
4. **Scoped execution (ARCH-07).** Is `GlideScopedEvaluator` on an unsaved record acceptable as
   the scoped transport (still nothing installed), or must scoped runs post with
   `sys_scope=<app>` exactly as the browser does?
5. **Domain-separated customers (ARCH-09).** Is any target instance domain-separated? If none,
   DS support can be detection plus a warning first, with full modelling later.
6. **Platform tools as sources (ARCH-17).** Should the analysis prefer Instance Scan and Security
   Center results where they exist (deterministic, ServiceNow-curated), and keep own checks only
   for gaps?
7. **Impersonation mode (ARCH-24).** Is an ACL-enforced `--as-user` read mode in scope, given
   that impersonation leaves an audit trail under the run identity?
8. **Live validation.** Owner-approved live tests are needed for ARCH-04 (cancel), ARCH-05
   (capture), ARCH-06 (sandbox matrix), ARCH-07 (scoped transport) and ARCH-21 (ES level) on
   a disposable PDI, not the validation instance. Which PDI may be used?

## Sources

- MFA enforcement scope (Zurich):
  https://www.servicenow.com/docs/r/zurich/platform-security/authentication/mfa-enforcement-scope.html
- MFA enforcement timeline (Zurich):
  https://www.servicenow.com/docs/r/zurich/platform-security/authentication/faq-mfa-enforcement-timeline.html
- Restrict access to background script (`glide.script_processor.admin`):
  https://www.servicenow.com/docs/r/platform-security/instance-security-hardening-settings/sc-restrict-access-to-background-script.html
- Scripting Governance Tool (Zurich):
  https://www.servicenow.com/docs/r/zurich/platform-security/access-control/manage-sgt.html
- Scripts - Background module options:
  https://www.servicenow.com/docs/r/api-reference/scripts/c_ScriptsBackground.html
- Script sandbox environment (Zurich):
  https://www.servicenow.com/docs/r/zurich/api-reference/scripts/script-sandbox-environment.html
- Default quota rules: https://www.servicenow.com/docs/r/platform-administration/platform-performance/c_DefaultQuotaRules.html
- Community: cancelling a background script (`cancel_my_transaction.do`, 4-hour box):
  https://www.servicenow.com/community/developer-forum/infinite-loop-in-background-script/m-p/2498399
- GSLog / syslog vs syslog_app_scope behaviour:
  https://www.servicenow.com/community/sysadmin-forum/using-log-entry-syslog-and-application-log-entry-syslog-app/m-p/2575139
- JavaScript modes: https://www.servicenow.com/docs/r/zurich/api-reference/scripts/c_JS_modes.html

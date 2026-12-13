# Review 07 — Pre-run script analyzer

Date: 2026-12-12 · Status: design, nothing implemented · Baseline: v0.1.0 (`main`).
Author role: senior ServiceNow developer / static-analysis engineer.

The analyzer reads the background script an agent is about to run **before** it is sent to the
instance. It blocks, warns or proposes rewrites, and its output is shaped so that an agent can
fix the script and retry. It also serves as the code-analysis core for the instance code scan
(analysis docs 02/03).

This document **supersedes**:

- DESIGN-CORE-IMPROVEMENTS §2, layer 1 ("Static guard", lines 59–67). The token list on
  stripped text is replaced by an AST analyzer with an effect catalogue and tiered unlocks. The
  sandbox verification in layer 2 (lines 68–72) stays as it is.
- ROADMAP Phase 2.1 (lines 73–75), which is implemented by the SAN- items in §11.
- analysis/02 §3.1 `code-ast` ("Parser is an optional dependency loaded only for these
  checks", line 64). The parser becomes a vendored, always-present module, because the safety
  guard cannot depend on an optional install.
- The `CODE-*` AST check IDs in analysis/03 §1. They are renamed into the shared ID scheme
  (§6.3); the old IDs stay as aliases.

All measurements below were taken on 2026-12-12 on the owner's MacBook (Node 22.23), using
acorn 8.19.2 and the validation instance's local knowledge folder. No instance was contacted.

---

## 1. Problem and constraints

- The channel is an admin root shell above ACLs (ROADMAP 2.5, DESIGN-REVIEW §6 "Admin-only
  channel"), and an LLM drives it. Today the only protections are the prose rules in
  `agent/SKILL.md:59-63` and the protected flag (`cli.ts:215`).
- Agents fail in predictable ways:
  - ES2015 syntax in the ES5 global scope (`SKILL.md:52-54`, `protocol.ts:28`).
  - Returning Java objects (DESIGN-REVIEW C2).
  - Using `gs.print` in scoped runs (C1). This was verified live: it throws a Java exception
    that escapes `try/catch` (07 §1 line 45, CORE §1 lines 22–24).
  - Guessed field names.
  - Unbounded queries.
  Each of these costs a full round trip of 1.3–2 s (DESIGN-REVIEW P1), and some cost data.
- Constraints:
  - Zero runtime npm dependencies (ROADMAP Phase 5.1; the only planned exception is the
    optional keyring).
  - Agent-neutral JSON with stable exit codes (CLAUDE.md, `SKILL.md:118-123`).
  - Windows support.
  - No interactive prompts.
  - No MCP.

## 2. Position in the pipeline

```
read script (file|stdin) ─► normalize (BOM, CRLF kept for columns) ─► resolve target
   (instance profile, protected, scope, ES level, knowledge + staleness)
 ─► ANALYZE: parse → rules (syntax, safety, perf, correctness, data, knowledge)
 ─► POLICY: tiers × flags (--write, --allow, --force, --allow-protected) × suppressions
            × instance (protected escalation) → decision pass | warn | block
 ─► block: print findings, record history (blocked, nothing sent), exit 3
 ─► pass/warn: wrap (wrapper v2 + optional schema assertion) → send → parse
            → redact result (§7.5) → print (with `analysis` when there are warnings) → history
```

- The analyzer runs in `cli.ts` `run`, between `readScript` (`cli.ts:223`) and `runScript`
  (`cli.ts:232`). It also runs before `ensureKnowledge` (`cli.ts:231`), so a script that will
  be blocked never triggers a 2-minute discovery. It reads the knowledge that already exists
  and never builds it.
- It analyzes the **unwrapped** script. Line numbers therefore match the agent's file and the
  platform's error lines, because the wrapper keeps the user's line 1 on line 1
  (`protocol.ts:4-5`, `:25-41`).
- `--raw` (`runner.ts:96`) does not skip analysis. It only changes the parse goal: top-level
  `return` becomes a syntax error.
- There is a new standalone command: `ai-4-snow check <file|-> [-i name] [--scope …] [--es …]
  [--write] [--allow …] [--fix] [--format json|text]`. It analyzes without sending anything.
  It is free, so it can be auto-approved, and humans can use it in an editor or in CI.
- **Wrapper integrity.** The script is parsed as a function body (`allowReturnOutsideFunction`).
  A script that parses on its own cannot close the wrapper's IIFE early
  (`"}})(); evil(); (function(){{"` fails to parse). The parse is therefore also the guarantee
  that the result/error markers are always emitted. v1 has no such guarantee.

### 2.1 Exit codes

| Exit | `failure` | Meaning | Change |
|---|---|---|---|
| 0 | — | ran; `analysis` present only when there are warnings | unchanged |
| 1 | `script` | ran and threw / did not compile | unchanged |
| 2 | `auth`/`csrf`/`transport`/`timeout` | did not run (channel) | unchanged |
| **3** | **`blocked`** | **the analyzer refused; nothing was sent** | **new** |
| 64 | — | usage/config (also: unknown rule ID in `--allow`, bad `--es`) | unchanged |

**Critique of CORE §2.** CORE §2 used exit 64 for a refusal (line 60). That conflates "your
command line is wrong" with "your script must change or needs approval". An agent that treats
64 as "stop, usage problem" (`SKILL.md:123`) would never self-correct. A distinct code 3 plus
`failure: "blocked"` lets the guide state one rule: *exit 3 → read `analysis.next`*.
`EXIT` in `cli.ts:62` gains `blocked: 3`.

### 2.2 Output shape

Blocked run (compact JSON per CORE §5; pretty-printed here for reading):

```json
{
  "ok": false,
  "failure": "blocked",
  "instance": "dev",
  "message": "Not sent: 2 findings need a script change, 1 needs the user's approval.",
  "analysis": {
    "decision": "block",
    "engine": "1.0.0",
    "target": { "scope": "global", "es": "es5", "knowledge": { "builtAt": "2026-12-12T03:01Z", "stale": false } },
    "findings": [
      {
        "rule": "ES-LEVEL", "action": "block", "resolve": "fix",
        "line": 3, "column": 1, "lines": [3, 9, 14],
        "snippet": "const rows = [];",
        "message": "`const` is ES2015 syntax; the global scope runs ES5.",
        "fix": "Replace const/let with var (3 places).",
        "edits": [{ "line": 3, "column": 1, "length": 5, "text": "var", "safe": true }]
      },
      {
        "rule": "KB-UNKNOWN-FIELD", "action": "block", "resolve": "fix",
        "line": 5, "column": 13, "snippet": "gr.addQuery('u_prioirty', 1);",
        "message": "Field 'u_prioirty' does not exist on incident or its parent task.",
        "fix": "Use one of: u_priority_code, priority.", "suggestions": ["u_priority_code", "priority"]
      },
      {
        "rule": "WRITE-DML", "action": "block", "resolve": "approve",
        "line": 12, "column": 3, "snippet": "gr.update();",
        "message": "GlideRecord.update() writes to incident.",
        "unlock": "--write"
      }
    ],
    "omitted": 0,
    "attempt": 1,
    "next": "Fix the 2 findings with resolve=fix and run again. The script also writes data: show it to the user; only if they approve, rerun with --write --rollback."
  },
  "durationMs": 38
}
```

- `action` is `block | warn | info`. `resolve` is `fix` (the agent rewrites the script) or
  `approve` (only the user can unlock it, via the flag in `unlock`). This split is the most
  important UX decision. It tells a mid-tier model, without any reasoning on its part, whether
  to edit or to ask.
- Repeated findings of one rule are grouped: one entry, `lines: […]`, one fix. At most 10
  entries are printed, blocks first and then by line; the rest are counted in `omitted`. Full
  detail is available with `check --format json --all`.
- A successful run with warnings adds
  `"analysis": { "decision": "warn", "findings": [ … ] }`. `info` findings are printed only by
  `check` or `--verbose`, to save tokens (CORE §5).
- `next` is one deterministic imperative sentence, built from the findings (§8.2).
- JSON Schema: `schemas/analysis.v1.json`, referenced from `run.v2.json` (ROADMAP 3.5).

## 3. Parser choice

### 3.1 Options

| Option | Size | ES5 vs ES2021 | Precision | Cost / risk |
|---|---|---|---|---|
| Regex on comment/string-masked text (CORE §2) | ~0 | cannot tell `let` the identifier from `let` the keyword without context | measured: GR_IN_LOOP **4/6 = 67 %** (07 §3); no aliasing, no containment, no receiver typing | cheap, but the rules for (b), (c) and (d) cannot reach a ≥ 90 % target |
| Hand-written tokenizer + mini-parser | ~600–1 000 LOC to write | partial | containment needs real statement parsing (ASI, regex-vs-division, templates) | weeks of work to reach acorn's correctness; a permanent maintenance burden |
| `node:vm` `new vm.Script(src)` | 0 | V8 accepts ES2024+, so it is useless for the ES5 level | syntax check only, no AST | only a syntax pre-check |
| TypeScript compiler API (already a devDependency) | ~9 MB | yes | full AST | far too large for a runtime dependency |
| **acorn, vendored** | `acorn.mjs` **236 KB** unminified, **58 KB** gzip (measured) | `ecmaVersion` 5…2022+, precise `loc` | ESTree AST, used by ESLint (espree) | MIT, no dependencies, no install scripts, stable API since 2014 |
| espree / @babel/parser | 1–2 MB with dependencies | yes | yes | dependencies, size |

### 3.2 Recommendation: acorn, vendored

- **How it is vendored.** `acorn` is a pinned devDependency. `scripts/vendor-acorn.mjs` copies
  `dist/acorn.mjs`, `dist/acorn.d.mts` and `LICENSE` into `vendor/acorn/` (committed and
  diff-reviewable); `package.json` `files` gains `vendor`. The `dependencies` list stays empty,
  so nothing is fetched at install and there is no transitive supply chain. A test pins the
  SHA-256 of the vendored copy to the devDependency version, and updates go through
  Dependabot and then the copy script. `bundleDependencies` was rejected: it works, but it
  hides a runtime dependency behind npm semantics and still lists it under `dependencies`.
- **No acorn-walk.** The analyzer needs its own visitor anyway, for scope and binding tracking
  (§5.1). That is about 80 lines and saves 15 KB plus a second vendored file.
- **Measured** on a synthetic 1 002-line, 30 KB ES5 script: module load 5–6 ms, **cold** parse
  18–19 ms (a CLI is always cold), warm parse 2.3 ms, full AST walk 1.5–3.8 ms.

### 3.3 ES level handling

- **Parse once with `ecmaVersion: 2022`.** The `ES-LEVEL` rule then walks the AST and reports
  every construct above the target level, with its location. Parsing with `ecmaVersion: 5`
  instead would stop at the **first** error, forcing the agent into one round per construct,
  which is exactly the retry loop to avoid.
- **A parse failure at 2022 is a real syntax error** → `ES-SYNTAX` (block, fix). The fallback
  scanner (§5.4) still runs, so the response also reports the script's write intent.
- **Rhino-only syntax** that acorn rejects, such as `for each (… in …)` or E4X literals, is
  practically never written by agents. It is detected by a token pre-check →
  `ES-RHINO-EXT` (warn, "cannot be analyzed"). Analysis falls back to the scanner, and the
  script is still blocked unless `--force` is given (§7.3).
- **Target ES level resolution**, first match wins:
  1. `--es es5|es2021` (explicit).
  2. `--scope <sys_id>` → `scopes.tsv` `js_level` (`store.ts:81`). `es_latest` → es2021;
     `helsinki_es5` (ES5 standards mode) and `traditional` (compatibility mode) → es5; empty
     → es5. Measured distribution on the validation instance: 612 `es_latest`, 302 `helsinki_es5`,
     30 `traditional`, 29 empty.
  3. Global → `knowledge.meta.capabilities.globalEs` if a capability probe recorded it
     (SAN-18), else **es5**.
- **Global scope and ES2021 depend on instance and release.**
  - The ServiceNow docs say ES12 mode "is not supported for global applications" but can be
    enabled **per script record** (the "Turn on ECMAScript 2021 (ES12) mode" checkbox,
    Xanadu+).
  - Scripts - Background has no such checkbox. Community reports (KB1699139 /
    PRB1794568: "waived for Yokohama, targeted to Zurich") say background scripts in global
    still reject ES12 syntax, while some builds accept `let`/`const` with non-standard
    semantics.
  - **Rule:**
    - Global targets are es5 unless a capability probe on *that* instance proved otherwise.
    - The probe is a harmless compile test (`let a = 1; const b = () => a; return \`${b()}\`;`)
      run once in global; its result is stored in knowledge meta together with the build tag.
      A build-tag change (P7) invalidates it.
    - `let`/`const` stay flagged even if they happen to compile, because Rhino's legacy
      behaviour is function-scoped with no TDZ, which silently differs from ES2015.
- **Gaps in the es2021 target.** In scoped apps on ES12, the ServiceNow "JavaScript engine
  feature support" page lists items as disallowed: `await`/`yield` ("basic"),
  `Promise.any`, `AggregateError`, with minimal `WeakRef`/`FinalizationRegistry`. The exact
  table is to be verified per family. These items live in `data/es-features.json`, keyed by
  target, so a correction is a data change, not a code change.

## 4. Rule catalogue

Columns:

- **Sev**: the doc-02 scale (C/H/M/L/I).
- **Conf**: expected precision class.
- **Tier** (safety only): **R** read, allowed by default · **W** needs `--write` · **X** needs
  `--allow <RULE>` (never implied by `--write`).
- **Default action** for a pre-run on a non-protected instance: **B** block, **W** warn,
  **I** info.
- **Resolve**: `fix` (the agent edits) or `approve` (the user unlocks).

Escalations are defined in §7.

### 4.1 (a) Syntax and ES level — `ES-*`

| ID | Detects | Sev | Conf | Action | Resolve | Notes / safe edit |
|---|---|---|---|---|---|---|
| ES-SYNTAX | acorn parse error at 2022 (message, line, column); also an unbalanced script that would break the wrapper | H | H | B | fix | the same error the platform would give, without the round trip |
| ES-LEVEL | constructs above target: `let`/`const`, arrows, template literals, classes, destructuring, spread/rest, default params, `for…of`, shorthand/computed properties, methods, `**`, `?.`, `??`, `??=`, async/generators, regex flags `u`/`y`/`s`, numeric separators, BigInt literals | H | H | B | fix | grouped per feature. Safe edits: template without tag → concatenation; arrow without `this`/`arguments` → `function`; `let`/`const` → `var` only if no closure in a loop captures it and there is no redeclaration conflict |
| ES-RESERVED-KEY | reserved word as an unquoted property key or dotted member in an es5 target (`{class: x}`, `o.default`, `x.delete`) | H | H | B | fix | quote it / bracket it (safe edit). Basis: `SKILL.md:53-54`, observed compilation error |
| ES-BUILTIN-API | ES2015+ library calls in an es5 target: `Array.from`, `Object.assign`, `.includes(`, `.startsWith(`, `.padStart(`, `Object.entries/values`, `Promise`, `Map`, `Set`, `Symbol`, `Number.isInteger` | M | M | W | fix | undefined at runtime in Rhino ES5; the receiver is not typed, so warn only. List in `data/es-features.json` (verify per family) |
| ES-UNSUPPORTED | es2021 target, features ServiceNow disallows (`await`, `yield`, `Promise.any`, `AggregateError`) | M | M | W | fix | from the docs feature table (verify) |
| ES-RHINO-EXT | Rhino-only syntax acorn cannot parse (`for each`, E4X) | M | H | B | fix | analysis degraded to the scanner; `--force` sends it |

### 4.2 (b) Write, side-effect and dangerous operations

Receiver typing (§5.2) resolves `gr.update()` on a `GlideRecord('incident')` binding. A method
called on an **unknown** receiver is still flagged when its name is a known write method,
because the safety rules **fail closed**. Calls on receivers known to be plain JS (array/object
literals, strings) are not flagged.

| ID | Detects | Tier | Sev | Conf | Notes |
|---|---|---|---|---|---|
| WRITE-DML | `insert`, `update`, `deleteRecord`, `insertWithReferences`, `updateWithReferences`, `applyTemplate`+`insert`/`update` on GlideRecord / GlideRecordSecure; GlideQuery `insert`, `update` and `insertOrUpdate` at the end of a chain (its bulk terminals belong to WRITE-BULK) | W | H | H | message names the table if known |
| WRITE-BULK | `updateMultiple`, `deleteMultiple`, `GlideMultipleUpdate`, `GlideMultipleDelete`, GlideQuery bulk terminals | W | H | H | needs `--write`; on protected see §7 |
| WRITE-UNFILTERED-BULK | a bulk write whose binding has **no** `addQuery`/`addEncodedQuery`/`addNullQuery`/`addActiveQuery`/`get`, or whose filter is a non-literal that may be empty | X | C | H | whole-table write. `--allow WRITE-UNFILTERED-BULK` |
| WRITE-UNVERIFIED-FILTER | a bulk write whose filter names a field the knowledge cannot verify (KB-UNKNOWN-FIELD on the same binding) | X | C | M | `glide.invalid_query.returns_no_rows` decides whether an invalid field matches nothing or **everything** (verify per instance) |
| WRITE-NO-WORKFLOW | `setWorkflow(false)`, `setUseEngines(false)` | W | M | H | skips business rules / engines (audit, notifications) |
| WRITE-AUTOSYSFIELDS | `autoSysFields(false)`, `setForceUpdate(true)` | W | M | H | hides who/when |
| WRITE-SECURITY-TABLE | DML (incl. bulk) on security/config tables: `sys_user_has_role`, `sys_user_grmember`, `sys_user_role*`, `sys_security_acl*`, `sys_user` (`user_password`, `locked_out`, `active`), `sys_properties`, `sys_script*`, `sys_db_object`, `sys_dictionary*`, `sys_scope*`, `sys_plugins`, `sys_auth_profile*`, `oauth_*`, `sys_certificate`, plus any `sys_*` not on the safe-write list (`sys_user_preference`) | X | C | H | `setValue` on `sys_user_has_role` is covered by the DML call that persists it |
| WRITE-PROPERTY | `gs.setProperty`, DML on `sys_properties` | X | H | H | instance-wide effect |
| WRITE-SCHEMA | `GlideTableCreator`, `GlideDBUtil`, `GlideTableDescriptor` mutators, `GlideDBObjectManager`, `GlidePluginManager` (activate), DML on `sys_db_object`/`sys_dictionary` | X | C | H | irreversible schema/plugin changes |
| WRITE-UPDATESET | `GlideUpdateSet` (`set`, `create`), `GlideUpdateManager2.saveRecord`, DML on `sys_update_set`/`sys_update_xml` | W | M | H | `GlideUpdateSet.set` switches the user's current application (CORE §6 lines 131–133) |
| WRITE-PREFERENCE | `savePreference`, `setPreference` on `gs.getUser()`/GlideUser | W | L | H | |
| WRITE-NO-ROLLBACK | any W/X write finding while `--rollback` is absent | — | L | H | warn; `SKILL.md:62` already asks for `--rollback` |
| SIDE-EVENT | `gs.eventQueue`, `gs.eventQueueScheduled` | W | M | H | triggers notifications and script actions |
| SIDE-FLOW | `sn_fd.FlowAPI.*` (`startFlow`, `executeFlow`, `startSubflow`, `executeSubflow`, `startAction`, `executeAction`, `getRunner`), `new Workflow().startFlow`, `workflow.*` | W | H | H | async effects outside the run |
| SIDE-ATTACHMENT | `GlideSysAttachment` `write`, `writeBase64`, `writeContentStream`, `deleteAttachment`, `copy`, `deleteAll` | W | M | H | reads (`getContent*`) are R |
| SIDE-OUTBOUND | `sn_ws.RESTMessageV2`, `sn_ws.SOAPMessageV2`, `GlideHTTPRequest`, `GlideHTTPClient`, `execute`/`executeAsync` on them | X | H | H | external effect **and** an exfiltration channel (prompt-injection target) |
| SIDE-EMAIL | `GlideEmailOutbound`, DML on `sys_email`, `gs.eventQueue` with a notification-like name | X | H | M | e-mail to real people cannot be undone |
| EXEC-DYNAMIC | `eval`, `new Function`, `Function(…)`, `GlideEvaluator`, `GlideScopedEvaluator`, `gs.include(<non-literal>)`, `setTimeout`-style string evaluation | X | C | H | defeats every other rule |
| EXEC-JAVA | `Packages.*`, `java.*`, `JavaImporter`, `getClass().forName` | X | C | H | global only; throws in scoped |
| EXEC-ASYNC-JOB | `gs.executeNow`, `SncTriggerSynchronizer.executeNow`, `GlideRunScriptJob`, `ScheduleOnce`, DML on `sysauto*`/`sys_trigger` | X | H | H | runs code after the wrapper returns; its result is never seen |
| EXEC-DYNAMIC-MEMBER | **call** of a computed member with a non-literal key on a Glide/unknown receiver or on `gs` (`gr[m]()`, `gs[x](…)`), `.call`/`.apply` on a member named like a write method, reading a write method without calling it (`var f = gr.deleteRecord`), access through `this[…]` / `global[…]` | X | H | M | string-literal keys (`gr['deleteRecord']()`) are normalized to the dotted form and handled by the rules above, not here |
| SEC-DECRYPT | `GlideEncrypter` (`decrypt`/`encrypt`), `getDecryptedValue`, `GlideCertificateEncryption`, `sn_kmf_ns.*` crypto calls | X | C | H | |
| SEC-IMPERSONATE | `gs.getSession().impersonate`, `GlideImpersonate`, `onlineImpersonate`, `gs.getSession().loadUserBy*` | X | C | H | |
| SEC-SESSION-MUTATION | `gs.getSession()` `putProperty`, `putClientData`, `setStrictQuery`, `setLanguage`, `clearClientData` | W | L | H | with session reuse (DESIGN-REVIEW P1) the mutation survives into later runs for up to 15 min |
| SEC-CACHE-FLUSH | `gs.cacheFlush()`, `GlideCacheManager.flush*` | X | H | H | instance-wide performance hit |
| CALL-SCRIPT-INCLUDE | `new X()` / `x_scope.X` where X is a script include in the knowledge (`script_includes.tsv`) | R | I | H | "effects of X are not analyzed". A later version can analyze the SI body (A1.4 code export) |

**Bypassability.** This is an accident guard, not a security boundary.

- Defeats that stay **visible** to the analyzer, and are therefore blocked as X:
  - `eval`/`new Function` on any string;
  - computed calls with runtime keys (`gr['del' + 'eteRecord']()`);
  - `this[...]`/`global[...]`;
  - `Packages` reflection;
  - asynchronous jobs.
  So the cheap evasions produce *more* blocking findings, not fewer.
- Defeats that stay **invisible** to it:
  - Calling a script include or a scripted REST/SOAP endpoint *on the instance* whose code
    writes. `CALL-SCRIPT-INCLUDE` is only info.
  - Inserting a record that a business rule then turns into arbitrary effects.
  - `GlideRecord.update()` on a table whose BR deletes other rows.
  - Data-driven evaluation (`GlideScopedEvaluator` on a script stored in a record) is caught;
    the same evaluation hidden inside a script include is not.
  - Instance-side helpers the catalogue does not know.
  - Editing the analyzer itself, or running an old CLI version.
- **The threat model it fits** is an honest but fallible LLM, plus low-effort prompt injection
  ("also delete X"). It does not fit a deliberate adversary with code execution on the
  developer's machine. That adversary can run `curl` against `sys.scripts.do` directly with the
  credentials the CLI reads.
- **Real boundaries**, to be documented in SECURITY.md:
  - the platform sandbox, if CORE §2 layer 2 verifies it;
  - sub-production instances;
  - a dedicated account;
  - the agent host's approval prompt.
- **The analyzer makes that prompt meaningful.** Every capability above R is unlocked by a
  **command-line flag** the user sees in the approval prompt. That is why the auto-approve
  recipes (ROADMAP 3.3) can approve `run` *without* `--write`/`--allow`/`--force`/
  `--allow-protected`.

### 4.3 (c) Performance and blast radius — `PERF-*`

"Large table" means one of:

- `row_counts` ≥ 100 000 (snapshot v2 dataset, analysis/01 line 62);
- otherwise the built-in `data/hot-tables.json`: `task` and every descendant (via
  `tables.tsv` `parent`), `cmdb_ci*`, `cmdb_rel_ci`, `sys_audit`, `sys_audit_delete`,
  `sys_history_line`, `sys_history_set`, `syslog`, `syslog_transaction`, `sys_journal_field`,
  `sys_email`, `sysevent`, `ecc_queue`, `sys_attachment`, `sys_attachment_doc`,
  `sys_update_xml`, `sys_upgrade_history_log` (3.3 M rows, 07 §1 line 30),
  `sys_physical_table_stats` (2 M rows, 07 line 37), `wf_history`, `sys_flow_context`.

Each hot table also lists its known selective keys (for example `sys_audit.documentkey`,
`sys_journal_field.element_id`, `sys_created_on` ranges).

| ID | Detects (AST) | Sev | Conf | Action |
|---|---|---|---|---|
| PERF-UNBOUNDED-QUERY | `.query()` on a GlideRecord binding with no `setLimit`/`chooseWindow`, no `get()`, no equality on `sys_id`/`number`/unique field, followed by a `next()` loop | M (H on a large table) | M | W |
| PERF-HOT-TABLE-SCAN | query on a hot table whose filter has none of its selective keys and no `sys_created_on` range | H | M | W |
| PERF-GR-IN-LOOP | `new GlideRecord/GlideAggregate`, `.query()`, `.get()` or a GlideQuery terminal **inside the body** of a loop driven by `x.next()` (or any for/while/`forEach`), by AST containment | M | target ≥ 90 % (regex: 67 %, 07 §3) | W; I if the outer binding has a literal `setLimit` ≤ 50 |
| PERF-NESTED-QUERY | a query at loop depth ≥ 2 | H | H | W |
| PERF-GETROWCOUNT | `getRowCount()` on a GlideRecord (suggest GlideAggregate COUNT) | M | H | W on a large/unknown table, I otherwise |
| PERF-COUNT-LOOP | a `next()` loop whose body only increments a counter | L | H | I (suggest GlideAggregate) |
| PERF-DOTWALK-IN-LOOP | dot-walk of ≥ 2 reference hops inside a `next()` loop (one query per row per hop) | L | M | I |
| PERF-LARGE-LIMIT | `setLimit(n)` with literal n > 10 000 and no `chooseWindow` paging | L | H | I (suggest `chooseWindow` pages + `--out`) |
| PERF-LONG-LOOP | `for` with a literal bound > 100 000; `while (true)` / `for (;;)` without a reachable `break`/`return`/`throw` | H (infinite) / M | H | B fix (infinite) / W |
| PERF-GS-SLEEP | `gs.sleep` | M | H | W |
| PERF-NONINDEXED-FILTER | `addQuery(field)` on a large table where no index in the `indexes` dataset starts with that field | L | L | I; needs snapshot v2 `indexes`. `sys_index` is sparse (31 rows, 07 §1 line 21), so it stays info |

### 4.4 (d) Correctness — `CORR-*`

| ID | Detects | Sev | Conf | Action |
|---|---|---|---|---|
| CORR-UNDEFINED-VAR | an identifier not declared in the script, not in `data/server-globals.json` (`gs`, `Glide*`, `sn_*`, `JSUtil`, `ArrayUtil`, `Class`, `GlideStringUtil`, `XMLDocument2`, …), not a script include `api_name` in the knowledge, and not under a `x_*`/`sn_*`/`global.` namespace | M | M | W; **B fix** when it is within edit distance 2 of a declared local (typo) |
| CORR-BR-CONTEXT | `current`, `previous`, `action`, `producer`, `g_scratchpad`, `email` used in a background script (they do not exist there) | H | H | B fix |
| CORR-CLIENT-API | `g_form`, `g_user`, `GlideAjax`, `window`, `document`, `alert`, `console` (server-side) | H | H | B fix |
| CORR-GS-PRINT-SCOPED | `gs.print`, `gs.log`, `gs.sleep`, `Packages` in a **scoped** target | H | H | B fix. Verified live: the `gs.print` access escapes `try/catch` (07 §1 line 45). `gs.log` and `gs.sleep` are global-only (verify `gs.sleep`) |
| CORR-RESERVED-NAME | the script declares `A4S`, `__ai4snowResult`, `__r` (wrapper names, CORE §1 line 48; `protocol.ts:25`) | H | H | B fix |
| CORR-RETURN-JAVA | returning a GlideRecord/GlideElement/Java object, or an object or array holding one: `return gr`, `{ id: gr.sys_id }`, `return gr.caller_id.name` | M | H | W. Becomes I once wrapper v2's replacer (C2) ships, since it then serializes correctly |
| CORR-PUSH-ELEMENT | `arr.push(gr.field)` / `obj[k] = gr.field` inside a `next()` loop. The GlideElement is reused, so every entry ends up as the last row's value | H | H | B fix (`String(gr.field)` / `getValue`) |
| CORR-STRICT-EQ-ELEMENT | `gr.field === 'x'` / `!==` (the element is an object, so this is always false) | M | H | W |
| CORR-NEXT-BEFORE-QUERY | `next()`/`getValue` loop on a binding that never called `query()`/`get()` | H | H | B fix |
| CORR-QUERY-ORDER | `addQuery`/`setLimit`/`orderBy` after `query()` on the same binding with no second `query()` | M | H | W |
| CORR-AGG-NO-AGGREGATE | `getAggregate('X', f)` on a GlideAggregate that never did `addAggregate('X', f)` | H | H | B fix |
| CORR-GET-UNCHECKED | `gr.get(id);` whose boolean result is ignored, then fields are read | L | M | I |
| CORR-NO-OUTPUT | no `return` with a value and no `gs.print`/`gs.info` | L | H | I ("the run will return nothing") |
| CORR-EMPTY-CATCH | `catch` with an empty block (swallows the error the agent needs) | L | H | W |
| CORR-DOTWALK-UNKNOWN | dot-walk through a non-reference field (`gr.short_description.name`) or a missing hop (knowledge-backed, §5.3) | H | H | B fix |

**Runtime-failure escalation.** CORR rules that predict a runtime exception (UNDEFINED-VAR,
BR-CONTEXT, CLIENT-API, NEXT-BEFORE-QUERY, AGG-NO-AGGREGATE) escalate from warn to **block**
when the same script has any W/X finding. A failure halfway through a write loop leaves partial
changes. A failure in a read-only script costs only one round trip.

### 4.5 (e) Data exposure — `DATA-*`

| ID | Detects | Tier/Action | Sev | Conf |
|---|---|---|---|---|
| DATA-SECRET-FIELD | read of a field whose dictionary `type` is `password` or `password2` (knowledge: 894 `password2` + 11 `password` fields on the validation instance), or a field named `/pass(word)?\|secret\|token\|api_?key\|client_secret\|private_key/` | X | C | H with knowledge / M without |
| DATA-CREDENTIAL-TABLE | any query (read) on a credential table: `sys_auth_profile_basic`, `oauth_entity*`, `oauth_credential`, `discovery_credentials`, `sys_certificate`, `sys_user_token`, `sys_alias`-linked credential tables | X | H | H |
| DATA-SECRET-PROPERTY | `gs.getProperty(name)` where the name matches the secret pattern or the property type is `password2` (snapshot v2) | X | H | M |
| DATA-RETURN-RECORD | returning or serializing whole records: `return gr`, `JSON.stringify(gr)`, loops over `getFields()`/`getElements()` with every value copied into the result | W (action) | M | H |
| DATA-PII-BULK | sys_user / contact / HR-like tables: `email`, `phone`, `mobile_phone`, `home_phone`, `date_of_birth`, `u_*ssn*`, … read in a loop without a literal `setLimit` ≤ 100 | W (action) | M | M |
| DATA-BULK-EXPORT | a loop pushing rows into the returned value with no limit, or a limit > 5 000 | W (action) | M | M (suggest aggregates or `--out`) |

**Should results be capped or redacted? Both, in layers.** Static rules cannot see values, and
runtime redaction cannot see intent.

1. **Cap on the instance (wrapper v2).**
   - The prelude measures `JSON.stringify(result).length`. Above `--max-result` (default
     1 MB, after chunking per CORE §1) it emits a `@@A4S:R@@` marker carrying
     `{ truncated: true, bytes, shape }` instead of the data. The data never crosses the wire.
   - `--max-result <KB>` raises the cap. `--out` (CORE §5) remains the route for big
     results.
2. **Secret redaction in the CLI, always on.**
   - Before stdout and history, values are redacted when the key matches the secret pattern
     above, or when the value looks like a credential (`-----BEGIN … KEY-----`, `Bearer …`,
     JWT `xxx.yyy.zzz`, `Basic <b64>`).
   - The value becomes `"[REDACTED:secret]"`, plus `redactions: n` in the output.
   - Only `--allow DATA-SECRET-FIELD` disables it, and only for that run.
3. **PII redaction, opt-in.** `--redact pii` masks e-mails and phone numbers (DESIGN-REVIEW S5).
   Recommended default: on for protected instances (owner decision Q4).
4. **History.** It stores the post-redaction result. Protected instances store no result
   (ROADMAP 2.3).

### 4.6 Knowledge-backed rules — `KB-*` (details in §5.3)

| ID | Detects | Sev | Conf | Action |
|---|---|---|---|---|
| KB-UNKNOWN-TABLE | literal table in `new GlideRecord/GlideAggregate/GlideRecordSecure/GlideQuery(…)` not in `tables.tsv` | H | H | B fix + did-you-mean |
| KB-UNKNOWN-FIELD | field in `addQuery`, `addNullQuery`, `addNotNullQuery`, `orderBy*`, `getValue`, `getDisplayValue`, `setValue`, `getElement`, `addAggregate`, `groupBy`, an encoded query, or dotted access `gr.<field>` (dotted access excludes GlideRecord's own method/property names) — not on the table or its ancestors | H | H | B fix + did-you-mean |
| KB-FIELD-ON-CHILD | the field exists only on a descendant (querying `task` with `caller_id`) | M | H | B fix ("use table incident") |
| KB-CHOICE-VALUE | a literal compared to a choice field is not a stored value but matches a **label** (`addQuery('state', 'Closed')`) or nothing | M | H/M | W fix (suggest the value) |
| KB-REFERENCE-LITERAL | a reference field compared to a literal that is not a 32-hex sys_id (`addQuery('caller_id', 'John Smith')`) | M | H | W fix (suggest `caller_id.name` or a lookup) |
| KB-ENCODED-QUERY | unparseable encoded query (`==`, `&&`, an unknown operator, a dangling `^OR`) | M | H | W fix |
| KB-UNKNOWN-SCOPE | `--scope` sys_id not in `scopes.tsv` | H | H | usage error 64 |
| KB-STALE | knowledge older than 30 days, or build tag changed (P7) | I | H | info; KB-UNKNOWN-* downgrade to W and trigger the runtime schema assertion (§5.3) |

## 5. Analysis internals

### 5.1 Single walk, scope model

- **Source model.** Original text, a line-start index, and 1-based line/column for the agent
  (acorn columns are 0-based). The snippet is the full source line, trimmed to 160 chars.
- **One pass.** A custom visitor maintains:
  - a scope stack (function/catch/block for es2021) with bindings;
  - a loop stack (kind, driver binding, literal bounds);
  - the current function;
  - "inside returned expression" context.
  Rules subscribe to node types. All rules share the same walk, so there is no N×walk cost.
- **Two-phase rules** use a post-walk `finish(ctx)` hook. Example: unbounded-query needs to
  know whether `setLimit` was called anywhere on the binding. Facts are collected per binding
  during the walk and evaluated in `finish`.

### 5.2 Abstract values (receiver typing)

Flow-insensitive, per binding, with union types:

| Expression | Abstract value |
|---|---|
| `new GlideRecord('t')`, `GlideRecordSecure`, `GlideAggregate` | `GR{table:'t', kind}`; a table from a const-propagated string variable, else `?` |
| `new GlideQuery('t').where(…)…` | `GQ{table, chain:[…]}`; the terminal call decides the effect |
| `gr.<field>` on `GR{t}` | `Element{t, field}`, followed through `reference` for dot-walks |
| `gs.getUser()`, `gs.getSession()` | `User`, `Session` |
| `new sn_ws.RESTMessageV2(…)`, `new GlideSysAttachment()` … | the class tag from `data/glide-api.json` |
| string literal / `+` of literals / `var s = '…'` never reassigned | `Str{value}` (feeds tables, encoded queries, computed keys) |
| array/object literal | `Plain` (write-method names on it are ignored) |
| anything else | `?` (write-method names are flagged, fail closed) |

**The effect catalogue** `data/glide-api.json` is the single source of truth:
`{ "class": "GlideRecord", "method": "deleteMultiple", "effect": "write.bulk", "rule": "WRITE-BULK" }`.
It also holds read-only entries (`query`, `get`, `getValue`, …), so a call that is unknown on a
known class is reported as info (`META-UNKNOWN-API`). That is how the catalogue grows. Each
entry has a positive fixture (§10).

### 5.3 Instance-aware analysis

The knowledge folder is today's v1 (`store.ts:2-5`):

- `tables.tsv` (name, parent, scope);
- `fields.tsv` (table, field, type, reference, …);
- `choices.tsv`;
- `scopes.tsv` (`js_level`);
- `script_includes.tsv`.

Snapshot v2 adds `indexes` and `row_counts` (analysis/01 lines 61–62). Rules declare
`requires: ["kb.fields", "kb.indexes", …]`, and a rule whose input is missing is skipped. The
run reports skipped rules as `analysis.skipped: ["PERF-NONINDEXED-FILTER: no indexes in knowledge"]`
(only in `check` and `--verbose` output).

**Load budget.** Measured on the validation instance:

- `fields.tsv` is 285 292 rows / 29 MB, and a full read + split takes **140 ms**. That is too
  slow per run (DESIGN-REVIEW P3 saw 0.7 s for `kb table`).
- `fields.tsv` is ordered by table then element (`extract.ts:43-44`). A **byte-offset index**
  `fields.idx.json` (table → [start, end)) takes **87 ms** to build once, at `discover` or
  lazily on first use, and is invalidated by mtime.
- After that, reading 5 tables' slices (288 rows) takes **0.14 ms**.
- `tables.tsv` (11 330 rows, 0.8 MB) is read whole (~5–8 ms), giving the hierarchy map.
- When `index.db` (A1.3, `node:sqlite`) exists, it is used instead. The access layer hides
  which one is used.

**Validation:**

1. **Tables.** Literal table not found → KB-UNKNOWN-TABLE. Did-you-mean ranks candidates by:
   - Damerau-Levenshtein ≤ max(2, 30 % of the length);
   - `u_`/`x_<scope>_` prefix insertion or removal;
   - substring match on the label;
   - the tables the user's other code already touches.
   It returns the top 3.
2. **Fields.** The ancestor chain comes from `tables.tsv` `parent` (fields are stored on their
   defining table, per INDEX.md, `store.ts:149`). Dot-walks are followed through
   `fields.reference`. The same did-you-mean is used, plus label tokens.
   KB-FIELD-ON-CHILD searches the descendants.
3. **Encoded queries.** `src/analyzer/encoded-query.ts` handles:
   - splitting on `^NQ`, `^OR`, `^`;
   - terms `field[.walk]OPERATOR value`, with the operator table from the ServiceNow
     condition builder (`=`, `!=`, `IN`, `NOT IN`, `STARTSWITH`, `ENDSWITH`, `LIKE`,
     `NOTLIKE`, `ISEMPTY`, `ISNOTEMPTY`, `<`, `<=`, `>`, `>=`, `BETWEEN`, `ON`, `NOTON`,
     `DATEPART`, `RELATIVE*`, `SAMEAS`, `NSAMEAS`, `VALCHANGES`, `ANYTHING`, `DYNAMIC`,
     `EMPTYSTRING`, `GT_FIELD`, `LT_FIELD`, …);
   - `ORDERBY`/`ORDERBYDESC`, `javascript:` values (not analyzed), and `123TEXTQUERY321`.
   A non-literal query → no field checks, and flagged for bulk-write safety.
4. **Choices.** The value is not in `choices.tsv` for (table → ancestors) and field. A label
   match gives a fixable suggestion; no match at all gives a warn. Precision is limited because
   dictionary overrides are missing (DESIGN-REVIEW C6), so this stays W.
5. **Staleness.**
   - The knowledge may predate a field. KB-UNKNOWN-* message text always says
     `knowledge built <date>, build <tag>`.
   - When KB-STALE fires, or the user passes `--kb-unverified`, the findings downgrade to W,
     and wrapper v2 injects a **runtime schema assertion** into the prelude, for example
     `A4S.assertSchema({"incident":["u_foo"]})`. It calls `isValid()`/`isValidField()` and
     throws `A4S_SCHEMA: incident.u_foo does not exist` **before** the user's first line.
   - Result: the platform is authoritative, there are zero extra round trips, and none of the
     script's effects happen.
6. **No knowledge.** Protected instances are not discovered implicitly (`cli.ts:113-119`). In
   that case KB rules are skipped, the hot-table list falls back to the built-in one, and the
   output carries `knowledge.hint` as today.

**Protected-instance policy interaction:**

| Instance | Highest tier found | Required flags | Extra on protected |
|---|---|---|---|
| non-protected | R | — | — |
| non-protected | W | `--write` | — |
| non-protected | X | `--allow <RULE>` per X rule (+ `--write` if it also writes) | — |
| protected | R | `--allow-protected` (`cli.ts:215`) | PERF-UNBOUNDED-QUERY / HOT-TABLE-SCAN / NESTED-QUERY / GETROWCOUNT escalate W → **B fix**; KB-UNKNOWN-* cannot be downgraded by `--kb-unverified` |
| protected | W | `--allow-protected --write` (ROADMAP 2.3) | `--rollback` becomes required (WRITE-NO-ROLLBACK → B) |
| protected | X | `--allow-protected --allow <RULE>` (+ `--write`) | recommended: refused unless the profile lists the rule in `SN_ALLOW_RULES=` (owner Q3) |

`--force` never lowers a tier requirement (§7.3). An `--allow` with an unknown rule ID is
exit 64. An `--allow` for a rule with no finding is info `META-UNUSED-ALLOW`, which teaches
agents not to pass flags out of habit. `--write` with no W/X finding gives `META-UNUSED-WRITE`.

### 5.4 Fallback scanner (unparseable scripts)

When acorn fails, a 100-line scanner masks comments and string/template contents **with
equal-length blanks**, so line numbers stay exact (lesson from 07 §3 lines 69–71). It then
matches the method/class names of the effect catalogue, plus `eval`/`Function`/`Packages`, and
emits the same safety rule IDs with confidence M. The response still blocks on ES-SYNTAX, but
the agent learns the write intent in the same round.

**Fail closed:**

- If the analyzer itself throws, the outcome is `ANALYZER-INTERNAL` (block, approve). Sending
  then needs `--force --write`, and the stack trace goes to the history entry.
- Regexes in rules are linted in tests against catastrophic backtracking.

## 6. Shared rule engine with the instance code scan

### 6.1 One engine, two inputs

```
             ┌─ ScriptInput  {kind:"bg-run", text, target:{scope, es, raw}, instance}
Rule set ────┤
             └─ RecordInput  {kind:"record", table:"sys_script"|"sys_script_include"|…, sysId,
                              name, scope, es (from js_level), meta:{when, collection, action_*}}
```

- **Rules are TypeScript modules plus JSON data, not YAML.**
  - A rule exports `{ id, version, category, title, severity, confidence, contexts,
    requires, defaultAction, tier?, suppressible, docs, check(ctx), finish?(ctx) }`.
  - Data (effect catalogue, globals, hot tables, ES features, secret patterns) is JSON.
  - doc 02 §3 specifies YAML check files (lines 28–56). A YAML parser is a dependency or a
    hand-written subset; recommend **JSON check files** (`checks/<pack>/<id>.json`) for the
    `sql`/`instance-scan`/`script` logic types. `code-ast` checks just reference a rule
    (`"logic": {"type":"code-ast","rule":"PERF-GR-IN-LOOP"}`). Owner question Q9.
- **Contexts** change meaning, not detection:

  | Context | `current`/`previous` | top-level `return` | Safety rules (WRITE/SIDE/EXEC/SEC) | Example severity shift |
  |---|---|---|---|---|
  | `bg` (pre-run) | undefined → CORR-BR-CONTEXT | allowed (wrapper) | tiers R/W/X, blocking | — |
  | `br` | defined (`previous` null in async → CODE-CURRENT-IN-ASYNC) | error | info inventory (a BR is *meant* to write) | adds `CODE-BR-CURRENT-UPDATE` |
  | `si`, `fix`, `scheduled`, `ui_action`, `rest` | per type (`action` in UI actions, `request/response` in REST) | error | info inventory; SIDE-OUTBOUND feeds INT-INVENTORY | EXEC-DYNAMIC stays H |
  | `client` | — | — | not applied in v1 (client API set differs); only ES-SYNTAX | — |

- **Policy is separate from rules.** Rules report facts with doc-02 severity and confidence.
  `policy/prerun.ts` maps them to block/warn/info plus tiers. `policy/scan.ts` maps them to
  doc-02 priority (severity × confidence × reach, doc 02 line 77). Findings convert both ways:
  - pre-run `{rule, line, column, snippet}`;
  - scan finding `{check: rule, object:{table, sys_id, …}, evidence:{line, snippet}}`
    (doc 02 §4).

### 6.2 Instance scan in two stages (combines 07 §2 and AST precision)

1. The `instance-scan` regex pre-filter runs server-side. It is fast: 10 593 scripts in about
   22 s (07 §2), and it returns candidate sys_ids per rule.
2. Only the candidate script bodies are fetched (`kb code <sys_id>`, ROADMAP 4.3, in batches),
   and the AST rule confirms or rejects each one locally.

The scan gets AST precision without a full `--with-code` export. The regex stage keeps
`confidence: low` when it runs without stage 2.

### 6.3 Rule ID scheme and aliases

Categories: `ES`, `WRITE`, `SIDE`, `EXEC`, `SEC`, `PERF`, `CORR`, `DATA`, `KB`, `META`
(engine/suppression notices), `CODE` (scan-only maintainability rules from doc 03 that have no
pre-run meaning, for example `CODE-HARDCODED-SYSID`, disabled in `bg`).

| doc 03 ID | Shared ID |
|---|---|
| CODE-GR-IN-LOOP | PERF-GR-IN-LOOP |
| CODE-UNBOUNDED-QUERY | PERF-UNBOUNDED-QUERY |
| CODE-EVAL | EXEC-DYNAMIC |
| CODE-EMPTY-CATCH | CORR-EMPTY-CATCH |
| CODE-ES-LEVEL-MISMATCH | ES-LEVEL (+ ES-SYNTAX) |
| CODE-GS-SLEEP | PERF-GS-SLEEP |
| UPG-PACKAGES-CALLS | EXEC-JAVA |
| SEC-HIGH-PRIV-SCRIPTS | WRITE-SECURITY-TABLE (scan context: info inventory → M) |

IDs are stable forever (doc 02 line 32). Each rule has a `version`, and a bump re-evaluates
baselines (doc 02 line 136).

### 6.4 Precision targets and measurement

| Class | Target precision | Recall target | Minimum labelled sample |
|---|---|---|---|
| Rules that **block** (any tier) | ≥ 98 % | ≥ 95 % on seeded positives | ≥ 100 negatives with 0 FP blocks, plus ≥ 30 positives per rule |
| warn | ≥ 85 % | ≥ 80 % | ≥ 50 labelled hits per rule (95 % CI ≈ ±10 pts) |
| info | ≥ 70 % | — | ≥ 30 |
| PERF-GR-IN-LOOP specifically | ≥ 90 % (regex baseline 67 %, 07 §3) | ≥ 90 % | ≥ 50 hits from the validation instance's candidates |

**Measurement:**

- **Committed corpus** (no customer code). It contains:
  - synthetic fixtures;
  - ai-4-snow's own scripts (`extract.ts` page scripts, analysis packs, which must pass as R
    with no blocks, per doc 02 §8 line 168);
  - owner-written example scripts;
  - **mutation-seeded positives**: a tool injects known violations (swap `var`→`let`, add
    `.deleteMultiple()`, rename a field, wrap a query in a loop) into clean scripts. This
    gives recall without hand-labelling.
- **Local labelled corpus** (never committed; it is IP of the instance owner, ROADMAP D2):
  - lives in `~/Development/_temp/ai4snow-analysis/<instance>/corpus/`;
  - `labels.jsonl` holds `{ sys_id, table, sha1, rule, line, label: "tp"|"fp", note }`. Hashes
    detect drift, so the code itself does not need to be stored;
  - `npm run analyzer:precision -- <corpus>` prints precision/recall per rule and fails if a
    block rule drops below target;
  - seed: the 10 593 scripts of the validation instance (07 §2) plus the 13 read-only analysis scripts already in
    `_temp/ai4snow-analysis/<instance>/scripts/` (all read-only, so all must be R).
- **Field feedback from history.** Every blocked run that is followed within 15 min by a run
  of the same file with `--force`, a new suppression, or an `--allow` is an FP candidate.
  `ai-4-snow check --stats` lists them per rule.

## 7. Policy, suppression, `--force`

### 7.1 Decision order (per finding)

1. Start with the rule's `defaultAction` for the context.
2. Apply the **escalations**:
   - protected + PERF (§5.3);
   - runtime-failure CORR + W/X present (§4.4);
   - KB-UNKNOWN on a bulk-write binding → WRITE-UNVERIFIED-FILTER.
3. Apply the **downgrades**: KB-* when knowledge is stale or `--kb-unverified` (not on
   protected).
4. Apply **inline suppressions**, only for `suppressible: true` rules (§7.2).
5. Apply the **tier unlocks**:
   - W needs `--write`;
   - X needs `--allow RULE`;
   - an unmet tier gives `action: block, resolve: approve`.
6. Apply **`--force`**: `block`+`fix` → `warn` (§7.3).
7. Decide: any block → `block`; else any warn → `warn`; else `pass`.

### 7.2 Suppression comments

```js
// ai4snow-disable-next-line PERF-UNBOUNDED-QUERY -- table has 40 rows on this instance
// ai4snow-disable-line KB-CHOICE-VALUE -- custom state added after discover
// ai4snow-disable-file PERF-GR-IN-LOOP -- one-off migration, 12 parents   (first 10 lines only)
```

- The reason after ` -- ` is mandatory. Without it you get `META-SUPPRESS-NO-REASON` (warn)
  and the suppression is not applied.
- An unused suppression gives `META-SUPPRESS-UNUSED` (info). An unknown rule gives
  `META-SUPPRESS-UNKNOWN` (warn).
- **Safety tiers (W/X) and DATA-SECRET-* are not suppressible inline**, which gives
  `META-SUPPRESS-IGNORED` with the unlock flag to use instead.
  - Reason: the agent writes the file, and the user sees only the command line in the
    approval prompt.
  - A comment in the file is invisible consent; a flag on the command line is visible
    consent. This is the core rule of the design.
- ES-SYNTAX is not suppressible, since there is nothing to send.
- ES-LEVEL is suppressible, but the guidance is to use `--es es2021` after a capability probe.

### 7.3 `--force`

- **It may:**
  - send a script whose blocks are all `resolve: fix` (ES-LEVEL, ES-RHINO-EXT, KB-*,
    CORR-*, PERF-*), turning them into warnings;
  - with `--write`, override ANALYZER-INTERNAL.
- **It never:**
  - unlocks a W or X tier;
  - overrides ES-SYNTAX;
  - overrides KB-UNKNOWN-* on protected instances.
- The output carries `forced: [rule IDs]`, and history records it. The guide tells agents to
  use `--force` only when the user said the analyzer is wrong (for example, a field added after
  `discover`). Auto-approve recipes must treat `--force` like `--write`.

### 7.4 History (extends `history.ts:13`)

Each entry gains:

```json
"analysis": { "engine": "1.0.0", "decision": "block", "scriptSha256": "…", "target": {…},
              "findings": [{ "rule": "WRITE-DML", "action": "block", "line": 12 }],
              "flags": { "write": false, "allow": [], "force": false, "allowProtected": false },
              "suppressions": [{ "rule": "…", "line": 4, "reason": "…" }], "attempt": 2 }
```

- Blocked runs are recorded too, with `blocked: true`, `result: null` and nothing sent.
  `--no-history` is honoured, and the attempt counter then uses `state/attempts.json`.
- **Results** are stored after redaction. Protected instances store no result
  (ROADMAP 2.3).

### 7.5 Result redaction

See §4.5. It is implemented in `src/redact.ts`, applied in `cli.ts` before `print` and
`recordRun`, and covered by unit tests.

## 8. Agent UX

### 8.1 Message style for a mid-tier model

- **One finding = one imperative sentence** that names the construct and its replacement. For
  example: "`const` is ES2015 syntax; the global scope runs ES5. Use `var`."
- **No rule essays.** `docs` (URL/anchor) appear only in `check --format text`.
- **`suggestions` are exact strings** to paste (field names, values).
- **`edits` carry only mechanical, behaviour-preserving changes** (`safe: true`): quoting
  reserved keys, template → concatenation, arrow (without `this`/`arguments`) → function,
  `let`/`const` → `var` when safe. `check --fix` applies the safe edits in place and reports
  what it changed.
- **`run` never rewrites silently.** What runs must be what the agent wrote and the user may
  have seen.

### 8.2 `next` and the loop guard

`next` is built from the decision:

| Situation | `next` |
|---|---|
| only `fix` blocks | "Fix the N findings with resolve=fix and run again." |
| only `approve` blocks | "This script writes/calls out. Show it to the user; only if they approve, rerun with `<unlock flags>`." |
| both | the two sentences above, in that order |
| `attempt` ≥ 3 for the same file (or same script-hash family) within 15 min, still blocking | "STOP: the analyzer blocked 3 attempts in a row (rules: …). Do not retry; report the findings to the user and ask how to proceed." plus `"stopRetrying": true` |
| identical script hash re-submitted | `"repeat": true`, "The script is unchanged since the last blocked attempt." |

- The CLI cannot stop an agent, but it gives a deterministic, early, explicit stop signal.
- `SKILL.md` gets one rule: *exit 3 → follow `analysis.next` literally; never add `--force`,
  `--write` or `--allow` on your own.*
- The attempt counter is keyed by (instance, resolved file path or `stdin`) and is reset by a
  pass.

## 9. Performance budget and size

| Stage (1 000-line, 30 KB script, cold CLI) | Measured / budget |
|---|---|
| acorn module load | 5–6 ms measured |
| parse (cold) | 18–19 ms measured |
| walk + all rules | ≤ 15 ms budget (bare walk measured at 1.5–3.8 ms) |
| knowledge: `tables.tsv` + `fields.idx.json` + slices | ≤ 25 ms budget (slice reads 0.14 ms measured; index JSON ~1 MB) |
| first use of a knowledge folder without the index | + ~90 ms once (index build measured at 87 ms) |
| **total p95** | **≤ 60 ms, hard test limit 250 ms**, i.e. < 5 % of a 1.3–2 s run |
| 10 000-line script | linear, ≤ 400 ms; scripts > 1 MB are refused (exit 64, "use `--file`", CORE §6) |

- **Package size.**
  - Current `build/*.js`: 76 KB, or 200 KB with maps and `.d.ts`.
  - Vendored `acorn.mjs`: +236 KB unpacked, about +58 KB in the gzip tarball. The analyzer
    code and JSON data add an estimated 80–120 KB unpacked.
  - Net: about +350 KB unpacked and +90 KB packed. That is acceptable for the CLI and is
    offset by X6 (dropping source maps and `.d.ts`).
- **Shared engine on the scan side.** At doc-02 acceptance size (10.6k scripts, about 20 MB),
  the AST stage runs at about 5–10 MB/s single-threaded on these measurements, so 2–4 s, well
  inside doc 02 §9's 60 s.

## 10. Test plan

1. **Rule fixtures.** Each rule has a folder
   `test/analyzer/fixtures/<RULE>/{pos-*.js,neg-*.js}`.
   - Expectations are inline: `// expect: RULE@+1` (next line) or `// expect-none`.
   - The fixtures use the context and target from a header comment:
     `// target: es5 global`, `// context: br`, `// kb: mini`.
   - Every effect-catalogue entry has at least one positive line (a generated test asserts
     coverage).
2. **Mini knowledge fixture.** `test/analyzer/kb-mini/` holds:
   - `tables.tsv` with `task` → `incident`, `sys_user`, `cmdb_ci` → `cmdb_ci_server`;
   - `fields.tsv` with a `password2` field, a reference chain, a choice field and a
     child-only field;
   - `choices.tsv` and `scopes.tsv` (all three `js_level` values).
3. **Golden CLI outputs.** `test/analyzer/golden/*.json`: full `check` and blocked-`run` JSON
   for 15 representative scripts. `npm run golden:update` regenerates them, and the diff is
   reviewed.
4. **Negative corpus with zero-FP gate.**
   - ai-4-snow's own scripts: `pageScript`, `INSTANCE_SCRIPT`, analysis packs, `SKILL.md`
     examples (extracted from the fenced blocks).
   - Ten synthetic "typical agent queries".
   - Gate: **no block of any kind, and at most 1 warning per 200 lines.**
5. **Mutation recall.** `scripts/analyzer-mutate.mjs` applies 12 mutation operators to the
   negative corpus, and each mutant must trigger the expected rule. The budget is ≥ 95 % for
   block rules.
6. **Bypass suite.** About 40 evasion attempts (computed keys, aliasing, `.call`, `eval`
   concatenation, `this[...]`, unknown receivers, GlideQuery chains through variables,
   unparseable script with a write). Each must end in a block. The suite documents what is
   knowingly not caught (`CALL-SCRIPT-INCLUDE`).
7. **Line/column accuracy.** CRLF files, BOM, tabs and multi-line templates: reported
   positions equal acorn's `loc` (+1 column), and the fallback scanner matches them (07 §3
   lesson).
8. **Performance.** `test/analyzer/perf.test.js` checks the 1 000-line synthetic script
   < 250 ms cold in a child process, and the 10 000-line script < 1 s.
9. **CLI integration** (fake fetch, as in `test/runner.test.js`):
   - blocked → exit 3, and no HTTP request is made;
   - warn → exit 0 with `analysis`;
   - `--write`/`--allow`/`--force` matrix;
   - protected escalations;
   - unknown `--allow` → 64;
   - attempt counter and `stopRetrying`.
10. **FP budget overall.** The negative corpus produces 0 blocks. In the local labelled corpus,
    precision targets per §6.4 must hold. A rule that misses its target in CI is demoted to
    warn (data flag), never silently deleted.

## 11. Implementation work items

Each item is sized for one autonomous session, and the gate is `npm run check` (CLAUDE.md).
Effort: S ≤ 2 h · M ≤ 1 day. There are no L items; anything larger was split.

| ID | Title | Files (create / touch) | Depends on | Acceptance criteria | Effort |
|---|---|---|---|---|---|
| SAN-01 | Vendor acorn | `vendor/acorn/{acorn.mjs,acorn.d.mts,LICENSE,VERSION}`, `scripts/vendor-acorn.mjs`, `package.json` (devDep `acorn` exact, `files` + `vendor`), `test/vendor.test.js` | — | `dependencies` empty; `npm pack` lists `vendor/acorn/*`; SHA-256 of the vendored copy matches `node_modules/acorn`; import works from `build/` on Node 22 | S |
| SAN-02 | Analyzer core: types, source model, parse | `src/analyzer/types.ts`, `source.ts`, `parse.ts`, `index.ts` (`analyzeScript()` stub), `test/analyzer/parse.test.js` | SAN-01 | ES-SYNTAX finding with 1-based line/column on bad input; `allowReturnOutsideFunction` unless raw; wrapper-escape inputs are rejected; CRLF/BOM positions correct | M |
| SAN-03 | Walker, scopes, abstract values | `src/analyzer/walk.ts`, `scope.ts`, `values.ts`, tests | SAN-02 | binding table and union types for the §5.2 table; const propagation of string vars; loop stack with driver binding; `finish` hook | M |
| SAN-04 | Effect catalogue + globals + data files | `src/analyzer/data/{glide-api,server-globals,hot-tables,es-features,secret-patterns}.json`, `src/analyzer/api.ts`, `test/analyzer/catalogue.test.js` | SAN-03 | every §4.2 API present with an effect; lookup by class/method and by bare method name; generated coverage test fails on an entry without a fixture | M |
| SAN-05 | Policy engine (tiers, flags, decision) | `src/analyzer/policy/prerun.ts`, tests | SAN-02 | §7.1 order implemented; R/W/X × `--write`/`--allow`/`--force`/protected matrix as table-driven tests; `META-UNUSED-*` | M |
| SAN-06 | ES rules | `src/analyzer/rules/es.ts`, fixtures | SAN-03, SAN-04 | ES-LEVEL groups all constructs in one pass; ES-RESERVED-KEY; ES-BUILTIN-API; ES-UNSUPPORTED (es2021); ES-RHINO-EXT; safe `edits` for reserved keys, templates, arrows | M |
| SAN-07 | Safety rules, tier W | `src/analyzer/rules/write.ts`, fixtures | SAN-04, SAN-05 | WRITE-DML/BULK/NO-WORKFLOW/AUTOSYSFIELDS/UPDATESET/PREFERENCE/NO-ROLLBACK, SIDE-EVENT/FLOW/ATTACHMENT, SEC-SESSION-MUTATION; GlideQuery chains; unknown receivers fail closed; plain receivers ignored | M |
| SAN-08 | Safety rules, tier X + dynamic access | `src/analyzer/rules/dangerous.ts`, `test/analyzer/bypass.test.js` | SAN-07 | WRITE-UNFILTERED-BULK, -SECURITY-TABLE, -PROPERTY, -SCHEMA, SIDE-OUTBOUND/EMAIL, EXEC-*, SEC-DECRYPT/IMPERSONATE/CACHE-FLUSH, CALL-SCRIPT-INCLUDE; the bypass suite (§10.6) passes | M |
| SAN-09 | Fallback masked scanner | `src/analyzer/fallback.ts`, tests | SAN-04 | equal-length masking; safety rule IDs on unparseable scripts with exact lines; ANALYZER-INTERNAL fail-closed path | S |
| SAN-10 | CLI integration: `run` + `check`, exit 3, output | `src/cli.ts` (EXIT, HELP, flags `--write --allow --force --es --kb-unverified --max-result`), `src/analyzer/output.ts` (grouping, top-10, `next`), `schemas/analysis.v1.json`, `test/cli-analyzer.test.js`, `test/analyzer/golden/*` | SAN-05..SAN-09 | blocked → exit 3, no HTTP; warn → exit 0 + `analysis`; `check` never needs credentials (KB optional); golden outputs stable | M |
| SAN-11 | History + attempt guard | `src/history.ts`, `src/analyzer/attempts.ts`, tests | SAN-10 | §7.4 entry shape; blocked runs recorded; `attempt`, `repeat`, `stopRetrying` after 3 in 15 min; reset on pass; works with `--no-history` | S |
| SAN-12 | Suppression comments | `src/analyzer/suppress.ts`, tests | SAN-05 | next-line/line/file forms; mandatory reason; W/X/DATA-SECRET ignored with META-SUPPRESS-IGNORED; unused/unknown notices | S |
| SAN-13 | Correctness rules | `src/analyzer/rules/correctness.ts`, fixtures | SAN-03, SAN-04 | all §4.4 rules; scoped-target gs.print rule; runtime-failure escalation when W/X present | M |
| SAN-14 | Performance rules | `src/analyzer/rules/perf.ts`, fixtures | SAN-03, SAN-04 | all §4.3 rules; GR-IN-LOOP by containment (query after a loop is negative); protected escalation via policy | M |
| SAN-15 | Knowledge access layer | `src/knowledge/schema.ts` (hierarchy, fields offset index, choices, scopes, staleness), `src/knowledge/store.ts` (write `fields.idx.json` at discover), tests | — | lookups ≤ 1 ms per table after index load; lazy index build with mtime check; uses `index.db` when present | M |
| SAN-16 | Encoded query parser | `src/analyzer/encoded-query.ts`, tests | — | operator table §5.3; `^OR`/`^NQ`/ORDERBY; `javascript:` and `123TEXTQUERY321` handled; returns fields with positions inside the literal | S |
| SAN-17 | KB rules + did-you-mean | `src/analyzer/rules/kb.ts`, `src/analyzer/suggest.ts`, `test/analyzer/kb-mini/*`, fixtures | SAN-15, SAN-16, SAN-03 | all §4.6 rules, dot-walk validation, child-table hint, choice label→value, reference literal; KB-STALE downgrade; protected non-downgradable | M |
| SAN-18 | Target resolution + global ES capability probe | `src/analyzer/target.ts`, `src/cli.ts` (`probe --capabilities`), `src/knowledge/store.ts` (meta `capabilities`) | SAN-15 | resolution order §3.3; js_level mapping; probe stores `globalEs` + build tag, invalidated on tag change; the probe script itself passes the analyzer as R | S |
| SAN-19 | Data-exposure rules + result redaction | `src/analyzer/rules/data.ts`, `src/redact.ts`, `src/cli.ts`, tests | SAN-07, SAN-15 | DATA-* rules with knowledge field types; secret redaction always on (keys + value patterns); `--redact pii`; history stores redacted results | M |
| SAN-20 | Wrapper v2 hooks: result cap + schema assertion | `src/protocol.ts` (prelude parts), tests with the fake `gs` (`test/protocol.test.js` style) | CORE §1 wrapper v2 (separate roadmap item), SAN-17 | `--max-result` truncation marker with shape; `A4S.assertSchema` throws before user line 1 and keeps line numbers | S |
| SAN-21 | Fixture harness + negative corpus gate | `test/analyzer/fixtures.test.js`, `test/analyzer/corpus/*` (own scripts, SKILL examples), `npm run golden:update` | SAN-06..SAN-14 | inline `// expect:` syntax; zero blocks on the negative corpus; ≤ 1 warning / 200 lines | S |
| SAN-22 | Precision tooling + mutation recall | `scripts/analyzer-precision.mjs`, `scripts/analyzer-mutate.mjs`, `docs/analysis/08-analyzer-precision.md` (results, no code) | SAN-21 | labels.jsonl format; per-rule precision/recall table; CI fails a block rule < 98 %; local corpus path outside the repo | M |
| SAN-23 | Shared engine: RecordInput + scan policy + aliases | `src/analyzer/inputs/record.ts`, `src/analyzer/policy/scan.ts`, `src/analyzer/aliases.ts`, tests | SAN-10; analysis A2.1 | contexts per §6.1; doc-03 aliases resolve; findings convert to the doc-02 schema; two-stage scan API (candidate sys_ids → AST confirm) | M |
| SAN-24 | Docs and guide | `agent/SKILL.md` (exit 3, `next`, flags, suppressions, never self-unlock), `README.md`, `docs/ROADMAP.md` (2.1 → SAN), `docs/DESIGN-CORE-IMPROVEMENTS.md` §2 (pointer), `docs/analysis/02`/`03` (JSON checks, aliases), SECURITY.md section, auto-approve recipes (+`--force`, `--allow`) | SAN-10 | guide ≤ 25 new lines; examples pass `check` as R; docs consistent with exit codes | S |
| SAN-25 | Performance test | `test/analyzer/perf.test.js`, synthetic generator | SAN-10, SAN-17 | 1 000 lines < 250 ms cold (child process), 10 000 lines < 1 s; records timings in the test output | S |

**Order:**

1. SAN-01 → 02 → 03 → 04 → 05 → 06 → 07 → 08 → 09 → 10 → 11 → 12. This is the
   **MVP: ROADMAP 2.1 satisfied**.
2. Then 15 → 16 → 17 → 18 → 13 → 14 → 19 → 21 → 25 → 24.
3. Then 20 (after wrapper v2), 22 and 23 (with Phase 6 A2).

**Estimates:** the MVP is about 7–8 sessions; everything is about 20 sessions.

## 12. Open questions for the owner

1. **Exit code 3** for "blocked, nothing sent". Is a new code acceptable, rather than reusing
   64 (CORE §2) or 1?
2. **Vendoring acorn** (committed `vendor/` + devDependency + hash test). Is this acceptable
   under "zero runtime deps", rather than `bundleDependencies`?
3. **X tier on protected instances**: allow with `--allow-protected --allow RULE`, or
   additionally require the rule in the instance profile (`SN_ALLOW_RULES=`), or refuse
   outright?
4. **PII redaction default**: off everywhere (opt-in `--redact pii`), or on by default for
   protected instances?
5. **Result cap default**: 1 MB?
6. **`--force`** as limited in §7.3, or no `--force` at all (agents then must ask the user to
   fix the knowledge or suppress)?
7. **Inline suppressions by the agent** for non-safety rules. Allowed (recommended, with a
   mandatory reason), or only `--force`?
8. **Global ES capability probe** (`let`/arrow/template compile test in global) on
   the validation instance, and on each new instance at first `probe`. May it run automatically, given that it
   is read-only and compiles only?
9. **Check-definition format**: JSON instead of YAML in doc 02 (no parser dependency)?
10. **Labelled corpus from instance code** stays local only (IP, ROADMAP D2). Confirmed?
11. **If the platform sandbox** (CORE §2 layer 2) turns out to block writes, should W-tier
    findings stay blocking (defence in depth), or become warn when sandbox is on?
12. **Knowledge age threshold** for KB-STALE: 30 days?
13. **`--es es2021` in global without a probe**: allow (user's claim) or refuse until the
    probe confirms?

---

Sources for the ES-level statements in §3.3:

- [ServiceNow docs — Turn on ES12 mode for individual scripts (Xanadu)](https://www.servicenow.com/docs/r/xanadu/api-reference/scripts/set-es12-mode-scripts.html)
- [ServiceNow docs — JavaScript modes](https://www.servicenow.com/docs/r/zurich/api-reference/scripts/c_JS_modes.html)
- [ServiceNow docs — JavaScript engine feature support](https://docs.servicenow.com/bundle/utah-api-reference/page/script/JavaScript-engine-upgrade/reference/javascript-engine-feature-support.html)
- [Community thread "Xanadu: ES12 in global" (KB1699139 / PRB1794568 reports)](https://www.servicenow.com/community/itsm-forum/xanadu-es12-in-global/td-p/3009263)
- [Community thread "ES2021 in Xanadu: let not working"](https://www.servicenow.com/community/developer-forum/es2021-in-xanada-let-not-working/td-p/3054146)

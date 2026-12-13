# ai-4-snow — design: instance analysis and documentation

> **Superseded in part** by the [senior review](reviews/00-SUMMARY.md) (applies to `analysis/01…07` too): the whole scope is open until OD-13 (R-20: one engine, ROADMAP 4.4 packs dropped); §8 and §11 Q4, live checks on protected profiles, wait for OD-11 (R-23), and `--allow-protected` also needs `--reason` (R-26).\
> **Read with** [DECISIONS.md](DECISIONS.md) (binding decisions) and [BACKLOG.md](BACKLOG.md) W7 (the items that implement it).

Date: 2026-12-12 · Status: design only (no code) · Builds on the existing instance knowledge
(`discover` / `kb`, see [DESIGN-REVIEW.md](DESIGN-REVIEW.md)).

## 0. Detailed specifications

This file is the overview. The detailed designs:

| Doc | Content |
|---|---|
| [analysis/01-snapshot.md](analysis/01-snapshot.md) | L0 snapshot: full dataset catalogue, redaction, code export, extraction & incremental algorithms, SQLite index, CLI, acceptance |
| [analysis/02-check-engine.md](analysis/02-check-engine.md) | L1 check format, logic types, severity/priority, finding schema, baseline/suppressions, execution |
| [analysis/03-check-catalogue.md](analysis/03-check-catalogue.md) | ~60 concrete checks across 7 packs with logic, evidence, false positives, fixes |
| [analysis/04-documentation.md](analysis/04-documentation.md) | L2 page templates (section → source), diagrams, AI work packets, cache, budget, quality rules |
| [analysis/05-diff-drift.md](analysis/05-diff-drift.md) | L3 keys, matching across instances, change classes, outputs |
| [analysis/06-operations-and-quality.md](analysis/06-operations-and-quality.md) | load policy, privacy, failure/recovery, storage, testing strategy, performance budgets, detailed delivery plan, risks |
| [analysis/07-validation-instance.md](analysis/07-validation-instance.md) | live validation: schema corrections, measured timings and precision, false-positive patterns, new checks, `instance-scan` logic type |

Core prerequisites (wrapper v2, read-only mode, session reuse, output contract v2) are in
[DESIGN-CORE-IMPROVEMENTS.md](DESIGN-CORE-IMPROVEMENTS.md).

## 1. Goal

Point ai-4-snow at any ServiceNow instance and get, repeatably:

1. **Knowledge** — a complete, machine-readable snapshot of the instance's configuration
   (exists today for schema + code index; extended here).
2. **Analysis** — evidence-backed findings: health, security, performance, code quality,
   customization / upgrade readiness, integrations, data quality.
3. **Documentation** — human-readable Markdown describing what the instance *is*: its
   applications, data model, processes, integrations, code and security model.
4. **Change over time** — what changed since the last snapshot, and how two instances differ
   (dev vs test vs prod).

Readers: the developer working on the instance, the AI agent writing scripts for it,
reviewers/architects, and onboarding colleagues.

## 2. Principles

- **Read-only, metadata-first.** Analysis never writes to the instance. Business records are
  only *counted or aggregated*; record content is never copied into outputs.
- **Evidence or it did not happen.** Every finding and every AI-written sentence about the
  instance links to its evidence (table + sys_id, query, or the knowledge file row).
- **Deterministic core, AI on top.** Checks and generated reference pages are deterministic
  and reproducible. AI (the user's agent — Copilot, Claude, …) adds narrative, prioritisation
  and deep dives. **The CLI contains no LLM and needs no API key** — it prepares work
  packets; the agent writes the prose (agent-neutral, no MCP).
- **Pay once.** AI-written parts are cached by a content hash of their inputs; a rerun only
  re-summarises objects that changed.
- **Gentle on the instance.** Bounded queries, GlideAggregate for counts, windowed paging,
  1 session on protected instances, optional throttle, never full scans of huge tables.
- **Offline whenever possible.** Most checks run on the local snapshot, not on the instance.

## 3. Architecture

```
                 ┌──────────────── instance (read-only) ────────────────┐
                 │  metadata tables · code bodies · logs/stats (aggr.)  │
                 └───────────────▲──────────────────────▲───────────────┘
                                 │ discover (L0)        │ live checks (L1b)
┌────────────────────────────────┴──────────┐  ┌────────┴─────────────────┐
│ L0 Snapshot  knowledge/<instance>/<date>/ │  │ L1 Check engine          │
│  metadata TSV + code/ bodies + index.db   │──►  offline checks (L1a)    │
└──────────────┬────────────────────────────┘  │  live checks    (L1b)    │
               │                               └────────┬─────────────────┘
               │                                        │ findings.json
               ▼                                        ▼
┌──────────────────────────────┐   ┌──────────────────────────────────────┐
│ L3 Diff  snapshot↔snapshot   │   │ L2 Documentation  out/<instance>/    │
│          instance↔instance   │   │  generated pages + AI packets/cache  │
└──────────────────────────────┘   └──────────────────────────────────────┘
```

## 4. L0 — Snapshot (extend today's knowledge)

### 4.1 Datasets

Existing: scopes, tables, fields, choices, relations, script includes, business rules,
client scripts, UI actions, scripted REST, flows, relationships, plugins.

| Group | Add | Source tables |
|---|---|---|
| Data model | dictionary overrides, reference qualifiers, dependent fields, m2m flag, indexes, table row counts (aggregate) | `sys_dictionary_override`, `sys_dictionary`, `sys_index`, GlideAggregate per table (bounded list) |
| Security | ACLs (type, operation, roles, condition/script flag, admin_overrides), roles + containment, groups→roles, high-privilege role holders (counts), cross-scope privileges, application access settings | `sys_security_acl`, `sys_security_acl_role`, `sys_user_role`, `sys_user_role_contains`, `sys_group_has_role`, `sys_user_has_role` (aggregate), `sys_scope_privilege`, `sys_db_object` access fields |
| Logic | UI policies (+actions), data policies, script actions, events registry, notifications, scheduled jobs, fix scripts, processors, UI pages/macros, SP widgets, transform maps, workflows | `sys_ui_policy*`, `sys_data_policy2`, `sysevent_script_action`, `sysevent_register`, `sysevent_email_action`, `sysauto*`, `sys_script_fix`, `sys_processor`, `sys_ui_page`, `sp_widget`, `sys_transform_map`, `wf_workflow` |
| Flow Designer | flows, subflows, actions, triggers (table/condition) | `sys_hub_flow`, `sys_hub_action_type_definition`, `sys_hub_trigger_instance` |
| Integrations | outbound REST/SOAP messages, scripted REST resources, import sets/data sources, MID servers, OAuth profiles (names only), email accounts (names only) | `sys_rest_message(_fn)`, `sys_soap_message`, `sys_ws_operation`, `sys_data_source`, `ecc_agent`, `oauth_entity` |
| Platform | properties (**non-secret only**: exclude `password2`, encrypted and names matching secret/password/token/key), nodes, store apps + versions, upgrade history, skipped/customized OOB records | `sys_properties`, `sys_cluster_state`, `sys_store_app`, `sys_upgrade_history(_log)` |
| Change history | update sets (state, app, counts, dates), customer updates per app/type | `sys_update_set`, `sys_update_xml` (aggregate) |

### 4.2 Code bodies (opt-in `--with-code`)

`code/<scope>/<type>/<name>.<sys_id>.js` for script includes, business rules, client scripts,
UI actions, script actions, scheduled jobs, fix scripts, scripted REST resources, UI policy
scripts, transform scripts, SP widget server/client scripts. Each file carries a header
comment with table, sys_id, scope, `sys_updated_on`, hash. Scope filter (`--scopes x_acme_*`)
keeps it bounded. Enables offline static analysis, grep by agents, and diffs.

### 4.3 Storage

- `knowledge/<instance>/<timestamp>/` immutable snapshots + `latest` pointer; retention N=5.
- TSV per dataset (grep-friendly) + `index.db` (node:sqlite, FTS) for fast lookups.
- `meta.json`: build tag, timing, counts, warnings, dataset versions, scope filter.

## 5. L1 — Check engine

### 5.1 Check definition (declarative, shipped in the package, user-extensible)

```yaml
id: CODE-BR-CURRENT-UPDATE
title: Business rule calls current.update()
category: code-quality          # health|security|performance|code-quality|upgrade|integration|data-quality
severity: high                  # info|low|medium|high|critical
kind: offline                   # offline (snapshot) | live (script on the instance)
applies: business_rules
match: { code_regex: "current\\.update\\s*\\(" , when: [before, after] }
rationale: Recursion and double updates; use before-rules to set values instead.
fix: Move the assignment to a before rule, or use setWorkflow(false) only with care.
```

Offline checks query the snapshot (SQL over `index.db` or code regex/AST over `code/`).
Live checks are ES5 scripts in the package with a fixed output contract
(`{ findings: [{object, evidence, metric}] }`), bounded and read-only.

### 5.2 Finding format (`findings.json`, JSON Schema in the package)

`{ check, severity, category, object: {table, sys_id, name, scope}, evidence, metric?,
recommendation, firstSeen, status: new|open|fixed }` — status computed against the previous
run, so reports show trends.

### 5.3 Initial check catalogue (v1)

| Pack | Offline (snapshot) | Live (aggregates only) |
|---|---|---|
| health | inactive code still referenced; scheduled jobs on missing tables | syslog errors last 24 h by source (top 20); failed scheduled jobs; email send errors; MID servers down; long-running transactions; stuck events queue |
| security | ACLs with script and no role; tables without read ACL; roles granting admin implicitly; client-callable script includes without ACL; public UI pages/processors; insecure properties (from allow-list) | admin / security_admin holders (count, inactive >90 d); users with roles but locked out; elevated-privilege usage |
| performance | query business rules with GlideRecord; client scripts with sync GlideAjax/GlideRecord; GlideRecord in loops; missing `setLimit` on unbounded loops; display BRs doing heavy queries | slowest transactions (`syslog_transaction` aggregate); slow query patterns; largest tables; tables without indexes on hot query fields |
| code-quality | `current.update()` in BRs; hardcoded sys_ids/URLs/emails; `eval`/`GlideEvaluator`; `gs.sleep`; empty catch; dead code (unreferenced script includes); duplicate code (hash) | — |
| upgrade | customized OOB records; skipped records from last upgrade; deprecated APIs (list per family); ES5-only syntax in ES12 scopes and vice versa | — |
| integration | inventory of inbound/outbound endpoints, auth types, MID usage | recent outbound REST errors (aggregate) |
| data-quality | — | orphan references (sampled), duplicate CIs by name (aggregate), mandatory fields empty (counts) |

### 5.4 Execution

`ai-4-snow analyze -i X --packs health,security [--scopes x_acme_*] --out <dir>` →
`findings.json` + `findings.md` (grouped by severity, with evidence links to the
instance: `https://<host>/<table>.do?sys_id=…`). Live checks run in one session,
sequentially, each with its own time budget; offline checks need no instance access.

## 6. L2 — Documentation

### 6.1 Output (Markdown, written to a folder the user chooses — ideally its own git repo)

```
<out>/<instance>/
  README.md                 instance overview: build, plugins, apps, size, integrations, findings summary
  applications/<scope>.md   per app: purpose, tables + ERD, processes, code inventory, roles/ACL
                            matrix, properties, jobs, notifications, integrations, change history
  tables/<table>.md         reference page (= kb table, plus overrides, ACLs, row count, AI summary)
  processes/<name>.md       lifecycle narratives (state model + rules + flows), AI-written, sourced
  integrations.md           inbound/outbound endpoints, data sources, MID, auth types
  security.md               roles, ACL summary, privileged access, risky settings
  findings.md               latest analysis, trends
  glossary.md               labels ↔ technical names
```

### 6.2 Two kinds of content

| | Generated (deterministic) | AI-authored |
|---|---|---|
| What | tables, fields, ERDs, inventories, matrices, counts, findings | purpose paragraphs, code summaries, process narratives, architecture overview |
| Who | the CLI (`ai-4-snow document`) | the user's agent, guided by the skill |
| Rerun cost | free | only objects whose input hash changed |
| Marking | plain | `<!-- ai: generated from <inputs> hash=<h> -->` + "AI-generated" badge |

### 6.3 The AI hand-off (no LLM in the CLI)

1. `ai-4-snow document -i X --out <dir>` writes all generated pages and, for every slot that
   needs prose, a **work packet** in `<dir>/.ai4snow/todo/*.json`: the slot location, the
   inputs (e.g. script body + table schema + related rules), the instructions, a token
   estimate, and the input hash.
2. The skill tells the agent: `ai-4-snow document todo --next` → read the packet → write the
   prose into the slot → `ai-4-snow document done <id>`. Agents work through packets in
   priority order and within a budget (`--budget` in estimated tokens; custom scopes first).
3. Cache: `<dir>/.ai4snow/cache.json` maps input hash → slot; unchanged objects are skipped
   on the next run.

### 6.4 Diagrams

Mermaid `erDiagram` per application (tables of the scope + first-degree external references;
>30 nodes → split by sub-area); Mermaid `stateDiagram` for state fields with choices and
the rules that move them (process pages). GitHub, VS Code and most viewers render Mermaid.

## 7. L3 — Diff and drift

- **Snapshot ↔ snapshot** (same instance): tables/fields/choices added, removed, changed;
  code changed (hash), new/removed ACLs, roles, properties, plugin/app versions; findings
  new/fixed. Output `diff.md` + JSON.
- **Instance ↔ instance** (`kb diff dev test`): configuration drift for promotions and
  upgrades — "what exists in dev but not in test", code that differs, app version skew.
- Feeds the documentation's "change history" sections.

## 8. Load, safety and privacy

- Read-only scripts only (enforced by the read-only mode from the roadmap; analysis scripts
  are reviewed files shipped in the package).
- Protected instances: explicit `--allow-protected`, 1 session, throttle between pages,
  live packs opt-in per pack.
- Bounded queries: time windows on log tables (`sys_created_on>=…`, indexed), `setLimit`,
  GlideAggregate for counts, sampled data-quality checks.
- No record content: outputs hold counts, sys_ids, names of configuration records; property
  values only from an allow-list; secrets never read.
- Sizing (the validation instance): metadata snapshot ~40 MB/~2 min today; with ACLs/logic/integrations
  est. +30 MB/+1–2 min; `--with-code` for all scopes est. 100–200 MB → default to custom
  scopes only.

## 9. Agent experience

The skill gains three workflows: **Answer** (kb lookup → script → answer, today),
**Analyze** (`analyze` → read `findings.md` → deep-dive the top items with ad-hoc read-only
scripts → summarise with evidence links), **Document** (`document` → work packets → prose →
`done`). Each is a short recipe in the guide; all outputs are files, so any agent works.

## 10. Delivery plan (summary — detailed plan with sizes and exit criteria in 06 §7)

| Step | Content | Depends on |
|---|---|---|
| A1 | Snapshot v2: datasets 4.1, immutable snapshots, `index.db` | — |
| A2 | Check engine + finding schema + offline packs (code-quality, upgrade, security-offline) | A1, `--with-code` |
| A3 | Live packs (health, performance, security-live, data-quality) | read-only mode (ROADMAP P2) |
| A4 | `findings.md` report with trends | A2 |
| D1 | `document`: generated pages (README, applications, tables, integrations, security, glossary) + ERDs | A1 |
| D2 | AI work packets + cache + skill workflow | D1 |
| D3 | Process pages (state diagrams + narratives) | D2 |
| X1 | `kb diff` snapshot↔snapshot, instance↔instance | A1 |

## 11. Open questions for the owner

1. Primary audience of the documentation — developers only, or also consultants/customers
   (changes tone and depth)?
2. Output location — a separate git repo per instance/customer (recommended: history and
   review for free), or inside the config folder?
3. Default scope — all applications, or custom scopes, the employer's included (`x_acme_*`),
   with platform tables documented only when referenced?
4. May live checks run on protected (production) instances at all, and in which time window?
5. Documentation language — English only?

# Analysis design 03 — Check catalogue v1

Part of [DESIGN-INSTANCE-ANALYSIS.md](../DESIGN-INSTANCE-ANALYSIS.md). Design only.
Format and engine: [02-check-engine.md](02-check-engine.md).

Legend — **Kind**: O = offline (snapshot), L = live (bounded read-only script).
**Sev**: C critical · H high · M medium · L low · I info. **Conf**: confidence.
**Needs**: snapshot features (`code` = `--with-code`). *(verify)* = table/field to confirm live —
checked on 2026-12-12, see [07-validation-ven03019.md](07-validation-ven03019.md) (§1 schema, §3
measured precision, §4 false-positive patterns, §5 new checks); 07 takes precedence.

Every check lists: logic, evidence attached, known false positives (FP), recommendation.

---

## 1. Code quality (`code-quality`)

| ID | Kind | Sev | Conf | Needs | Logic | Evidence | FP / notes | Recommendation |
|---|---|---|---|---|---|---|---|---|
| CODE-BR-CURRENT-UPDATE | O | H | H | code | regex `current\.update\s*\(` in active before/after BRs | line, snippet | intentional after-rule updates with `setWorkflow(false)` → confidence M | set fields in a before rule; avoid updating `current` in after rules |
| CODE-GR-IN-LOOP | O | M | M | code | AST: `new GlideRecord` / `.query()` inside `while(x.next())` / `for` body | outer + inner line | small bounded loops | collect keys, query once with `IN`; use GlideAggregate |
| CODE-UNBOUNDED-QUERY | O | M | M | code | AST: `query()` followed by `while(next())` without `setLimit` and without an equality on an indexed/unique field | line | lookups by unique key | `setLimit`, query by key, or `get()` |
| CODE-HARDCODED-SYSID | O | L | H | code | regex `['"][0-9a-f]{32}['"]` not in a comment | line, value | well-known OOB ids (allow-list) | system properties or lookups by name |
| CODE-HARDCODED-URL-EMAIL | O | L | H | code | regex for `https?://` hosts and e-mail addresses | line | docs links in comments (comments stripped first) | properties / connection & credential aliases |
| CODE-EVAL | O | H | H | code | regex `\beval\s*\(` / `GlideEvaluator` | line | — | remove dynamic evaluation |
| CODE-GS-SLEEP | O | M | H | code | regex `gs\.sleep\s*\(` | line | — | asynchronous patterns, events, flows |
| CODE-EMPTY-CATCH | O | L | H | code | AST: `catch` with empty block | line | — | log with context or rethrow |
| CODE-GS-LOG-GLOBAL | O | L | M | code | `gs.log(` in scoped code / excessive logging in BRs | count per object | — | `gs.info/debug` with levels |
| CODE-DEAD-SCRIPT-INCLUDE | O | L | M | code | SI `api_name`/`name` not referenced in any code file, UI action, ACL script, REST resource, flow (string search) | reference count = 0 | called dynamically by name → confidence M | verify and deactivate |
| CODE-DUPLICATE | O | L | M | code | identical normalized hash across ≥ 2 objects (> 20 lines) | list of duplicates | generated code | extract into a script include |
| CODE-INACTIVE-REFERENCED | O | M | H | code | inactive SI referenced by active code | referencing objects | — | reactivate or remove references |
| CODE-ES-LEVEL-MISMATCH | O | M | H | code | ES2015+ syntax (AST parse fails in ES5 mode) in a scope whose `js_level` is ES5 / global | parse error | — | rewrite in ES5 or move to an ES12 scope |
| CODE-CURRENT-IN-ASYNC | O | M | M | code | async BR reading `previous` | line | — | `previous` is null in async rules |

## 2. Performance (`performance`)

| ID | Kind | Sev | Conf | Needs | Logic | Evidence | FP / notes | Recommendation |
|---|---|---|---|---|---|---|---|---|
| PERF-QUERY-BR-HEAVY | O | M | M | code | query BRs (`action_query=true`) whose code contains GlideRecord/GlideAggregate | line | — | precompute, cache in session, use simple conditions |
| PERF-DISPLAY-BR-HEAVY | O | M | M | code | display BRs with > 2 queries | count | — | move to GlideAjax on demand |
| PERF-CLIENT-SYNC | O | H | H | code | client scripts with `getXMLWait`, `GlideRecord` (client), synchronous `GlideAjax` | line | — | async GlideAjax, `g_scratchpad` |
| PERF-CLIENT-ONCHANGE-NOGUARD | O | L | M | code | onChange without `if (isLoading` guard | line | — | add guard |
| PERF-MANY-BR-ON-TABLE | O | M | H | — | > 30 active BRs on one table incl. parents (from `business_rules`) | count, list | task-based tables naturally high → threshold per table class | consolidate |
| PERF-SLOW-TRANSACTIONS | L | M | H | — | `syslog_transaction` last 24 h: top 20 URLs by `response_time` p95, GlideAggregate by url (verify fields) | url, count, avg/max ms | — | profile the top pages/APIs |
| PERF-SLOW-QUERIES | L | M | M | — | `sys_query_pattern` (verify) top 20 by total time | table, pattern hash, time | — | index or rewrite the query |
| PERF-LARGE-TABLES | L | I | H | row_counts | largest tables (`sys_physical_table_stats` (verify) or row_counts) | table, rows | — | archive/rotation rules |
| PERF-MISSING-INDEX | O | M | L | indexes, code | fields used in `addQuery(field, …)` on tables > 100k rows that have no index starting with that field | table.field, call sites | heuristics | add index (via ServiceNow support process) |
| PERF-SCHEDULED-FREQUENT | O | L | H | — | scheduled jobs with interval < 5 min | job, period | — | widen interval / event-driven |

## 3. Security (`security`)

| ID | Kind | Sev | Conf | Needs | Logic | Evidence | FP / notes | Recommendation |
|---|---|---|---|---|---|---|---|---|
| SEC-TABLE-NO-READ-ACL | O | H | M | acls | custom tables (non-`sys_`, in custom scopes) without any active `record/read` ACL for the table or `table.*` | table | tables only reachable via code → confidence M | add ACLs with roles |
| SEC-ACL-SCRIPT-NO-ROLE | O | M | M | acls | ACL with script/condition and no roles | acl | intentionally open with script check | add role requirement |
| SEC-ACL-INACTIVE-ONLY | O | M | H | acls | table whose only ACLs for an operation are inactive | table, operation | — | review |
| SEC-PUBLIC-PAGE | O | C | H | — | `sys_public` active entries for custom UI pages/processors | page | intended public pages (login, portal) allow-list | require authentication |
| SEC-SI-CLIENT-CALLABLE-NO-ACL | O | H | H | acls | `client_callable=true` SI in custom scope without a `client_callable_script_include` ACL (verify type name) | SI | — | add ACL |
| SEC-REST-NO-AUTH | O | C | H | — | `rest_resources.requires_authentication=false` | api, resource | public APIs by design | require auth |
| SEC-REST-NO-ACL | O | M | H | — | `requires_acl_authorization=false` on custom resources | resource | — | enable ACL authorization |
| SEC-TABLE-WS-OPEN | O | M | M | — | custom tables with `ws_access=true` and `read_access=true` for all scopes and no ACL | table | — | restrict web service access |
| SEC-CROSS-SCOPE-BROAD | O | M | M | — | `scope_privileges` with `target_name=*` (verify) or operation `execute` on global APIs from many scopes | privilege | — | narrow privileges |
| SEC-ROLE-ADMIN-IMPLIED | O | H | H | — | custom roles that contain `admin` / `security_admin` (transitively, via `role_contains`) | role chain | — | remove containment |
| SEC-ADMIN-COUNT | L | M | H | — | active users holding `admin` (count) and `security_admin` (count); inactive-login > 90 d among them (count) | counts | sub-prod copies of prod users | reduce admins; dedicated accounts |
| SEC-PROPERTIES | O | H | H | properties | allow-listed security properties deviating from recommended values (table of property → expected; e.g. `glide.security.use_csrf_token=true`, `glide.script.use.sandbox=true`, `glide.ui.session_timeout` ≤ 60, `glide.attachment.extensions` set) | property, value, expected | instance-specific policy → owner can override expectations | fix property |
| SEC-ELEVATION-STRICT | O | I | H | properties | `glide.security.strict_elevate_privilege` value | value | — | context |
| SEC-HIGH-PRIV-SCRIPTS | O | M | M | code | code calling `GlideRecord` on `sys_user_has_role`, `sys_security_acl`, `sys_properties` writes | line | admin tooling | review necessity |

## 4. Upgrade readiness (`upgrade`)

| ID | Kind | Sev | Conf | Needs | Logic | Evidence | FP / notes | Recommendation |
|---|---|---|---|---|---|---|---|---|
| UPG-SKIPPED-RECORDS | O | M | H | — | `upgrade_skips` of the latest upgrade not resolved | file, type | — | review and merge/revert |
| UPG-CUSTOMIZED-OOB | O | M | M | — | OOB (ServiceNow-vendor) records with customer updates (`customer_updates` + `sys_update_xml` by target) (verify approach) | record | — | revert to baseline where possible |
| UPG-DEPRECATED-API | O | M | M | code | regex list of deprecated APIs per family (`Packages.`, `GlideRecord.getRowCount` on large tables, `gs.include` in scoped, `GlideAjax.getXMLWait`…) | line | — | replace |
| UPG-PACKAGES-CALLS | O | H | H | code | `Packages.` Java calls | line | — | supported APIs |
| UPG-STORE-APPS-OUTDATED | O | L | H | store_apps | `version < latest_version` | app, versions | — | update |
| UPG-INPROGRESS-UPDATE-SETS | O | L | H | — | update sets `in progress` older than 90 days | set, age | — | complete or delete |

## 5. Health (`health`)

| ID | Kind | Sev | Conf | Logic (all live, aggregates, last 24 h unless stated) | Evidence | Recommendation |
|---|---|---|---|---|---|---|
| HEALTH-SYSLOG-ERRORS | L | M | H | `syslog` `level=2` GlideAggregate by `source` (top 20) + 3 newest messages per top source (truncated 200 chars, no record data) | source, count, samples | fix top sources |
| HEALTH-JOB-FAILURES | L | M | M | scheduled job errors: `syslog` source like `scheduler%`/job names (verify) + `sys_trigger` in error/overdue state (`next_action` < now − 1 h, state ready) | job, count | fix or disable |
| HEALTH-EVENT-BACKLOG | L | H | H | `sysevent` `state=ready` older than 15 min, by queue | queue, count, oldest | investigate processors |
| HEALTH-EMAIL-FAILURES | L | M | H | `sys_email` `type=send-failed` count by day (7 days) | counts | check mail config |
| HEALTH-MID-DOWN | L | H | H | `ecc_agent` `status!=Up` or not validated | name, status | restart/validate |
| HEALTH-ECC-BACKLOG | L | M | H | `ecc_queue` `state=ready` older than 30 min | count | check MID |
| HEALTH-NODES | L | I | H | `sys_cluster_state` nodes and status | nodes | context |
| HEALTH-SEMAPHORE (verify) | L | M | L | long running transactions now (`sys_transaction` / active transactions) (verify source) | count | investigate |

## 6. Integrations (`integration`)

| ID | Kind | Sev | Conf | Logic | Evidence | Recommendation |
|---|---|---|---|---|---|---|
| INT-INVENTORY | O | I | H | inventory of outbound REST/SOAP (hosts, auth types, MID), inbound scripted REST, import sets/data sources, OAuth profiles, email accounts | tables | documentation input |
| INT-BASIC-AUTH-OUTBOUND | O | M | H | outbound messages with `authentication_type=basic` | message | OAuth / mutual TLS |
| INT-HTTP-ENDPOINT | O | H | H | outbound endpoints with `http://` | message | TLS |
| INT-OUTBOUND-ERRORS | L | M | M | outbound HTTP log (`sys_outbound_http_log` (verify)) last 24 h errors by host | host, count | fix integration |
| INT-TRANSFORM-NO-COALESCE | O | M | M | transform maps without any coalesce field (verify field on `sys_transform_entry`) | map | duplicates risk |

## 7. Data quality (`data-quality`) — sampled, opt-in

| ID | Kind | Sev | Conf | Logic | Evidence | Recommendation |
|---|---|---|---|---|---|---|
| DQ-ORPHAN-REFERENCES | L | L | M | for the top 20 reference fields of custom tables: sample 1 000 rows, count references to non-existing records | table.field, ratio | cleanup / cascade rules |
| DQ-MANDATORY-EMPTY | L | L | M | dictionary-mandatory fields empty (count) on custom tables | table.field, count | data fix |
| DQ-DUPLICATE-NAMES | L | L | L | GlideAggregate by `name` with count > 1 on selected custom master tables | table, duplicates | dedupe |

## 8. Inventory (always on, `info`)

Not findings in the strict sense but feed the documentation: application list with object
counts per type, tables per scope, code volume per scope (lines), integrations, roles, update
sets per month. Produced by offline SQL over the snapshot.

## 9. Delivery order

1. Offline, no `code` needed: SEC-* (structure), UPG-SKIPPED/STORE/UPDATE-SETS, PERF-MANY-BR,
   PERF-SCHEDULED-FREQUENT, INT-*, inventory.
2. Offline with `code`: CODE-* regex checks, PERF-CLIENT-SYNC, PERF-QUERY-BR-HEAVY, UPG-PACKAGES.
3. AST checks (optional parser): CODE-GR-IN-LOOP, CODE-UNBOUNDED-QUERY, CODE-EMPTY-CATCH,
   CODE-ES-LEVEL-MISMATCH.
4. Live: HEALTH-*, PERF-SLOW-*, SEC-ADMIN-COUNT, INT-OUTBOUND-ERRORS, then DQ-* (opt-in).

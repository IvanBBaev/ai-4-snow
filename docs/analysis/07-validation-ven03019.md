# Analysis design 07 — Validation against a live instance (2026-12-12)

Part of [DESIGN-INSTANCE-ANALYSIS.md](../DESIGN-INSTANCE-ANALYSIS.md). The design was exercised
by hand on a large development instance (Australia patch 5; 11,329 tables, 285k dictionary
rows, 70 custom applications, 10.6k active custom scripts) using ai-4-snow v0.1.0 and
read-only scripts. This document records what the run confirmed, corrected and taught; the
instance-specific report is kept outside the repository.

---

## 1. Schema verification (all *(verify)* markers)

Checked with `GlideRecord.isValid()` / `isValidField()` on 49 tables.

| Item in the design | Result | Design change |
|---|---|---|
| `sys_scope.private`, `licensable`, `js_level` | exist | none |
| `sys_dictionary.calculation`, `virtual`, `unique`, `audit`, `text_index`, `dependent_on_field`, `use_reference_qualifier`, `reference_qual`, `dynamic_ref_qual` | exist | use `calculation` (not `calculated`) |
| `sys_dictionary_override` (`*_override` + value pairs, `calculation_override`) | exists, 1,281 rows | none |
| `sys_m2m` (`from_table`, `to_table`, `m2m_table`) | exists, 261 rows | m2m detection uses `sys_m2m` first, heuristics second |
| `sys_index` | exists (31 rows); fields `logical_table_name`, `col_name_string`, `unique_index`, `table`; **no `name`** | index dataset columns adjusted; small table → index coverage only partly visible |
| `sysevent_email_action.generation_type`, `sysauto.run_dayofweek`, `sp_widget.public` | exist | none |
| `sys_hub_flow.run_as` | exists; **no `trigger_type`** | trigger information comes from `sys_hub_trigger_instance` |
| `sys_hub_trigger_instance` | exists; fields `flow`, `trigger_type`, `trigger_definition`, `trigger_inputs`, `trigger_outputs`; **no `table`/`condition` columns** | table and condition must be parsed from `trigger_inputs` |
| `sys_hub_trigger_instance_v2` | **does not exist** | dropped |
| `sys_ui_action.roles` | **does not exist** | UI action roles from the related role table (to verify per family) or omitted |
| `sys_ws_definition.enforce_acl`, `sys_ws_operation.requires_authentication/requires_acl_authorization` | exist | none |
| `sys_cluster_state.node_id`, `node_type` | exist | none |
| `sys_store_app.latest_version`, `update_available` | exist | outdated-app check confirmed (372 hits) |
| `sys_upgrade_history_log` | exists (3.3 M rows); **no `resolution`** | use `disposition` (+ `resolution_status` to verify); always filter by `upgrade_history` |
| `sys_upgrade_history_log.disposition` values | numeric: 1 Inserted, 2 Updated, 3 Deleted, 4 Skipped, 5 Reverted, 6 Table Not Found, 7 Unchanged, 8 Unchanged and Customized, 9 Skipped Error, 10 Skipped Manual Merge, 11 Skipped Apply Once, 12 Not Latest, 1xx second pass, 2xx base, 301 Fatal Error, 302 Not Loaded, 303 Sanitized | "skipped" = 4, 9, 10 (+104) |
| `sys_metadata_delete` | exists; **no `name`** (has `sys_update_name`) | deletion tracking keyed by `sys_update_name` |
| `sys_metadata_customization` (`author_type`: ServiceNow / Custom / Vendor / ToBeDetermined / Unknown) | exists, 80k rows | **better source for "customized OOB" than update-xml heuristics** |
| `sys_update_xml.action` | values `INSERT_OR_UPDATE`, `DELETE` | deletion detection confirmed |
| `syslog_transaction.url`, `response_time`, `type` | exist | slow-transaction check confirmed |
| `sys_query_pattern` | exists; fields `total`, `count`, `average`, `example`, `executable_sql`, `stack_trace`, `label`, `url`, `window_start/end`, `date_reset`; **no `table`, `total_execution_time`** | `total` returned non-numeric via `Number()` → read with `getValue` and parse; `stack_trace` lets a finding name the calling code |
| `sys_physical_table_stats` | exists (2 M rows: periodic samples); fields `table_name`, `table_size_in_gb`, `row_count`, `sample_period_start`, `sample_period_type` | only 2 tables sampled in the last 14 days; `row_count` unit unclear (looks like thousands) → treat as indicative only |
| `sys_outbound_http_log` (`hostname`, `response_status`) | exists | outbound-error check confirmed |
| `sys_transform_entry.coalesce` | exists | check confirmed (37 hits) |
| `sys_trigger.state` | 0 Ready, 1 Running, 2 Queued, −1 Error, −2 Permanent Error, −1776 Paused | see §4 false positive |
| `sys_rest_message.use_mid_server` | **does not exist** | MID usage from the function / HTTP method records (to verify) |
| `sys_soap_message.endpoint` | **does not exist** | SOAP host from `wsdl` |
| `sys_security_acl.type` | reference to `sys_security_type`; display values include `record`, `client_callable_script_include`, `REST_Endpoint`, `processor`, `ui_page`, `GraphQL`, `AMB`, `flow`, `flow_action`, plus unnamed types | query by `type.name` |
| `GlideDigest().getSHA1Hex()` | available in global scope | on-instance hashing confirmed |
| `gs.print` in a scoped run | **not allowed** ("Function print is not allowed in scope …; use gs.debug() or gs.info()"); `gs.info` lines are prefixed `<scope>: ` | confirms DESIGN-REVIEW C1 — wrapper v2 printer + parser change are required before `--scope` works |

## 2. Performance of the approach

| Operation | Measured |
|---|---|
| Server-side regex scan of 10,593 scripts (~20 MB) in 8 tables | ~22 s total (1.3–5.7 s per table) |
| Security analysis script (ACL coverage over 2,028 tables, role graph, properties) | 9.3 s |
| Health + performance aggregates (24 h windows) | 2.5 s |
| Upgrade + integration aggregates | 2.8 s |
| Schema verification (49 tables, row counts) | 4.9 s |

**Design consequence:** scanning code *on the instance* and returning only counts + examples is
fast and needs no code export. The check engine should support a third logic type,
`instance-scan` (regex evaluated server-side by a shipped scan script), for packs that do not
need AST precision; `--with-code` remains for AST checks, diffs and documentation.

## 3. Precision of heuristic checks

| Check | Sample | True positives | Consequence |
|---|---|---|---|
| CODE-BR-CURRENT-UPDATE (regex) | 8 | 8 | keep as regex, confidence high |
| CODE-GR-IN-LOOP (regex with 600-char window) | 6 | 4 | false positives when the query follows the loop → must be an AST check; regex variant only as `confidence: low` |

Line numbers: stripping block comments before matching shifted reported lines — compute line
numbers on the original text (match on a comment-masked copy of equal length).

## 4. False-positive patterns found

- **Overdue triggers:** 219 `sys_trigger` rows in state Ready with `next_action` in 1970–2013 —
  dormant/on-demand definitions, not stuck jobs. The health check must exclude on-demand trigger
  types and very old dates (or require `next_action` within the last 7 days).
- **Read-ACL coverage:** with `glide.sm.default_mode=deny`, tables without read ACL are not
  exposed; SEC-TABLE-NO-READ-ACL severity must depend on that property (deny → low/info).
- **Client scripts with empty table:** 369 active client scripts have no table (catalog/variable
  scripts) — per-table counts must ignore them.
- **Public pages:** 67 active `sys_public` entries are almost all platform pages (login,
  password reset, SSO) → SEC-PUBLIC-PAGE needs an allow-list of platform page names.

## 5. New checks suggested by the run

| ID | Pack | Logic |
|---|---|---|
| HEALTH-EVENT-PRODUCERS | health | group the `ready` backlog by `name` to identify the flooding producer |
| PERF-HOT-QUERY-CALLER | performance | top `sys_query_pattern` by `count`; extract the first custom-scope frame from `stack_trace` |
| UPG-SKIPPED-ACLS | upgrade/security | skipped ACLs in the latest upgrade (security fixes possibly not applied) |
| SEC-DORMANT-ADMINS | security | admin holders without login in 90 days (counts only) |
| SEC-REST-PUBLIC-SENSITIVE | security | unauthenticated custom REST operations whose path/name suggests data change or decryption (`import`, `update`, `decrypt`, `file`, `save`, `publish`) → critical |
| ARCH-SCOPE-CYCLES | inventory | bidirectional references between custom scopes (e.g. A→B and B→A) |
| HEALTH-NOISY-SOURCE | health | one syslog source > 50 % of errors → noise hides real errors |

## 6. Staleness observed

The instance received a patch upgrade during the analysis (build tag changed after the knowledge
snapshot was built). This confirms DESIGN-REVIEW P7: every run must surface a build-tag mismatch
(`knowledge.stale`) and analysis reports must state the snapshot build they used.

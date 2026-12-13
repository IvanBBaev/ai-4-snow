# Analysis design 01 — Snapshot (L0)

Part of [DESIGN-INSTANCE-ANALYSIS.md](../DESIGN-INSTANCE-ANALYSIS.md). Design only.

The snapshot is the read-only, metadata-only copy of an instance's configuration that every
other layer (checks, documentation, diff) works from. Today's `discover` is snapshot v1;
this document specifies v2.

---

## 1. Requirements

| # | Requirement |
|---|---|
| R1 | Complete for configuration: data model, logic, security, integrations, platform, change history. |
| R2 | Metadata only. Business records are never copied; only counted/aggregated. |
| R3 | No secrets: no `password2`/encrypted values, no credentials, no OAuth secrets, no property values outside an allow-list. |
| R4 | Immutable, timestamped snapshots; the latest is addressable as `latest`. |
| R5 | Grep-friendly plain files **and** a fast query index. |
| R6 | Resumable: a failure on page 17 of 25 does not restart from zero. |
| R7 | Incremental refresh when the build tag is unchanged. |
| R8 | Bounded load: windowed paging, aggregates for counts, one session on protected instances. |
| R9 | Deterministic output: same instance state → byte-identical files (stable ordering). |

## 2. Snapshot layout

```
knowledge/<instance>/
  latest -> 2026-12-12T00-45-34Z            (symlink; on Windows a `latest.txt` pointer file)
  2026-12-12T00-45-34Z/
    meta.json                                build, timing, counts, warnings, options, hashes
    INDEX.md                                 human/agent guide to the files
    index.db                                 SQLite (node:sqlite) with every dataset + FTS
    datasets/<dataset>.tsv                   one file per dataset (header row, escaped)
    code/<scope>/<type>/<name>.<sys_id>.js   only with --with-code
    checkpoint.json                          present only while a build is running
```

Retention: keep the last 5 snapshots per instance (`AI4SNOW_SNAPSHOTS_KEEP`), never delete
`latest`. Diff (doc 05) compares any two snapshot folders.

## 3. Dataset catalogue

Columns are the stored TSV columns. *Source* lists the instance table and the query. Fields
marked *(verify)* were checked on a live instance on 2026-12-12 — results and corrections in
[07-validation-instance.md](07-validation-instance.md) §1 (they take precedence over this table) — the
extractor already tolerates missing fields (empty value) and missing tables (`optional`).

### 3.1 Data model

| Dataset | Source / query | Columns | Notes |
|---|---|---|---|
| `scopes` | `sys_scope` | sys_id, scope, name, version, vendor, class, js_level, active, private (verify), licensable (verify) | exists in v1 |
| `tables` | `sys_db_object` | name, label, parent, scope, extendable, access, read_access, create_access, update_access, delete_access, ws_access, caller_access, configuration_access, number_prefix (from `number_ref`) | access fields feed security checks |
| `fields` | `sys_dictionary` `internal_type!=collection` | table, field, label, type, reference, max_length, mandatory, read_only, active, display, scope, default_value (truncated 200), virtual, calculated (verify), dependent_on_field, use_reference_qualifier, reference_qual (truncated 500), attributes (truncated 300), unique (verify) | `default_value`/`reference_qual` can contain `javascript:` — kept, truncated |
| `collections` | `sys_dictionary` `internal_type=collection` | table, label, attributes, audit (verify), text_index (verify) | table-level dictionary attributes |
| `overrides` | `sys_dictionary_override` | table, field, base_table, mandatory_override, mandatory, read_only_override, read_only, default_override, default_value, ref_qual_override, reference_qual, attributes_override, attributes | applied by `kb table` (DESIGN-REVIEW C6) |
| `choices` | `sys_choice` `inactive=false^language=en` | table, field, value, label, sequence, dependent_value | `dependent_value` for dependent choices |
| `relations` | derived from `fields` | table, field, type (reference / glide_list / document_id), target, qualifier_kind | derived, not queried |
| `m2m` | `sys_m2m` + derived | table, left_table, left_field, right_table, right_field | `sys_m2m` first; heuristic (two references + `m2m` naming) second |
| `indexes` | `sys_index` | table (`logical_table_name`), fields (`col_name_string`), unique (`unique_index`) | performance checks; table is small on some instances |
| `row_counts` | GlideAggregate per table (bounded, see §6) | table, count, measured_at | only for tables in scope filter + top platform tables |

### 3.2 Logic

| Dataset | Source | Columns |
|---|---|---|
| `script_includes` | `sys_script_include` | sys_id, api_name, name, active, client_callable, access, scope, sys_updated_on, hash |
| `business_rules` | `sys_script` | sys_id, table, name, when, order, active, insert, update, delete, query, advanced, filter_condition (truncated), scope, sys_updated_on, hash |
| `client_scripts` | `sys_script_client` | sys_id, table, name, type, field, ui_type, isolate_script, active, scope, sys_updated_on, hash |
| `ui_actions` | `sys_ui_action` | sys_id, table, name, action_name, active, client, form_button, list_button, form_link, condition (truncated), scope (no `roles` column on Australia), sys_updated_on, hash |
| `ui_policies` | `sys_ui_policy` | sys_id, table, short_description, active, global, run_scripts, ui_type, order, conditions (truncated), scope |
| `ui_policy_actions` | `sys_ui_policy_action` | ui_policy, table, field, mandatory, visible, disabled |
| `data_policies` | `sys_data_policy2` | sys_id, table (`model_table`), short_description, active, apply_import_set, apply_soap, enforce_ui, conditions, scope |
| `data_policy_rules` | `sys_data_policy_rule` | data_policy, table, field, mandatory, disabled |
| `script_actions` | `sysevent_script_action` | sys_id, name, event_name, active, condition_script (truncated), scope, hash |
| `events` | `sysevent_register` | event_name, table, fired_by (truncated), queue, scope |
| `notifications` | `sysevent_email_action` | sys_id, name, table (`collection`), event_name, action_insert, action_update, active, generation_type (verify), scope |
| `scheduled_jobs` | `sysauto` (all subclasses) | sys_id, class, name, active, run_type, run_period, run_time, run_dayofweek (verify), conditional, scope, hash |
| `fix_scripts` | `sys_script_fix` | sys_id, name, record_for_rollback, scope, hash |
| `processors` | `sys_processor` | sys_id, name, path, type, active, scope, hash |
| `ui_pages` | `sys_ui_page` | sys_id, name, category, endpoint, scope, hash |
| `public_pages` | `sys_public` | page, active |
| `widgets` | `sp_widget` | sys_id, id, name, public (verify), scope, hash |
| `transform_maps` | `sys_transform_map` | sys_id, name, source_table, target_table, active, run_business_rules, run_script, scope |
| `workflows` | `wf_workflow` + published `wf_workflow_version` | sys_id, name, table, active, published, scope |
| `flows` | `sys_hub_flow` | sys_id, name, type, status, active, run_as (verify), scope |
| `flow_triggers` | `sys_hub_trigger_instance` | flow, trigger_type, trigger_definition, table + condition parsed from `trigger_inputs` |
| `actions` | `sys_hub_action_type_definition` | sys_id, name, category, accessibility, scope |
| `relationships` | `sys_relationship` | sys_id, name, applies_to, queries_from, advanced, scope (exists in v1) |

`hash` = SHA-1 of the normalized script body (see §5) computed **on the instance**
(`new GlideDigest().getSHA1Hex(body)` (verify) or a JS fallback) so change detection works
even without `--with-code`.

### 3.3 Security

| Dataset | Source | Columns |
|---|---|---|
| `acls` | `sys_security_acl` | sys_id, name, type, operation, active, admin_overrides, advanced (script flag), has_condition, scope, sys_updated_on, hash |
| `acl_roles` | `sys_security_acl_role` | acl, role |
| `roles` | `sys_user_role` | sys_id, name, elevated_privilege, assignable_by, scope, description (truncated) |
| `role_contains` | `sys_user_role_contains` | role, contains |
| `group_roles` | `sys_group_has_role` | group, role, inherits |
| `role_holders` | GlideAggregate `sys_user_has_role` by role (`state=active`, active users) | role, users | counts only, never user names |
| `scope_privileges` | `sys_scope_privilege` | source_scope, target_scope, target_name, target_type, operation, status |
| `rest_resources` | `sys_ws_operation` | sys_id, api (`web_service_definition`), name, http_method, relative_path, requires_authentication, requires_acl_authorization, active, scope, hash |

### 3.4 Integrations

| Dataset | Source | Columns | Redaction |
|---|---|---|---|
| `rest_messages` | `sys_rest_message` | sys_id, name, endpoint_host, authentication_type, scope | endpoint reduced to scheme+host |
| `rest_functions` | `sys_rest_message_fn` | rest_message, name, http_method, endpoint_host | host only |
| `soap_messages` | `sys_soap_message` | sys_id, name, wsdl_host, scope | host only (no `endpoint` column) |
| `rest_apis` | `sys_ws_definition` | sys_id, name, base_uri, namespace, active, enforce_acl (verify), scope | — |
| `data_sources` | `sys_data_source` | sys_id, name, type, format, import_set_table, scope | no connection strings |
| `mid_servers` | `ecc_agent` | name, status, validated, version, last_refreshed | no host names |
| `oauth_profiles` | `oauth_entity` | name, type, scope | names only |
| `email_accounts` | `sys_email_account` | name, type, active | names only |

### 3.5 Platform and change history

| Dataset | Source | Columns |
|---|---|---|
| `properties` | `sys_properties` | name, type, scope, is_private, value* | *value only if `type` not in (password, password2) and the name is on the allow-list (§4) |
| `nodes` | `sys_cluster_state` | node_id (verify), status, node_type (verify) |
| `store_apps` | `sys_store_app` | scope, name, version, active, latest_version (verify) |
| `plugins` | `v_plugin` `active=active` | id, name, version (exists in v1) |
| `upgrades` | `sys_upgrade_history` | from_version, to_version, started, finished |
| `upgrade_skips` | `sys_upgrade_history_log` for the latest upgrade, `disposition` IN 4,9,10,104 | file_name, type, target_name, disposition (no `resolution` column) |
| `update_sets` | `sys_update_set` | sys_id, name, application, state, created_by_count*, created, updated, update_count | *counts only |
| `customer_updates` | GlideAggregate `sys_update_xml` by application, type | application, type, count, last_updated |

## 4. Redaction rules (enforced in the extractor, unit-tested)

1. Never query value columns of `password`, `password2` or encrypted field types.
2. `sys_properties.value` only for names on `PROPERTY_ALLOWLIST` (security, session,
   upload, script, upgrade-relevant names, e.g. `glide.security.*`, `glide.ui.session_timeout`,
   `glide.attachment.extensions`, `glide.script.*`, `glide.buildtag`) and never if the name
   matches `/pass|secret|token|key|credential|auth/i`.
3. URLs reduced to scheme + host; query strings dropped.
4. Person-level data never stored: role holders as counts; `created_by` as counts.
5. Free-text columns (`conditions`, `default_value`, `reference_qual`) truncated (limits per
   dataset) — they can contain code, not personal data.

## 5. Code export (`--with-code`, `--scopes <glob,…>`)

- Types: script include, business rule, client script, UI action (script + condition), script
  action, scheduled job, fix script, processor, UI page (HTML/client/processing), widget
  (server/client/template), transform map scripts, REST resource scripts, UI policy scripts,
  ACL scripts.
- File: `code/<scope>/<type>/<safe-name>.<sys_id>.js` (multi-part records → one file per part:
  `.server.js`, `.client.js`, `.html`).
- Header block (comment): table, sys_id, name, scope, active, `sys_updated_on`, hash, instance
  link. Body unmodified.
- Normalization for hashing: CRLF→LF, trailing whitespace stripped, final newline.
- Default scope filter: non-`global` custom scopes (vendor ≠ ServiceNow) + global records whose
  `sys_customer_update` / update history shows a customer change (verify) — keeps size bounded.

## 6. Extraction algorithm

```
open session(s)
read instance info (build tag, war, tz, formats) → meta
if --incremental and latest.build == build: plan = changed datasets only (§7)
for dataset in plan (ordered: scopes, tables, fields, … ):
    if checkpoint has dataset complete: continue
    for page in windows(pageSize):
        rows = exec(pageScript(dataset, window))      # one POST
        append rows to staging/<dataset>.tsv           # streamed, not kept in memory
        checkpoint.update(dataset, window.end)
        sleep(pace) if --pace
derive relations, m2m
build index.db from staging TSVs
write meta.json, INDEX.md; fsync; rename staging → <timestamp>; update latest
```

- **Window script** (today's generic ES5 page script) gains: optional `hashOf` column list
  (hash computed on the instance), per-column truncation, and a `fieldsExist` probe returned
  on the first page (lets `meta.json` record which columns were missing on this release).
- **Row counts:** one script per batch of 50 tables using GlideAggregate `COUNT`; skipped for
  tables known to be huge or virtual (`v_*`, `ts_*`, `sys_*log*` unless the health pack asks).
  Time-boxed: stop after 60 s and record `partial`.
- **Memory:** rows are streamed to disk per page — no 285k-row arrays in memory (v1 keeps
  them; fine at 37 MB, not at 200 MB with code).
- **Parallelism:** up to 3 sessions on unprotected instances, datasets distributed round-robin;
  exactly 1 on protected instances.

## 7. Incremental refresh

Preconditions: same build tag; previous snapshot complete; format version equal.

1. For each dataset with `sys_updated_on`: query rows with `sys_updated_on > latest.started -
   5 min` (clock-skew margin) → upsert by key (sys_id, or natural key for dictionary rows:
   table+field).
2. Deletions: query `sys_metadata_delete` (keyed by `sys_update_name`) / `sys_update_xml` with `action=DELETE`
   since `latest.started` → remove by sys_id/key.
3. Datasets without `sys_updated_on` (derived, aggregates, plugins) → recomputed.
4. If any step fails or the change volume > 20 % of a dataset → fall back to full rebuild.
5. The result is a **new** snapshot folder (immutability preserved); unchanged files are
   hard-linked where the OS allows, copied otherwise.

## 8. Query index (`index.db`)

- Built locally from the TSVs with `node:sqlite` (Node ≥ 22.13, no dependency).
- One table per dataset (same columns), primary keys per dataset, indexes on `table`,
  `scope`, `name`, `target`.
- `fts_objects` (FTS5): name, label, table, type, scope, sys_id for tables, fields, code
  objects, roles, properties → powers `kb search` with ranking.
- Views: `v_table_fields` (fields incl. inherited, overrides applied), `v_references_in`,
  `v_code_on_table`.
- If `node:sqlite` is unavailable, every command falls back to TSV scanning (today's path).

## 9. CLI surface

```
ai-4-snow discover -i X [--with-code] [--scopes 'x_acme_*,x_acme_*'] [--incremental]
                        [--datasets fields,acls,…] [--sessions 1..3] [--pace <ms>]
                        [--allow-protected]
ai-4-snow kb status|table|search|diff …            (doc 05 for diff)
ai-4-snow kb snapshots -i X                        list snapshots, sizes, builds
ai-4-snow kb code <sys_id|name> -i X               print one code object (from code/ or live)
```

## 10. Acceptance criteria

1. Full snapshot of the validation instance (with ACLs, logic, integrations, platform) completes < 4 min
   with 1 session, < 2 min with 3 sessions; peak RSS < 300 MB.
2. Killing the process mid-run and rerunning resumes from the checkpoint.
3. Two consecutive runs with no instance change → identical dataset files (R9).
4. Incremental run after a single business-rule edit < 20 s and the edit is visible.
5. Redaction tests: fixtures with password2 properties, URLs with credentials, user names →
   none appear in any output file.
6. `kb table incident` < 100 ms with `index.db`.

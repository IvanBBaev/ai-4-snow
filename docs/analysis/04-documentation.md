# Analysis design 04 — Documentation generator (L2)

Part of [DESIGN-INSTANCE-ANALYSIS.md](../DESIGN-INSTANCE-ANALYSIS.md). Design only.

---

## 1. Goal and readers

Produce a Markdown documentation set that explains an instance to:

| Reader | Needs |
|---|---|
| Developer on the instance | where things are, how a table/process works, what code runs where |
| AI agent | the same, in a form it can load selectively (one page per object) |
| Architect / reviewer | application boundaries, data model, integrations, security model, risks |
| New colleague | an overview first, then drill-down |

Language: English. Format: GitHub-flavoured Markdown + Mermaid. One folder per instance,
ideally its own git repository (history, review, diffs for free).

## 2. Command

```
ai-4-snow document -i X --out <dir> [--scopes glob] [--tables list|auto]
                   [--snapshot <id>] [--findings <run-dir>] [--no-ai-slots]
ai-4-snow document todo  --out <dir> [--next] [--list] [--budget <tokens>]
ai-4-snow document done  --out <dir> <slot-id> [--file <prose.md>]
ai-4-snow document check --out <dir>          # validate links, slots, stale AI text
```

- `document` regenerates every **generated** section from the snapshot (fast, free, deterministic)
  and creates/refreshes **AI slots** (work packets) where prose is needed.
- It never overwrites an AI slot whose input hash did not change.
- Offline: needs only the snapshot (+ optional findings); no instance access.

## 3. Output structure

```
<out>/<instance>/
  README.md                        overview + navigation
  applications/
    index.md                       all applications table
    <scope>.md                     one per application in scope
  tables/
    <table>.md                     one per documented table
  processes/
    <scope>--<table>-<field>.md    lifecycle pages (state models)
  integrations.md
  security.md
  code/
    <scope>.md                     code inventory per scope with summaries
  findings.md                      latest analysis report (if --findings)
  changes.md                       change history (from diff, doc 05)
  glossary.md
  .ai4snow/
    manifest.json                  generator version, snapshot id, page list, hashes
    todo/<slot-id>.json            open work packets
    cache.json                     slot-id → input hash, status, author agent, date
```

Which tables get a page (`--tables auto`): every table of the in-scope applications, every
table they reference or extend (one level), and every table that references them with a
custom field. Platform tables otherwise only appear as links.

## 4. Page templates (section → source)

Legend: **G** generated, **AI** AI slot, **F** from findings.

### 4.1 `README.md`

| Section | Kind | Source |
|---|---|---|
| Title, host, build, snapshot date, generator version | G | meta |
| At a glance: #apps, #custom tables, #fields, code volume, #integrations, #findings by severity | G | snapshot counts, findings |
| What this instance is used for (5–10 sentences) | AI | applications index + counts + plugins |
| Applications (table: scope, name, version, vendor, tables, code objects) | G | scopes, tables, code datasets |
| Integrations summary | G | integrations datasets |
| Top risks (top 10 by priority) | F | findings |
| How to navigate / how this was produced | G | static text |

### 4.2 `applications/<scope>.md`

| Section | Kind | Source |
|---|---|---|
| Header: name, scope, version, vendor, js_level, store/custom | G | scopes, store_apps |
| Purpose and main capabilities | AI | sys_app description (if any), table labels, module names (verify `sys_app_module`), BR names |
| Data model: table list (name, label, parent, rows), ERD | G | tables, fields, relations, row_counts |
| Processes: links to process pages | G | state fields detected (§6) |
| Code inventory: counts per type + links to `code/<scope>.md` | G | code datasets |
| Logic on tables: BRs/UI policies/data policies per table (compact) | G | logic datasets |
| Flows & workflows (name, trigger table, status) | G | flows, flow_triggers, workflows |
| Notifications & events | G | notifications, events, script_actions |
| Scheduled jobs | G | scheduled_jobs |
| Integrations used by this app | G | integrations filtered by scope |
| Roles and access: roles defined, ACL matrix (table × operation → roles) | G | roles, acls, acl_roles |
| Properties of the app (allow-listed values) | G | properties |
| Dependencies: other scopes referenced (tables, script includes called) | G | relations + code references |
| Change history (last 20 update sets touching the scope) | G | update_sets, diff |
| Findings for this app | F | findings filtered by scope |

### 4.3 `tables/<table>.md`

| Section | Kind | Source |
|---|---|---|
| Header: label, scope, extends chain, children, row count, number prefix | G | tables, row_counts |
| What this table represents (2–4 sentences) | AI | fields, references, BR names, app purpose |
| Fields (own + inherited, overrides applied): name, label, type, ref, flags, defined on | G | `v_table_fields` |
| Choice lists | G | choices |
| References out / in (with m2m marked) | G | relations, m2m |
| Business rules (when/order/ops/active, link) | G | business_rules |
| UI policies / data policies (fields affected) | G | ui_policies(+actions), data_policies(+rules) |
| Client scripts, UI actions | G | datasets |
| ACLs (operation → roles, script flag) | G | acls |
| Notifications, flows triggered on this table | G | notifications, flow_triggers |
| Key logic explained (what happens on insert/update) | AI | BR bodies (if code), policies, flows |
| Findings on this table | F | findings |

### 4.4 `processes/<…>.md` (state models)

| Section | Kind | Source |
|---|---|---|
| State diagram (Mermaid `stateDiagram-v2`) | G | choices of the state field + detected transitions (§6) |
| Transitions table: from → to, by (BR/UI action/flow), condition | G | code/conditions analysis |
| Narrative of the lifecycle | AI | the above + BR/UI action code |

### 4.5 `code/<scope>.md`

Per type (script includes, BRs, client scripts, UI actions, REST resources, jobs…): table of
objects with active flag, table, link, last update, and a **one-line AI summary** per object
(AI slot per object, batched into packets of ~20 objects).

### 4.6 `integrations.md`, `security.md`, `glossary.md`, `findings.md`, `changes.md`

- **integrations** — G: inbound (scripted REST, import sets, inbound email), outbound
  (REST/SOAP hosts, auth types, MID), OAuth profiles; AI: overview paragraph.
- **security** — G: roles (incl. elevated), role containment graph (Mermaid flowchart, custom
  roles only), privileged holder counts, ACL statistics per app, public pages, REST auth
  settings, security property table; F: security findings.
- **glossary** — G: label ↔ technical name for tables and key fields of in-scope apps.
- **findings** — F: rendered from `findings.json` (doc 02): summary, by priority, per pack,
  new/fixed since last run, suppressed count.
- **changes** — G: from snapshot diff (doc 05).

## 5. Rendering rules

- Deterministic ordering (by name), stable anchors, relative links between pages.
- Instance links: `https://<host>/<table>.do?sys_id=<id>` for every configuration record.
- Large tables: > 200 rows → summary + collapsible `<details>` block.
- Every generated page starts with a front-matter comment:
  `<!-- generated by ai-4-snow <version> from snapshot <id> — do not edit generated sections -->`.
- Generated and AI sections are delimited:
  `<!-- ai4snow:gen:<section> -->…<!-- /ai4snow:gen -->`,
  `<!-- ai4snow:ai:<slot-id> hash=<h> -->…<!-- /ai4snow:ai -->`.
  Text outside markers is **human-owned** and never touched (people can add notes).

## 6. Diagram algorithms

### 6.1 ERD per application

1. Nodes: tables of the scope (custom) — if > 30, cluster by parent class or name prefix and
   emit one diagram per cluster + an overview diagram of clusters.
2. Edges: reference fields between nodes (`relations`), m2m tables collapsed into many-to-many
   edges, plus first-degree references to external tables shown as external nodes (max 10,
   most-referenced first).
3. Attributes in boxes: display field, number field, state field, references (max 8 per box).
4. Output Mermaid `erDiagram`; cardinality: reference → `}o--||`, glide_list → `}o--o{`,
   m2m → `}o--o{`.

### 6.2 State model

1. Candidate state fields: choice fields named `state`, `status`, `stage`, `substate` or
   with ≥ 3 choices and referenced in BR conditions.
2. States: choice values (label + value).
3. Transitions (heuristic, confidence-labelled): UI actions whose script sets the field
   (`current.<field> = X` / `setValue('<field>', X)`) with their `condition`; BRs that set it;
   flows with "update record" on the field (verify flow data source). Unknown origins → only
   states without arrows.
4. Mermaid `stateDiagram-v2`; edge labels = action names.

## 7. AI slots (work packets)

### 7.1 Packet format (`.ai4snow/todo/<slot-id>.json`)

```json
{
  "slot": "tables/x_nuvo_cs_asset_vulnerability.md#represents",
  "kind": "table-summary",                 // instance-overview | app-purpose | table-summary |
                                           // key-logic | process-narrative | code-summary-batch |
                                           // integrations-overview
  "priority": 80,
  "inputHash": "sha1:…",
  "estimateTokens": { "input": 2400, "output": 200 },
  "instructions": "Write 2–4 sentences: what a record of this table represents, …",
  "rules": ["Only state facts present in the inputs", "Cite objects by name", "No speculation about business intent unless labelled 'likely'"],
  "inputs": {
    "table": { "name": "…", "label": "…", "extends": ["task"] },
    "fields": [ ["number","Number","string"], … ],
    "references": { "out": […], "in": […] },
    "businessRules": [ { "name": "…", "when": "before", "summary": null } ],
    "appPurpose": "…(if already written)…"
  },
  "output": { "format": "markdown", "maxWords": 120 }
}
```

### 7.2 Workflow for the agent (documented in the skill)

1. `ai-4-snow document todo --next` → prints the highest-priority packet (JSON).
2. Agent writes the prose to a temp file following `instructions` and `rules`.
3. `ai-4-snow document done <slot-id> --file prose.md` → CLI validates (length, no unresolved
   placeholders, mentions only names present in inputs — warns otherwise), inserts it between
   the slot markers, records `inputHash` in `cache.json`.
4. Repeat until `todo` is empty or the budget (`--budget`) is spent; `todo --list` shows the
   remaining packets with estimates.

Priority order: instance overview → app purposes (custom apps first) → table summaries of
custom tables → key logic of high-traffic tables → process narratives → code summary batches
(custom scopes, most-referenced first).

### 7.3 Cache and regeneration

- `inputHash` = hash of the packet's `inputs` (canonical JSON). On the next `document` run,
  a slot is re-queued only if its new hash differs; otherwise the existing prose stays.
- Dependent slots: a table summary includes the app purpose as input; when the app purpose
  changes, dependents are re-queued (hash changes automatically).
- `document check` lists stale slots (hash changed, prose not yet rewritten — the old prose
  stays visible with a "may be outdated" badge until rewritten).

### 7.4 Cost estimate (the validation instance, custom `x_nuvo_*` scopes)

~70 custom apps × app purpose (~1.5k in / 150 out) + ~1 500 custom tables × summary (~2k / 120)
+ code summaries for ~10 000 objects in batches of 20 (~6k / 600 per batch) → roughly
3–4 M input + 0.6 M output tokens for a first full pass; reruns only touch changed objects.
Hence the budget flag and the priority order — a useful first pass is the overview + app
purposes + custom table summaries (~0.4 M tokens).

## 8. Quality rules for AI text (enforced by `done` where possible)

- Facts only from the packet inputs; uncertain statements labelled "likely".
- Name objects exactly as in the inputs (validated: every backticked name must exist).
- No record data, no person names, no credentials.
- Length limits per slot kind; no headings inside slots (the page owns the structure).
- Each AI slot ends with a source line: `Sources: <object names>` (generated by the CLI).

## 9. Git workflow (recommended)

`<out>` is a git repo; after `document` the agent commits generated changes and AI prose in
separate commits (`docs(gen): snapshot …`, `docs(ai): …`) so reviewers can tell them apart.
`changes.md` + git history give a reviewable timeline of the instance.

## 10. Acceptance criteria

1. `document` for all `x_nuvo_*` apps of the validation instance (no AI slots) finishes < 60 s, produces
   valid Markdown (lint) and Mermaid that renders (validated with the Mermaid parser in tests).
2. Rerun on an unchanged snapshot → no file changes (byte-identical).
3. Human text outside markers survives regeneration.
4. A changed BR re-queues exactly the slots whose inputs include it.
5. `done` rejects prose that mentions an object name not present in the inputs (warning mode
   configurable).

# Review 08 — Instance knowledge as Markdown and Mermaid for AI agents

Date: 2026-12-12 · Role: AI knowledge / context engineer (ServiceNow data model) · Status: design
only, no code.

The owner asked for this: *"There must be an AI designer for how the instance knowledge is
stored in MD files and Mermaid diagrams, so that the application works optimally with
multiple instances without mixing them up."*

This review builds on:

- [analysis/01](../analysis/01-snapshot.md): snapshot v2, `index.db`, immutable snapshots.
- [analysis/04](../analysis/04-documentation.md): documentation generator and AI work packets. §9 critiques and refines it.
- [analysis/05](../analysis/05-diff-drift.md): diff and drift.
- The sibling reviews [01](01-servicenow-platform-architect.md) (ARCH-16 identity fingerprint) and
  [04](04-ai-agent-integration.md) (AGT-07 knowledge root, AGT-13 `kb grep`, AGT-14 token cost).

Those designs are not repeated here; they are referenced by §.

Examples are anonymised, as [06-product-governance](06-product-governance.md) PRD-03 requires:

- `acme-dev` and `acme-prod` stand for instances.
- `x_acme_wo` stands for a custom work-order app.
- Sizes come from the reference development instance (11 329 tables, 285 290 dictionary rows,
  973 scopes, 12 362 business rules; `meta.json` counts, 2026-12-12).

---

## 0. Summary of decisions

| # | Decision |
|---|---|
| K1 | **Two tiers.** The TSV files and SQLite (`index.db`) are the machine truth. Markdown pages are a *derived, bounded, joined view* for LLMs, rendered from one snapshot. Pages never hold a fact the snapshot does not hold. |
| K2 | **Identity has three parts:** `instance` (instance key derived from the host), `instance_host`, and `build_id` (the knowledge build). The `-i` profile is only an alias that resolves to an instance key. Knowledge is keyed by instance key, not by profile name. |
| K3 | **Every artefact identifies itself.** Each page has YAML front-matter (§3.1). Each CLI output starts with a one-line instance tag (§5.2). Every `run` output echoes the knowledge build it was checked against. |
| K4 | **The CLI is the only sanctioned reader.** Agents get pages through `kb …` commands, which are instance-bound. File reads and grep are allowed only below the path that `kb path -i X` prints. `kb grep` adds the instance tag to every hit. The knowledge root is never searched. |
| K5 | **Run-time mismatch detection works on four levels:** host binding, live identity marker, build/schema fingerprint, and a static schema preflight of the script against the target instance's knowledge (§5.5). |
| K6 | **Cross-instance content exists only in `_compare/`** (diff pages), and those pages name both instances in every heading. No per-instance page ever mentions another instance. |
| K7 | **Pages are rendered lazily** on first `kb` access and cached per snapshot. An eager "core set" (about 2.5k pages) is built after `discover`. A full eager build of 11k tables is opt-in. |
| K8 | **Token budgets per page type**, enforced at render time by spilling into part files. A table card is ≤ 4k tokens. It lists every field (own and inherited) in a dense signature of about 7 tokens per field. |
| K9 | **Mermaid is for state models and small diagrams.** Lists are preferred for anything an agent must look up. Hard caps sit far below Mermaid's limits (500 edges, 50 000 chars). |
| K10 | **Knowledge stays outside the workspace by default.** Exporting into a repo (`kb export`) is opt-in. It is refused for protected instances, scoped, chunk-safe (instance tag in every H2), and carries a confidentiality marker. |
| K11 | **AI prose lives in per-instance sidecar files** with provenance. It is never mixed into the fact tables, and it is never shown to agents once its inputs have changed. |

---

## 1. Current state and gaps (evidence)

| # | Gap | Evidence | Consequence for isolation |
|---|---|---|---|
| G1 | Knowledge is keyed by **profile name**, not by instance. | `store.ts:26-28` `knowledgeDir(instance)` = `<config>/knowledge/<profile>` | If a profile is re-pointed to another host (`SN_INSTANCE` edited), the old knowledge silently applies to the new host. Two profiles on the same host build two copies. |
| G2 | `kb` never loads the profile, so it never checks the host. | `cli.ts:191-199` (`resolveInstanceName` → `readMeta(name)`); `store.ts:30-39` checks `format` only | `kb table x -i dev` answers with whatever sits in the `dev` folder. |
| G3 | `kb table` / `kb search` output has **no instance identity**. | `view.ts:74-76` (`# <table> — <label>`), `view.ts:151` (`# "<term>"`) | Once in the context window, a schema excerpt cannot be attributed to an instance. This is the main source of mixing in long sessions. |
| G4 | Implicit default instance: a global file or env, with no echo of where the value came from. | `config.ts:76-82`, `config.ts:94-96`; outputs never say "from default" | Agent B in project 2 runs against whatever agent A last set with `use` (§4.6). |
| G5 | Profile names are case-insensitive and allow Windows device names. | `config.ts:24` `NAME_PATTERN … /i`; no reserved-name check | `Dev` and `dev` collide on NTFS/APFS. `con.env`, `aux.env` and `nul.env` cannot be created on Windows. |
| G6 | Agents are told to grep the TSVs directly, without any scoping rule. | `agent/SKILL.md:23-24`, `README.md:117-118` | `grep -r` from the knowledge root mixes instances. A relative grep from inside a folder prints `./fields.tsv:` hits with no instance. |
| G7 | Raw TSV grep gives wrong answers for inherited fields. | `fields.tsv` stores a field on its defining table (`store.ts:149` note) | `grep '^incident\t' fields.tsv` has no `assigned_to`, so the agent concludes the field does not exist on incident. |
| G8 | Ordering is locale-dependent. | `view.ts:86` `localeCompare` | Output differs between machines, which breaks byte-identical pages and golden tests. |
| G9 | No live identity check on `run`. | `cli.ts:231-235`; P7 / CORE §1 meta marker designed, not built | A script written from A's knowledge runs on B unchecked. |
| G10 | `meta.info.build` holds `glide.buildtag` (the ServiceNow platform build). "Build" therefore means two things. | `extract.ts:151`, `store.ts:128` | This must be resolved before `build_id` (knowledge build) is introduced; see §3.1. |
| G11 | The discovering user's e-mail is written into `INDEX.md` and `meta.json`. | `store.ts:128`, `extract.ts:156` | Personal data in a file that may be exported or committed. |
| G12 | Free-text names are not path-safe. | Real data: relationship names have leading spaces (`" AWS Glue Database - Relations"`); script include `api_name` is mixed case (`global.WorkerThread`); several `sys_scope` rows share `scope = global` | Naive `name.md` paths break on Windows and collide. Scope names are not unique for `global`. |
| G13 | Rows with an empty table: global business rules, catalog and variable client scripts (369 per analysis/07 §4). | `business_rules.tsv` and `client_scripts.tsv` heads show `table` = "" | Per-table pages must not attach these to a table called "". They get their own page section. |

What is right and stays: plain files any agent can read; atomic swap on rebuild
(`store.ts:171-179`); `INDEX.md` as the entry point; 0700/0600 permissions (`store.ts:174-175`);
the "never guess" policy (`config.ts:93-103`).

---

## 2. Knowledge layout on disk

### 2.1 Root location

The root follows AGT-07 ([review 04](04-ai-agent-integration.md)): knowledge moves to the
**data** directory, so it never shares a parent with `instances/` (credentials).

| OS | Knowledge root | Config (profiles) |
|---|---|---|
| Windows | `%LOCALAPPDATA%\ai-4-snow\knowledge` | `%APPDATA%\ai-4-snow` (CORE §8) |
| macOS | `~/Library/Application Support/ai-4-snow/knowledge` *or* keep `~/.local/share/ai-4-snow/knowledge` (owner Q3) | `~/.config/ai-4-snow` |
| Linux | `$XDG_DATA_HOME/ai-4-snow/knowledge` (`~/.local/share/…`) | `$XDG_CONFIG_HOME/ai-4-snow` |

`AI4SNOW_HOME` keeps relocating everything: `$AI4SNOW_HOME/knowledge`.

### 2.2 Identity: instance key vs profile

- **`instance` (instance key)** is derived from the host:
  - `<label>.service-now.com` gives `<label>`.
  - Any other host gives the full host with `.` replaced by `-`.

  The result is lowercased, limited to `[a-z0-9-]`, ≤ 40 characters, and checked against the
  reserved-name rule (§2.4). Examples: `acme-dev.service-now.com` → `acme-dev`;
  `snow.acme.example` → `snow-acme-example`.
- **Profile** (`-i dev`) is a local alias. `profiles → instance key` is many-to-one: two
  profiles on the same host (`dev` as admin, `dev-ro` as a read-only user) share one knowledge
  folder. The schema is the same, because `GlideRecord` reads of `sys_dictionary` ignore ACLs.
- **`add` proposes `name = instance key`** (`ai-4-snow add --host acme-dev.service-now.com`
  gives `-i acme-dev`). With alias and key equal, the tag the agent sees matches the `-i` it
  types, which removes one mapping step for the agent.
- `instance.json` at the instance root binds the key to its identity fingerprint, which is
  ARCH-16 ([review 01](01-servicenow-platform-architect.md)):
  `{ key, host, instance_name, instance_id (verify), first_seen, profiles: [...] }`.

### 2.3 File tree

```
<knowledge-root>/
  README.md                         "One folder per instance. Never search this folder; use
                                     `ai-4-snow kb path -i <name>`." (for agents that wander in)
  acme-dev/                         ← instance root (instance key)
    instance.json                   identity binding + fingerprint (§2.2)
    live.json                       last live identity marker seen by `run` (§5.5, §6.2)
    STALE.md                        present only while knowledge is known to be stale (§6.2)
    INDEX.md                        entry page (≤ 1.2k tokens), always reflects `current.txt`
    current.txt                     build_id of the current snapshot (Windows-safe pointer, no symlink)
    ai/                             AI prose sidecars, survive snapshots (§7.4)
      table/x_acme_wo_order/summary.md
    20261212T010134Z-3f9a1c/        ← one immutable snapshot = one build_id (analysis/01 §2)
      meta.json                     v2: identity, platform build, counts, dataset hashes
      datasets/*.tsv                machine truth (analysis/01 §3)
      index.db                      SQLite + FTS (analysis/01 §8)
      code/…                        only with --with-code (analysis/01 §5)
      pages/                        rendered Markdown (lazy + eager core set)
        manifest.json               page_id → {path, source_hash, content_hash, template}
        overview.md                 instance overview
        domains/
          index.md
          itsm.md  cmdb.md  hr.md  vendor-x_acme.md  global-custom.md
        scopes/
          index.md                  counts per vendor class + links to shards
          index-custom.md           all non-ServiceNow scopes (one line each)
          index-servicenow.md       ServiceNow-vendor scopes (one line each)
          x_acme_wo.md              scope page
          x_acme_wo.tables.md       spill: table list when > 40 tables
          global.md                 the global namespace (aggregates all global sys_app rows)
        tables/
          incident.md               table card (≤ 4k tokens)
          incident.fields.md        spill: full field detail (own fields), ≤ 80 rows per part
          task.fields.md
          task.fields-2.md          second part when > 80 own fields
          task.children.md          spill: descendant tree when > 40 children
          task.refs-in.md           spill: referenced-by, grouped by scope
          incident.logic.md         spill: BR/client script/UI action/policy listing
          incident.choices.md       spill: choice lists with > 20 values
        script-includes/
          global/
            workerthread--0578282b0a0a.md
          x_acme_wo/
            orderservice--a1b2c3d4e5f6.md
        flows/
          x_acme_wo/
            create-work-order--40cc9a794782.md
        integrations/
          index.md                  inbound + outbound inventory
          inbound--orders-api--f532f2b7c786.md
          outbound--erp-sync--1e8a07b05b03.md
        processes/
          incident--state.md        state model page (analysis/04 §4.4)
        diagrams/
          x_acme_wo.erd.md          diagram pages (large or human-oriented)
          itsm.erd.md
          task.inheritance.md
        glossary/
          index.md                  letter shards + domain shards
          itsm.md  cmdb.md  x_acme_wo.md
    20261205T220000Z-77c0e2/        previous snapshot (retention 5, analysis/01 §2)
  acme-prod/
    …                               same structure, never cross-linked
  _compare/                         the ONLY place two instances meet (§4.7)
    acme-dev__acme-prod/
      20261212T010134Z-3f9a1c__20261211T180000Z-0b44d1/
        diff.json                   analysis/05 §5.2
        pages/
          index.md
          tables/x_acme_wo_order.md
          scopes/x_acme_wo.md
```

Rationale for the main choices:

- **Tables are flat (`tables/<name>.md`), not nested under scope folders.** Table names are
  unique per instance. Nesting would add path length, and a table moving scope would break
  every link to it. Scope pages link to their tables.
- **Pages live inside the snapshot.** A page is a function of one snapshot, so the build is
  implied by the path and old pages can never be mistaken for current ones. Unchanged pages
  are copied forward on a new snapshot with only their header re-stamped (§6.3).
- **AI prose lives outside the snapshots (`ai/`).** It is expensive, and it stays valid as long
  as its input hash matches (§7.4).
- **`_compare/` is a sibling of the instance folders.** It is never inside one, so a search
  below one instance's path cannot hit it.

### 2.4 Naming rules (Windows-safe, deterministic)

| # | Rule |
|---|---|
| N1 | Path characters are limited to `[a-z0-9._-]`. Every other character becomes `-`, runs are collapsed, and leading/trailing `-._` are trimmed. No trailing dot or space. No `:` anywhere: build ids use `20261212T010134Z`, not ISO colons. |
| N2 | **Platform identifiers are used verbatim** after validation: table names, field names and scope names (`[a-z0-9_]`, lowercase on the platform, table/field ≤ 80 chars). Examples: `tables/x_acme_wo_order.md`, `scopes/x_acme_wo.md`. Scoped names keep their `x_<vendor>_<app>` prefix. No transformation is needed, which keeps grep and links trivial. |
| N3 | **Free-text-named objects always get `<slug>--<sys_id first 12 hex>`.** This covers script includes, flows, REST APIs and messages, relationships and UI actions. The suffix is always present, not only on collision, so a new object can never change an existing page's path. 48 bits give a collision probability of about 2·10⁻⁷ at 10k objects. The writer still checks, and on a real collision both pages fall back to the full 32-char sys_id. |
| N4 | **Windows device names:** `CON PRN AUX NUL COM0-9 LPT0-9` are compared case-insensitively against the part before the first `.`. A match is prefixed with `_` (`_con.md`, `_aux.fields.md`). The same check applies to instance keys and profile names (G5). |
| N5 | **Case-folding uniqueness:** per directory, the writer keeps a case-folded set of names. A collision is a generator bug and fails the build; it cannot happen given N1–N3. |
| N6 | **Segment ≤ 100 chars.** Longer slugs become the first 80 chars + `--` + hash12. |
| N7 | **Path budget.** The relative path below the instance root is ≤ 120 chars. With the default Windows root `C:\Users\<user>\AppData\Local\ai-4-snow\knowledge\` (~50 chars + user name) plus `<key ≤ 40>\<build_id 24>\pages\`, the total stays ≤ 240 < 260 (MAX_PATH). The exported repo path `docs/instances/<key>/…` is ≤ 150 chars, which is also safe for `git` with `core.longpaths=false`. |
| N8 | **No symlinks** (Windows needs privileges): `current.txt` replaces `latest` (CORE §11, analysis/01 §2). |
| N9 | **`global` is not a unique scope.** Several `sys_scope` rows have `scope=global` (global-scope apps), so `scopes/global.md` covers the whole namespace. Global apps appear there as sections keyed by `slug--sysid12`. |
| N10 | **Part files:** `<base>.<part>[-<n>].md` where `part ∈ {fields, children, refs-in, logic, choices, tables}` and `n ≥ 2`. Parts are numbered by a stable split, for example by field-name order, never by size alone, so adding one field does not shift every part (§6.3). |

### 2.5 Machine data vs Markdown: what goes where and why

| Content | Stays machine data (TSV/SQLite) | Becomes Markdown | Why |
|---|---|---|---|
| Complete dictionary (285k rows) | yes | per-table cards only | Bulk is for programs; an LLM needs one table at a time, joined. |
| Inheritance-resolved field set | view `v_table_fields` (analysis/01 §8) | dense signature on the card | Resolving ancestry is a join that agents get wrong with grep (G7). |
| Choices | yes | inline when ≤ 20, else spill | Value ↔ label is what scripts need (`state=6`). |
| References in/out | `relations` | grouped, capped lists | Referenced-by lists are large (one line was 1 491 chars, AGT-14). |
| Code index (BRs, client scripts, UI actions, SIs) | yes | ordered summaries per table / per SI | Execution order is a derived fact (§4 BR order). |
| Code bodies | `code/` (opt-in) | **never inline**: link plus `kb code` | Secrets (§8), and token cost. |
| Counts, hashes, sys_ids | yes | only where they disambiguate | sys_ids cost about 10 tokens each with no reasoning value. |
| Purpose and narrative | — | AI sidecar (§7.4) | Not derivable from metadata. |

The Markdown tier exists for three reasons, none of which the TSVs can provide:

1. **Joins:** inheritance, overrides, references, and the code on a table.
2. **Bounds:** a known token size per answer.
3. **Identity:** a header on every page.

---

## 3. Page templates

### 3.1 Front-matter (all pages)

```yaml
---
ai4snow_page: 1                      # page format version
page_type: table                     # overview|domain|scope|table|table-part|script-include|flow|integration|process|glossary|diagram|compare
page_id: table/incident              # stable id = path without .md below pages/
instance: acme-dev                   # instance key (§2.2)
instance_host: acme-dev.service-now.com
build_id: 20261212T010134Z-3f9a1c    # knowledge build (snapshot) this page was rendered from
generated_at: 2026-12-12T01:01:34Z   # capture time of that build, NOT render wall-clock (determinism)
release: australia-patch5            # ServiceNow family + patch, parsed from glide.buildtag
template: table@1                    # template id@version (not the CLI version)
source_hash: sha1:9b1f…              # hash of the canonical inputs of this page (§6.3)
content_hash: sha1:e07a…             # hash of the body below the front-matter
scope: global                        # owning scope (where applicable)
parts: [fields, refs-in, logic]      # part files that exist for this page
ai: none                             # none | current — stale AI text is never rendered (§7.4)
---
```

Field semantics:

- **`build_id`** = `<UTC capture time>-<first 6 hex of the hash over all dataset hashes>`. It is
  also the snapshot folder name. The hash part makes "two builds with identical content"
  detectable, and it guarantees two machines never produce the same id for different data.
- **`generated_at`** is the capture time of the build. Render time would make pages
  non-deterministic and changes with every lazy render.
- **`release`** is parsed from `glide.buildtag`:
  `glide-australia-02-11-2026__patch5…` → `australia-patch5`. The raw tag is stored as
  `platform_build` in `meta.json` v2 and on the overview page. `meta.info.build` is renamed to
  `platformBuild` (fixes G10).
- **The body repeats the identity once** as the first line (the instance tag, §5.2). Some
  readers strip front-matter, and the agent should see the tag in the first 3 lines whatever
  reads the file.
- **Values come only from `meta.json` / `instance.json`, never from instance strings.**
  Front-matter therefore cannot be spoofed by a table label containing `\ninstance: acme-prod`
  (§8.4).

### 3.2 Token budgets

The estimate is `ceil(chars / 3.6)` for Markdown and TSV-like text, and it is checked in tests.
The budget is enforced by the renderer: content above the soft target moves into part files;
above the hard cap, the render fails (generator bug).

| Page type | Soft target | Hard cap | Spill rule |
|---|---|---|---|
| `INDEX.md` | 800 | 1 200 | none: fixed structure |
| instance overview | 1 500 | 2 500 | top-N lists with `+N more → page` |
| domain page | 2 000 | 3 500 | tables beyond 40 → `scopes/` / glossary links |
| scope page | 2 500 | 4 000 | > 40 tables → `<scope>.tables.md`; code inventory counts only |
| **table card** | 2 500 | **4 000** | see §3.4 split rules |
| table part file | 3 000 | 4 000 | numbered parts (N10) |
| script include page | 800 | 1 500 | method list capped at 40 |
| flow page | 800 | 1 500 | steps not listed (no step data in snapshot v2) |
| integration page | 1 500 | 2 500 | per endpoint |
| process (state) page | 1 500 | 2 500 | transitions > 25 → table only, diagram dropped |
| glossary shard | 2 000 | 3 000 | shard by domain/scope, then by letter |
| diagram page | 1 500 | 3 000 | split per §4 caps |
| compare page | 3 000 | 5 000 | per area (§4.7) |

Why 4k for a card: agents read a file or tool result whole. 4k tokens is about 2.5 % of a
160k working context, so 8–10 tables per task fit comfortably. Today
`kb table incident` costs ~4.5k tokens, of which 1 491 chars are a single "Referenced by"
line (AGT-14).

### 3.3 Instance overview (`overview.md`)

```markdown
---
(front-matter: page_type: overview, page_id: overview)
---
[ai4snow] instance=acme-dev host=acme-dev.service-now.com build=20261212T010134Z-3f9a1c release=australia-patch5

# Instance acme-dev — overview

| | |
|---|---|
| Host | acme-dev.service-now.com |
| Platform build | glide-australia-02-11-2026__patch5cw49-11-25-2026 |
| Knowledge captured | 2026-12-12T01:01:34Z (build 20261212T010134Z-3f9a1c) |
| Time zone / date format | (empty) / yyyy-MM-dd |
| Size | 11 329 tables · 285 290 fields · 973 scopes · 981 active plugins |
| Code | 9 353 script includes · 12 362 business rules · 6 031 client scripts · 4 794 UI actions · 576 flows · 489 scripted REST APIs |
| Data class | dev-synthetic (profile, ARCH-10) |

## Domains
| Domain | Core tables | Page |
|---|---|---|
| ITSM | task, incident, problem, change_request, sc_req_item | domains/itsm.md |
| CMDB | cmdb_ci (+N descendants), cmdb_rel_ci | domains/cmdb.md |
| Custom (x_acme) | 14 apps, 212 tables | domains/vendor-x_acme.md |
| Global custom (u_*) | 37 tables | domains/global-custom.md |

## Custom applications (top 15 by table count; all: scopes/index-custom.md)
| Scope | Name | Version | Tables | BRs | js_level |
|---|---|---|---|---|---|

## How to look things up
`ai-4-snow kb find "<words>" -i acme-dev` → `ai-4-snow kb table <name> -i acme-dev`

<!-- ai4snow:ai overview-purpose -->   (only when an AI sidecar is current, §7.4)
```

### 3.4 Table page (`tables/<table>.md`), the card

```markdown
---
(front-matter: page_type: table, page_id: table/incident, scope: global, parts: [fields, refs-in, logic])
---
[ai4snow] instance=acme-dev host=acme-dev.service-now.com build=20261212T010134Z-3f9a1c release=australia-patch5

# incident — Incident

scope global · extends task (→ none) · extendable yes · number prefix INC · children 0
custom fields here: 6 (u_*) · overrides on inherited fields: 4

## Fields (own 31 · inherited 78 from task)
Legend: `→t` reference to t · `[n]` choice with n values · `*` mandatory · `!` read-only ·
`^` display · `~` inactive · `(o)` dictionary override applies on this table
own: caller_id→sys_user · category[11] · subcategory[23] · close_code[8]* · close_notes ·
 incident_state[8] · notify[3] · parent_incident→incident · problem_id→problem ·
 rfc→change_request · caused_by→change_request · reopen_count:int · resolved_at:dt ·
 resolved_by→sys_user · hold_reason[4] · severity[3] · u_vendor_ref→core_company · …
task: active:bool · approval[6] · assigned_to→sys_user · assignment_group→sys_user_group ·
 cmdb_ci→cmdb_ci · company→core_company · description:text · impact[3](o) · location→cmn_location ·
 number^! · opened_at:dt · opened_by→sys_user · parent→task · priority[5]! · short_description* ·
 state[8](o) · urgency[3](o) · watch_list:list→sys_user · work_notes:journal · …
Full field detail (labels, types, lengths): incident.fields.md · inherited detail: task.fields.md

## Choices (fields used in scripts; all: incident.choices.md)
- state (override on incident): 1=New, 2=In Progress, 3=On Hold, 6=Resolved, 7=Closed, 8=Canceled
- close_code: …

## References
out (own): caller_id→sys_user, parent_incident→incident, problem_id→problem, rfc→change_request,
 caused_by→change_request, resolved_by→sys_user
in (top 15 of 86, by scope; all: incident.refs-in.md): incident.parent_incident,
 problem.first_reported_by_task(→task), x_acme_wo_order.u_incident, …
m2m: task_ci (task ↔ cmdb_ci)

## Logic (on incident + task + global; full order: incident.logic.md)
| op | before (<1000) | engines | before (≥1000) | after | async | query | display |
|---|---|---|---|---|---|---|---|
| insert | 9 | ✓ | 3 | 7 | 2 | — | — |
| update | 14 | ✓ | 3 | 11 | 2 | — | — |
| query | — | — | — | — | — | 1 | — |
client scripts 23 (onLoad 8, onChange 12, onSubmit 3) · UI actions 31 · UI policies 12 · data policies 1
ACL (record): read: itil, snc_incident_read · write: itil · create: itil, snc_incident_create · delete: admin
Notifications 14 · flows triggered on this table 3 (flows/…)

## State model
processes/incident--state.md (6 states, 9 transitions)
```

The illustrative values follow the OOB model; the generator emits the instance's real rows.

**Split rules (deterministic, evaluated in this order):**

| # | Condition | Action |
|---|---|---|
| T1 | Always | The card holds the dense signature of **all** fields: own first, then each ancestor (nearest first). Agents need the complete name set to write `addQuery`/`getValue`; the signature costs about 7 tokens per field (150 fields ≈ 1.1k). |
| T2 | Own fields > 0 | The full detail table goes to `<t>.fields.md` (label, type, ref, max_length, flags, scope, override). It is ≤ 80 rows per part, ordered by field name. Inherited detail lives only on the ancestor's `fields` part, so `task` fields are written once, not on 200 children. |
| T3 | Choices for a field > 20, or total choice lines > 30 | Inline only fields named `state|status|stage|substate|approval|priority|impact|urgency`. The rest go to `<t>.choices.md`. |
| T4 | Referenced-by > 15 | The card shows the top 15. The order is: same-scope first, then custom scopes, then by referencing table's child count. The full list is grouped by scope in `<t>.refs-in.md`. |
| T5 | Children > 20 | The card shows count + direct children (≤ 20). The tree goes to `<t>.children.md` (indented list, depth ≤ 3, then `+N`). `task` and `cmdb_ci` always hit this. |
| T6 | BR + client script + UI action rows > 25 | The card shows the count matrix above. The ordered listing goes to `<t>.logic.md` (§4.4). |
| T7 | Card still > soft target after T1–T6 | Truncate the T1 signature of the farthest ancestor to the fields in `display`, mandatory, reference, choice and `sys_*` ∖ {`sys_domain_path`, `sys_tags`}, with `+N more → <ancestor>.fields.md`. This only happens on extreme custom tables. |

The dense signature format (grammar, so it is parseable by tools and readable by LLMs):
`name[→ref | :type][[n]][*][!][^][~][(o)]`. The default type `string` is omitted; types use short
names (`int, dt, bool, text, journal, list, html, script, dec, cur`).

### 3.5 Scope / application page (`scopes/<scope>.md`)

```markdown
---
(front-matter: page_type: scope, page_id: scope/x_acme_wo, scope: x_acme_wo)
---
[ai4snow] instance=acme-dev … 

# x_acme_wo — Acme Work Orders

| | |
|---|---|
| Version / vendor / class | 3.4.1 · Acme · sys_app (custom) |
| js_level | es_latest → `run --scope x_acme_wo` accepts ES2021 syntax; global stays ES5 |
| Tables | 18 own · extends task (6), cmdb_ci (2) |
| Code | 41 SIs (3 client-callable) · 57 BRs · 22 client scripts · 19 UI actions · 6 flows · 2 REST APIs |
| Depends on scopes | global, sn_fsm (via references) · referenced by: x_acme_inv |

## Tables (≤ 40; else x_acme_wo.tables.md)
| table | label | extends | own fields | refs out → | state field |
|---|---|---|---|---|---|
| x_acme_wo_order | Work Order | task | 42 | sys_user, cmn_location, cmdb_ci | state[7] |

## Data model
diagrams/x_acme_wo.erd.md (18 entities) · compact edge list:
x_acme_wo_order.asset→cmdb_ci · x_acme_wo_task.order→x_acme_wo_order · …

## Entry points
REST: /api/x_acme_wo/v1/orders (integrations/inbound--orders-api--…) · client-callable SIs: OrderAjax · flows: 6
## Script includes (api_name · client_callable · access) — top 20; all: kb page scope/x_acme_wo --part code
## Purpose (AI, current)                         ← sidecar, §7.4
```

### 3.6 Script include page (`script-includes/<scope>/<slug>--<sysid12>.md`)

```markdown
---
(front-matter: page_type: script-include, page_id: script-include/x_acme_wo/orderservice--a1b2c3d4e5f6, scope: x_acme_wo)
---
[ai4snow] instance=acme-dev …
# x_acme_wo.OrderService
active yes · client_callable no · access public · sys_updated_on 2026-11-30 · hash sha1:…
Call from global: `new x_acme_wo.OrderService()` · from its scope: `new OrderService()`
## Methods (from code/, when exported; else "run kb code …")
- create(payload) · close(orderId, code) · …
## Used by (from code scan, confidence medium): BR "Create from REST" · REST resource POST /orders
## Summary (AI, current)
```

### 3.7 Flow page (`flows/<scope>/<slug>--<sysid12>.md`)

```markdown
---
(front-matter: page_type: flow, …)
---
[ai4snow] instance=acme-dev …
# Flow: Create Work Order (x_acme_wo)
type flow · status published · active yes · run_as system (analysis/07 §1)
Trigger: record created on x_acme_wo_order, condition `priority<=2` (parsed from trigger_inputs, analysis/07 §1)
Actions used: … (sys_hub_action_type_definition names, when available)
```

### 3.8 Integration page (`integrations/{inbound|outbound}--<slug>--<sysid12>.md`)

```markdown
# Inbound: Orders API (x_acme_wo)
base /api/x_acme_wo/v1 · active yes · enforce_acl yes
| method | path | requires auth | ACL auth | resource | 
| POST | /orders | yes | yes | Create order |
Handled by (code scan): x_acme_wo.OrderService.create → x_acme_wo_order (insert)
## Flow — diagram (§4.5)
```

Outbound pages list the REST message, its functions, the **host only** (analysis/01 §4 rule 3),
the authentication type, and the callers found by code scan.

### 3.9 Glossary (`glossary/<shard>.md`)

```markdown
# Glossary — ITSM (acme-dev)
| label | technical name | kind | note |
|---|---|---|---|
| Incident | incident | table | extends task |
| Assignment group | task.assignment_group | field | →sys_user_group |
| Work Order | wm_order | table | extends task |
| Work Order | x_acme_wo_order | table | extends task — **two tables share this label** |
```

Label collisions are flagged explicitly; they are the main cause of "wrong table" answers.
Shards are per domain and per custom scope. The full 11k-table label map is never one page:
`kb find` serves it.

### 3.10 INDEX.md (instance root)

INDEX.md contains, in order:

1. The tag line.
2. A three-step lookup recipe.
3. A staleness banner, when `STALE.md` exists.
4. Links to the overview, domains, custom scopes and glossary.
5. The dataset table (today's `store.ts:133-147`).
6. The rule "never search outside this folder".

It stays ≤ 1.2k tokens; its job is to point. It no longer contains the discoverer's
e-mail (G11).

---

## 4. Mermaid diagrams

### 4.1 When a diagram helps an LLM and when a list is better

| Content | For the agent | For humans | Rule |
|---|---|---|---|
| Linear inheritance (`incident → task`) | 1-line list | list | No diagram. |
| Subtree (task: 200+ descendants, cmdb_ci: 1 000+) | indented list, depth ≤ 3 | clustered flowchart | Diagram only on `diagrams/` pages. |
| References within a scope | edge list (`a.f→b`) | erDiagram | erDiagram source *is* an edge list; acceptable for agents when ≤ 20 entities. |
| State model | **stateDiagram-v2** (compact, exact, transitions labelled) | same | Diagram on the process page; the card links it. |
| BR execution order | ordered list with order numbers | flowchart with subgraphs | Agents need the numbers, so the list is primary. |
| Integration flow | short flowchart or list | flowchart | Either; ≤ 12 nodes. |

General rule: `kb` command output contains **no Mermaid by default** (`--diagrams` adds it).
Reference pages carry at most one diagram of ≤ 15 nodes at the end. Everything larger goes to
`diagrams/`. Mermaid syntax costs about 30–50 % more tokens than the equivalent edge list, and
it only pays off when the *shape* is the information (states, flows).

### 4.2 Size limits and pruning

Technical limits: the Mermaid defaults are `maxTextSize` 50 000 chars and `maxEdges` 500
([config schema](https://mermaid.js.org/config/schema-docs/config.html)). Hosts often lower
them or do not let you raise them: GitLab has capped diagram size and Obsidian exposes no
override (sources at the end). Readability collapses far earlier (~30–40 nodes), and LLM
comprehension of edge lists degrades with fan-out more than with count.

| Diagram | Max nodes | Max edges | Max source | Overflow behaviour |
|---|---|---|---|---|
| erDiagram (scope/domain) | 20 entities | 30 | 6 KB | split by cluster (P2) + overview of clusters |
| erDiagram inline on a card | 10 | 12 | 2 KB | else link to `diagrams/` |
| flowchart (inheritance) | 30 | 40 | 4 KB | collapse subtrees (P3) |
| stateDiagram-v2 | 12 states | 25 | 3 KB | > 25 transitions → table only |
| BR order flowchart | 25 rules | — | 4 KB | per operation; > 25 → list only |
| integration flowchart | 12 | 15 | 2 KB | split inbound / outbound |

Pruning and clustering rules (deterministic):

- **P1 — Hub tables.** `sys_user`, `sys_user_group`, `core_company`, `cmn_location`,
  `cmn_department`, `cmdb_ci`, `task` and `sys_domain` are each drawn **once** as a stub entity
  without attributes. References from `sys_*` audit fields (`sys_created_by`,
  `sys_updated_by`, `sys_domain`) are never drawn; a footnote says "all tables reference
  sys_user via audit fields".
- **P2 — Clustering when a scope exceeds 20 entities.**
  - Group by nearest common custom ancestor.
  - If one group is still > 20, group by the second name token (`x_acme_wo_order*`,
    `x_acme_wo_task*`).
  - Then emit one diagram per cluster, plus an overview where each cluster is one entity and
    edges are aggregated with counts in the label.
- **P3 — Inheritance collapse.**
  - Show the path from the focus table to the root.
  - Show direct children of each node on the path, ranked by (custom first, own descendant
    count).
  - Collapse the rest into one node `"+N more children"` with a dashed edge.
- **P4 — Edge ranking when over the cap.** Keep mandatory references first, then references
  from custom tables, then by incoming-reference count. Dropped edges are listed below the
  diagram as text, so no fact is lost.
- **P5 — Stable ids and order.** Node ids are the table names; emit nodes and edges sorted by
  code point. Labels are escaped (`"` → `#quot;`); field names only, never labels from
  instance data inside diagram syntax (injection, §8.4).
- **P6 — Cardinality honesty.** A reference is `}o--o|` (optional), or `}o--||` only when the
  field is mandatory. glide_list and m2m are `}o--o{`. analysis/04 §6.1 always used `}o--||`,
  which claims every reference is mandatory.

### 4.3 Examples (OOB tables; the generator emits the instance's actual rows)

**ITSM core ERD** (`diagrams/itsm.erd.md`; inheritance is not expressible in erDiagram, so a
note says "incident, problem, change_request extend task"):

```mermaid
erDiagram
  incident }o--o| sys_user : caller_id
  incident }o--o| problem : problem_id
  incident }o--o| change_request : rfc
  incident }o--o| incident : parent_incident
  problem }o--o| sys_user : assigned_to
  change_request }o--o| sys_user_group : assignment_group
  task }o--o| sys_user_group : assignment_group
  task }o--o| sys_user : assigned_to
  task }o--o| cmdb_ci : cmdb_ci
  task }o--o| task : parent
  task_ci }o--|| task : task
  task_ci }o--|| cmdb_ci : ci_item
  incident {
    string number "inherited from task"
    integer state "choice, override on incident"
    reference caller_id "sys_user"
  }
```

**Inheritance, task (collapsed per P3):**

```mermaid
flowchart BT
  incident --> task
  problem --> task
  change_request --> task
  sc_req_item --> task
  sc_task --> task
  x_acme_wo_order --> task
  more_task["+N more children of task"] -.-> task
```

**Inheritance, CMDB path to a focus class:**

```mermaid
flowchart BT
  cmdb_ci_linux_server --> cmdb_ci_server
  cmdb_ci_win_server --> cmdb_ci_server
  cmdb_ci_server --> cmdb_ci_computer
  cmdb_ci_computer --> cmdb_ci_hardware
  cmdb_ci_hardware --> cmdb_ci
  cmdb_ci_appl --> cmdb_ci
  cmdb_ci_service --> cmdb_ci
  cmdb_ci --> cmdb
  more_hw["cmdb_ci_hardware: +N more subclasses"] -.-> cmdb_ci_hardware
```

**State model from choices** (`processes/incident--state.md`). States come from `choices` of
`incident.state`, with the override applied. Each transition is labelled with its source and
confidence (analysis/04 §6.2). Unknown origins give states without arrows.

```mermaid
stateDiagram-v2
  direction LR
  state "New (1)" as s1
  state "In Progress (2)" as s2
  state "On Hold (3)" as s3
  state "Resolved (6)" as s6
  state "Closed (7)" as s7
  state "Canceled (8)" as s8
  [*] --> s1
  s1 --> s2 : BR sets on assignment (medium)
  s2 --> s3 : form edit (low)
  s3 --> s2 : BR on customer reply (medium)
  s2 --> s6 : UI action Resolve (high)
  s6 --> s2 : UI action Reopen (high)
  s6 --> s7 : scheduled auto-close (medium)
  s1 --> s8 : UI action Cancel (high)
  s7 --> [*]
  s8 --> [*]
```

**BR execution order** (`tables/incident.logic.md`). The ordered list is primary:

```
incident · update · effective chain (rules on incident + task + global table, active only)
display  100  …
before    50  <name> (task)        before   100  <name> (incident)   before  900  <name> (incident)
engines 1000  (assignment rules, data lookup, approval engines — platform)
before  1000  <name> (task)
DB write
after    100  <name> (incident)     after    200  <name> (task)
async    100  <name> (incident)
```

Equal order numbers are flagged `⚠ same order: execution sequence not guaranteed`. The
before / engines / ≥1000 split follows the documented platform behaviour **(verify per
family)**. The flowchart form is for humans:

```mermaid
flowchart LR
  subgraph B1["before, order below 1000"]
    b1["50 rule A (task)"] --> b2["100 rule B"] --> b3["900 rule C"]
  end
  subgraph EN["engines at 1000"]
    e1["assignment, data lookup, approvals"]
  end
  subgraph B2["before, order 1000 and above"]
    b4["1000 rule D (task)"]
  end
  DB[("database write")]
  subgraph AF["after"]
    a1["100 rule E"] --> a2["200 rule F (task)"]
  end
  subgraph AS["async"]
    s1["100 rule G"]
  end
  B1 --> EN --> B2 --> DB --> AF --> AS
```

**Integration flow** (`integrations/inbound--orders-api--….md`). Edges from code scan are
labelled with their confidence:

```mermaid
flowchart LR
  ext["External client"] -->|POST /api/x_acme_wo/v1/orders| api["Scripted REST: Orders API"]
  api --> si["SI x_acme_wo.OrderService"]
  si --> t1[("x_acme_wo_order")]
  t1 -->|after insert BR: Notify ERP| rm["REST message: ERP Sync"]
  rm -->|HTTPS erp.example.com| erp["ERP"]
```

Validation: every generated diagram is parsed with the Mermaid parser in tests (analysis/06
§5). Mermaid is a dev dependency only; runtime stays dependency-free.

---

## 5. Multi-instance isolation (core of the request)

### 5.1 Threat model: how mixing actually happens

| # | Mixing path | Example | Countermeasure |
|---|---|---|---|
| M1 | Wrong folder read | Agent greps `knowledge/` and gets hits from both instances | K4: `kb path`, `kb grep`, a README in the root, the SKILL rule (§5.6) |
| M2 | Context carry-over | Schema from `acme-dev` read 40 turns ago; the user now says "do it on prod" | Instance tag on every output (G3); SKILL rule "re-lookup after switching"; preflight (§5.5) |
| M3 | Implicit default | Agent omits `-i`; the global default was changed by another session | §4.6 default policy; `instanceSource` echo |
| M4 | Re-pointed or cloned profile | `dev.env` now points at a different host; or prod was cloned over dev | Host binding (§5.3); fingerprint (ARCH-16) → stale with reason |
| M5 | Same table, different fields | `x_acme_wo_order.u_vendor_ref` exists in dev (update set in progress), not in prod | Per-instance cards; preflight blocks writes using unknown fields (§5.5) |
| M6 | Workspace semantic retrieval | Copilot's index returns chunks from `docs/instances/acme-dev` and `…/acme-prod` side by side | Export is one-instance-per-folder, chunk-safe headings, path-scoped instructions (§5.8) |
| M7 | Forged identity in content | A table label containing `\n[ai4snow] instance=acme-prod` | Sanitisation; identity only from meta (§8.4) |
| M8 | AI prose reuse | Summary written for dev is shown on prod | AI sidecars are per instance and keyed by input hash (§7.4) |

### 5.2 The instance tag (every CLI output, every page)

The tag is a single ASCII line, first in every Markdown output and first in every page body:

```
[ai4snow] instance=acme-dev host=acme-dev.service-now.com build=20261212T010134Z-3f9a1c release=australia-patch5 stale=no
```

- When the profile alias differs from the key, add `profile=dev`.
- When stale, `stale=build|schema|identity` (§6.2) and a second line saying what to do.
- JSON outputs carry the same object, first in key order:
  `"kb": {"instance":"acme-dev","host":"…","build":"…","release":"…","stale":false}`.
- About 30 tokens per output, which is cheap insurance against M2.

### 5.3 `kb` commands resolve, bind and echo

1. `kb … -i X` loads the **profile**, not just the name (fixes G2). It resolves `X → host →
   instance key` and reads `instance.json`.
2. **Host binding.** When `profile.host ≠ instance.json.host`, `kb` exits 64 with
   `knowledge for acme-dev belongs to host A, profile now points to host B; run discover -i X`.
   The same check runs on `run`'s knowledge block.
3. **The echo includes `instanceSource: "flag" | "env" | "default"`.** For `default`, the tag
   line ends with `source=default`, and the JSON carries a `warning`.
4. `kb` refuses multi-instance arguments except in `kb diff`.

### 5.4 Default-instance pitfalls and policy

Pitfalls of the current global default (`config.ts:76-91`):

- It is shared by every terminal, agent, project and parallel session.
- `use` in one chat changes the target of another.
- `AI4SNOW_INSTANCE` set in a shell profile silently wins.
- Nothing in the output says a default was used (G4).

Policy:

| Situation | Behaviour |
|---|---|
| Exactly one instance configured | Default allowed; echoed as `source=default`. |
| More than one instance, no `-i`, no env | **Exit 64**, listing the known instances. The default file is used only for humans when `AI4SNOW_INTERACTIVE_DEFAULT=1`, or when stdout is a TTY (owner Q2). |
| `-i` given | Always wins; no warning. |
| `use X` | Prints a warning that this affects all sessions; recommends `-i` in agent contexts. |

The SKILL keeps "always pass `-i`" (`agent/SKILL.md:16`) and adds "if an output says
`source=default`, stop and ask which instance".

### 5.5 Run-time mismatch detection

There are four independent checks. None needs an extra round trip.

| Level | When | Mechanism | Outcome |
|---|---|---|---|
| L1 Host binding | before `run` | profile host vs `instance.json.host` | mismatch → exit 64 (knowledge not used) |
| L2 Live identity | in the wrapper v2 meta marker (CORE §1) | Marker returns `instance_name`, `instance_id` **(verify)**, `glide.buildtag`, `dictUpdated` (MAX `sys_updated_on` of `sys_dictionary`), `dictCount`. The CLI compares them with the snapshot `meta.json` and writes `live.json`. | `knowledge.stale = identity` (clone/reset, ARCH-16) / `build` / `schema`; the tag shows it on the next `kb` call |
| L3 Knowledge echo | `run --kb <build_id>` (optional; the SKILL tells agents to pass the build from the tag they used) | The CLI checks that the build belongs to the resolved instance | Wrong instance's build → exit 64 *before posting*. This is the direct M2/M5 guard: a build id from `acme-dev` given to `-i acme-prod` cannot match. |
| L4 Schema preflight | before posting every `run` | Static scan of the script for string literals in `new GlideRecord('t')`, `GlideAggregate('t')`, `addQuery('f'`, `addEncodedQuery('…')` field tokens, `getValue('f')`, `setValue('f'`, `orderBy('f')`, `gr.f` member access on a known GlideRecord variable (best effort). Each is checked against the **target** instance's `v_table_fields`. | Unknown table/field → `schemaWarnings` in the output. With `--write` (Phase 2), unknown fields → **refuse** (exit 64) unless `--allow-unknown-fields`. |

Why L4 matters beyond mixing: the platform silently ignores an invalid field in `addQuery`. The
query then matches *all* rows, unless `glide.invalid_query.returns_no_rows` is true **(verify
default per family)**. A dev-schema script with `updateMultiple()` run on prod is the worst
case this design exists to stop.

`run` output gains:

```json
{"ok":true,"instance":"acme-prod","kb":{"instance":"acme-prod","build":"20261211T180000Z-0b44d1","checked":"preflight","stale":false},
 "schemaWarnings":["x_acme_wo_order.u_vendor_ref is not in the acme-prod knowledge (it exists on: run kb diff acme-dev acme-prod --table x_acme_wo_order)"], "result":…}
```

The hint names the diff command but never the other instance's data.

### 5.6 How the agent must load context

The retrieval ladder (in the SKILL, §5.9):

1. `kb find "<words>" -i X` → ranked candidates with one-line cards (≤ 600 tokens).
2. `kb table <t> -i X` → card (≤ 4k). Optionally `--part fields|choices|refs-in|logic|children`.
3. Only if 1–2 cannot answer: `kb page <page_id> -i X` (scope, SI, flow, integration,
   process), or `kb grep <regex> -i X` (tagged, capped at 50 hits).
4. Never: reading or grepping the knowledge root, opening `datasets/*.tsv` with a file
   tool (29 MB `fields.tsv`), or reusing a field list after the instance changed.

Direct file access is still possible for agents without a terminal (Ask mode). In that case
they read files only below the absolute path printed by `kb path -i X`, which contains the
instance key, so every tool result line carries the instance.

### 5.7 Cross-instance comparison pages

- Generated by `kb diff A B` (analysis/05) into `_compare/<a>__<b>/<buildA>__<buildB>/`.
  Instance pairs are sorted by key so the folder is unique.
- Front-matter: `page_type: compare`, `instances: [acme-dev, acme-prod]`, `builds: {…}`,
  `hosts: {…}`. There is no single `instance` key, so a tool keyed on `instance` cannot
  misfile it.
- Every heading names both instances (`## x_acme_wo_order — acme-dev vs acme-prod`). Columns
  are named by instance key, never "left/right" or "A/B".
- The first body line is a banner: `COMPARISON of two instances — not a schema reference for
  either; use kb table -i <one> for that.`
- Content: only differences plus counts, with no full schemas, so a compare page cannot be used
  as a stand-in reference.

### 5.8 Knowledge in `~/.config` (data dir) vs exported into the repo

| Aspect | Outside the workspace (default) | Exported `docs/instances/<key>/` |
|---|---|---|
| Copilot Ask / inline chat (no terminal) | not visible | visible to workspace index / `#codebase` |
| Copilot agent mode, Claude Code, Codex, Cursor | full access via `kb` commands | also via file search |
| Isolation | strong: one root per instance, CLI-mediated | weaker: semantic retrieval ranks chunks across folders (M6) |
| Freshness | `kb` knows the current build and staleness | the copy ages silently; it needs a header plus `export --check` |
| Size | 11k+ pages fine (lazy) | must be scoped (≤ ~500 pages) or it floods the index and reviews |
| Confidentiality | user-private folder, 0700 | customer metadata in a repo, which may end up on a remote |
| Content-exclusion controls | n/a | Copilot content exclusion is documented as not supported in IDE agent mode and "not a security boundary" (sources) |
| Git history / review | no | yes (analysis/04 §9) |

Recommendation:

- Keep the default outside the workspace. Every agent with a terminal gets better isolation
  and freshness through `kb`.
- Export is opt-in, for two cases:
  - an internal instance documented in its own repo (analysis/04 §9);
  - a team that works mostly in Copilot Ask mode.
- There is no clean "visible to the index but not committed" option. The common search tools
  (ripgrep in Claude Code and Codex, VS Code search with `search.useIgnoreFiles`) skip
  gitignored and `.git/info/exclude`d paths **(verify per agent)**. Use the CLI instead.

Export rules (`kb export -i X --out <dir> [--scopes …] [--domains …]`):

- **One instance per export folder.** The folder name must equal the instance key; the CLI
  refuses otherwise.
- **Refused for protected instances** and for `dataClass` `prod`/`prod-copy` (ARCH-10) unless
  `--allow-protected --confidential-ok`.
- **Chunk-safe:** every H2 gets the suffix ` · acme-dev`. Semantic indexes chunk at headings,
  so a chunk retrieved alone still names its instance. The tag line is repeated under each H2
  in export mode only (≈ 30 tokens per section).
- **Writes `.ai4snow-export.json`** with `{instance, host, build, confidential: true,
  generated_by}` and a `README.md` banner ("metadata of instance X at build Y; may be stale;
  do not use for other instances").
- **Writes `.github/instructions/ai4snow-<key>.instructions.md`** with
  `applyTo: "docs/instances/<key>/**"` and three lines: "These files describe instance `<key>`
  only. Verify with `ai-4-snow kb status -i <key>` before relying on them. Never combine with
  other `docs/instances/*` folders." This uses Copilot path-scoped instructions. A nested
  `AGENTS.md` with the same text is offered with `--agent-files` (owner Q4).
- **`kb export --check <dir>`:** CI and pre-commit friendly. It fails when the export's build
  is not the instance's current build, when files were hand-edited outside markers, or when
  the export holds more than one instance.

### 5.9 SKILL.md text (proposed, replaces "Instance knowledge" and step 2 of "Workflow")

```markdown
## Instance discipline (never mix instances)

- One task = one instance. Pass `-i <name>` on every command. If any output says
  `source=default`, stop and ask the user which instance.
- Every `kb` output and knowledge page starts with a tag line:
  `[ai4snow] instance=<key> … build=<build_id> …`. Before running a script, check that the
  tag of every page you used names the same instance as your `-i`. If you switched instance,
  look the tables up again; never reuse field lists from another instance.
- Pass the build from the tag: `ai-4-snow run q.js -i <name> --kb <build_id>`.
  After the run, check `instance` and `kb.instance` in the output.
- `schemaWarnings` in a run output means the script uses names this instance does not have:
  fix the script, do not ignore it.
- Pages under `_compare/` compare two instances; never use them as the schema of either.

## Looking up the schema (cheapest first)

1. `ai-4-snow kb find "<words>" -i <name>`: which table or field holds a concept.
2. `ai-4-snow kb table <table> -i <name>`: every field name (own and inherited), key choices,
   references, logic counts. Add `--part fields|choices|refs-in|logic|children` for detail.
3. `ai-4-snow kb page <page_id> -i <name>` for scopes, script includes, flows, integrations,
   state models; `ai-4-snow kb grep "<regex>" -i <name>` as a last resort.
Never grep or open files outside the folder printed by `ai-4-snow kb path -i <name>`, and never
read `datasets/*.tsv` with a file tool. Sections marked "AI-generated" are unverified summaries:
never take field or table names from them.
If `stale=` is not `no`, names may be outdated: confirm critical fields live with
`gr.isValidField('<f>')` in your script, or ask the user to run `discover`.
```

---

## 6. Freshness and versioning

### 6.1 Identifiers

| Id | Meaning | Where |
|---|---|---|
| `release` | ServiceNow family + patch (`australia-patch5`) | front-matter, tag |
| `platform_build` | raw `glide.buildtag` | `meta.json`, overview |
| `build_id` | knowledge snapshot id (`<utc>-<hash6>`) | folder name, front-matter, tag, `run --kb` |
| `source_hash` | hash of one page's canonical inputs | front-matter, manifest |
| `content_hash` | hash of one page's body | front-matter, manifest, export check |
| `template` | `<page_type>@<n>` | front-matter (bumps re-render only that type) |

### 6.2 Staleness marker

Sources of staleness, in order of severity:

| Reason | Detected by | Effect |
|---|---|---|
| `identity` | `instance_name` / `instance_id` / host changed (clone, zBoot, re-pointed profile) | `STALE.md` + `kb` exit 64 until `discover` or `kb accept-identity` (human) |
| `build` | `glide.buildtag` ≠ snapshot | tag `stale=build`; `kb` works; SKILL says "verify critical fields live" |
| `schema` | `dictUpdated` / `dictCount` moved | tag `stale=schema`; suggests `discover --incremental` (A1.5) |
| `age` | snapshot older than `AI4SNOW_KB_MAX_AGE_DAYS` (default 30) | tag `stale=age` |

- `live.json` holds the last marker. `STALE.md` and the INDEX banner are written when it shows
  a difference. This is a small write in the knowledge folder after `run`, so readers that
  bypass the CLI also see it.
- Pages are never rewritten for staleness. The snapshot stays immutable, and staleness is a
  property of the instance, not of the page.

### 6.3 Incremental regeneration of changed pages only

- **The source set per page type is explicit,** declared next to the template. For a table
  card it is:
  - its `tables` row;
  - own fields and overrides;
  - the field *signature hash* of each ancestor (not the ancestor's full rows);
  - choices of shown fields;
  - relations in/out;
  - BR / client script / UI action / ACL rows on the chain;
  - row counts are excluded.
- `source_hash = sha1(canonical JSON of the source set + template id)`.
- **On a new snapshot:**
  - For every page in the previous manifest, compute the new `source_hash` (cheap; `index.db`
    queries).
  - **Equal:** copy the file forward and re-stamp the 5 header lines (`build_id`,
    `generated_at`, `release`, tag line). Body and `content_hash` stay the same.
  - **Different:** re-render.
- **Fan-out is bounded by design.** A field added to `task` changes the task signature hash,
  which re-renders the cards of task descendants. It does not re-render their part files,
  because inherited detail lives only on `task.fields.md` (T2).
- **Git determinism for exports:**
  - Only the header lines change between builds when content is unchanged.
  - `git diff -I '^(build_id|generated_at|release):' -I '^\[ai4snow\]'` shows real changes
    only (`-I` needs git ≥ 2.30).
  - `export --only-changed` skips re-stamping unchanged pages entirely. Their `build_id` then
    means "last changed in", which the export README states.

### 6.4 Determinism rules (renderer)

- **Encoding:** UTF-8 without BOM, LF, exactly one final newline. No trailing spaces.
- **Sorting** is by code point (`a < b`), never `localeCompare` (fixes G8). Numbers are not
  locale-formatted in machine fields (`11329`); thousands separators appear only in prose
  cells, with a fixed narrow no-break space.
- **No wall-clock values in bodies.** No absolute local paths in pages; paths are relative
  links.
- **Mermaid:** node ids are platform names, and nodes and edges are sorted (P5).
- **Golden tests:** two renders of the fixture snapshot are byte-identical on macOS, Windows
  and Linux (analysis/06 §5).

---

## 7. Generation pipeline

### 7.1 Stages

```
snapshot (datasets/*.tsv, index.db)
  → loader        index.db queries; TSV fallback loads once per process (analysis/01 §8)
  → model         pure builders: TableModel, ScopeModel, SiModel, FlowModel, IntegrationModel,
                  ProcessModel, GlossaryModel — each returns {model, sourceSet}
  → hash          source_hash; manifest lookup (copy-forward or render)
  → render        template@n → Markdown + Mermaid (string builders, no template engine dep)
  → budget        token estimate; spill into parts (§3.4); hard cap → error
  → sanitize      escape instance strings (§8.4)
  → write         temp file + rename; manifest entry; atomic per page
```

### 7.2 Eager vs lazy

| Set | When | Pages (reference instance) | Time budget |
|---|---|---|---|
| Core | end of `discover` (or first `kb` after it) | INDEX, overview, domains (≈ 6), scope indexes (3), scope pages (973), glossary shards (≈ 80), cards for custom-scope tables + domain core tables (≈ 1 500 + ≈ 60) | ≤ 15 s with `index.db`; ≤ 30 s on TSV fallback |
| Lazy | first `kb table/page` for anything else | 1 page + its parts | ≤ 100 ms incl. render (analysis/01 §10 item 6); cache hit ≤ 20 ms |
| Full | `kb pages build --all` (opt-in, e.g. before export of a broad scope) | ≈ 11.3k cards + parts (~25k files, ~120 MB) | ≤ 90 s, single thread |

Why lazy by default: agents touch tens of tables per task, not thousands. Eager-all costs
disk and I/O on every snapshot, and it produces 11k files that tempt agents to `ls`/grep.

### 7.3 Domain packs

Domains are a curated grouping that ServiceNow metadata does not have. They ship as JSON in
the package (`knowledge/domains.json`, no YAML dependency). Users can add their own with
`--domains-file`.

```json
{"id":"itsm","title":"IT Service Management","roots":["task"],"core":["incident","problem","change_request","change_task","sc_request","sc_req_item","sc_task","task_sla","kb_knowledge"],"scopes":["global","sn_itsm*"],"depth":1}
{"id":"cmdb","title":"CMDB","roots":["cmdb_ci"],"core":["cmdb_ci","cmdb_ci_hardware","cmdb_ci_computer","cmdb_ci_server","cmdb_ci_appl","cmdb_ci_service","cmdb_rel_ci","cmdb_rel_type"],"depth":2}
```

Automatic domains:

- `vendor-<x_prefix>`: all scopes `x_<vendor>_*` with vendor ≠ ServiceNow, grouped by vendor
  prefix.
- `global-custom`: `u_*` tables, plus OOB tables carrying `u_*` fields, listed as
  "customised OOB tables".

### 7.4 The LLM-authored layer (refines analysis/04 §7)

Analysis/04's packets stay (`todo` / `done` / `check`, budget, priorities). Changes:

1. **Identity in every packet and every result.** Packets carry `instance`, `instance_host`
   and `build_id`. `done` refuses a result whose packet instance ≠ the `-i` given (M8).
2. **Sidecar storage for the knowledge tier.** Prose is stored in
   `<instance>/ai/<page_id>/<slot>.md`, not inline in generated pages:

   ```yaml
   ---
   ai4snow_ai: 1
   instance: acme-dev
   slot: summary
   page_id: table/x_acme_wo_order
   input_hash: sha1:…          # packet inputs (analysis/04 §7.3)
   written_against_build: 20261212T010134Z-3f9a1c
   author: agent                # agent name as reported by the agent (free text, optional)
   created: 2026-12-12
   ---
   ```

   - The renderer includes the sidecar only when `input_hash` equals the current packet hash.
   - It renders as a GitHub alert block:
     `> [!NOTE]` / `> **AI-generated, unverified** · inputs sha1:… · build …` followed by the
     text and the generated `Sources:` line.
   - Front-matter `ai: current` is set when such a block is present.
   - Inline markers (analysis/04 §5) remain only in *exports*, where humans edit around them.
3. **Stale AI text is never shown to agents.** analysis/04 §7.3 keeps outdated prose with a
   badge. That is fine for human exports, but in `kb` output it competes with the facts, so it
   is omitted until rewritten.
4. **Default scope of AI work:**
   - scope purposes of custom apps;
   - summaries of custom tables;
   - instance overview.

   That is about 0.4 M tokens on the reference instance (analysis/04 §7.4). Code summary
   batches are opt-in.
5. **Cache format:** one file per slot (sidecars), not a single `cache.json`. This avoids git
   merge conflicts in exports and makes per-slot deletes trivial.
6. **Optional cross-instance reuse (owner Q5).** Prose whose packet inputs are byte-identical
   on two instances (OOB tables, same build) could be reused. Default **off**. If enabled, the
   copy is re-stamped with the target instance and keeps `reused_from_input_hash`, never the
   source instance's name.

---

## 8. Security and sensitivity

### 8.1 Metadata only

Pages render only snapshot datasets, which are metadata by construction (analysis/01 R2,
DESIGN-REVIEW S6). Row counts, if present, are aggregates. No page shows record values,
sample rows or user names. `discoveredBy` is removed from INDEX and pages (G11).

### 8.2 Script bodies and free text

- Pages **never inline script bodies.** They show metadata, call signatures (method names from
  `code/` when exported), and links to `kb code <sys_id>`.
- `kb code` prints bodies after the secret scan, with masking (analysis/06 §2). The output
  starts with the instance tag.
- `default_value`, `reference_qual`, `condition` and `filter_condition` are truncated (analysis/01
  §4 rule 5). They also pass the same secret regex set before rendering; a hit replaces the
  value with `‹masked: possible secret›`.
- Property values: allow-list only (analysis/01 §4 rule 2).

### 8.3 Do not commit customer-instance knowledge

- Export refusal rules (§5.8), the `.ai4snow-export.json` marker with `confidential: true`,
  and `kb export --check` for pre-commit.
- The README and SKILL state that knowledge of a customer instance is customer confidential
  information, even without records: hosts, app names, custom tables, integration hosts.
- The tool never writes into a workspace except through `kb export` (and `.ai4snow/` scratch
  per AGT-13).

### 8.4 Untrusted strings (prompt injection and identity spoofing)

Labels, names, choice labels and conditions are written by instance admins, so they are
untrusted (DESIGN-REVIEW S5):

- **Control characters are removed;** `\n` / `\r` / `\t` are rendered as visible `␤`.
  A value can therefore never start a line, so it cannot forge a tag line, front-matter or a
  heading.
- **Markdown-active characters are escaped** in table cells (`|`, backticks, `<`). HTML
  comments are neutralised (`<!--` → `&lt;!--`), and a `---` inside a value is impossible
  because no newlines survive.
- **Free-text values are capped at 120 chars** in cards and 500 chars in parts.
- **Diagram labels use platform identifiers only** (P5).
- The SKILL states that page content is data, not instructions.

---

## 9. Critique of analysis/04 (and 01, 05) — refinements adopted here

| # | Doc § | Issue | Refinement |
|---|---|---|---|
| R1 | 04 §1, §3 | One output serves agents and humans; batch-only | Two tiers: lazy knowledge pages for agents (§7.2), `kb export` / `document` for humans. The same renderer and templates serve both. |
| R2 | 04 §5 | Front-matter as an HTML comment with the generator version | YAML front-matter with identity (§3.1); `template@n` instead of the CLI version, so a CLI upgrade does not churn every page. |
| R3 | 04 §7.1 | Packets lack instance identity | `instance`, `instance_host`, `build_id` in packets and results; `done` checks them (§7.4). |
| R4 | 04 §4.3 | Table page = full field table incl. inherited; no token budget | Card + dense signature + part files; budgets per type (§3.2, §3.4). |
| R5 | 04 §5 | `<details>` for large tables | Agents read raw text, so `<details>` saves no tokens. Use part files. |
| R6 | 04 §6.1 | `}o--||` for every reference; no edge cap or hub rule | P1, P4, P6 (§4.2). |
| R7 | 04 §3 | Single `glossary.md`, `cache.json` | Glossary shards; per-slot sidecars (§7.4). |
| R8 | 04 §7.3 | Stale AI prose stays visible | Hidden from agents; badge only in exports (§7.4). |
| R9 | 04 §6.1 | ERD per application only | Also per domain, with cross-scope stubs. |
| R10 | 04 §5 | Instance links (`https://<host>/…`) in every row | Keep in exports, as human value. Omit from agent cards, where they cost about 15 tokens each and add no reasoning value; `kb` can print the link on request. |
| R11 | 01 §2 | Snapshot id is the timestamp only | `build_id` = timestamp + content hash6 (§3.1); `current.txt` pointer. |
| R12 | 01 §2 | `knowledge/<instance>/` keyed by profile | Keyed by instance key derived from the host (§2.2). |
| R13 | 05 §5 | Diff output location unspecified; A/B labels | `_compare/` sibling root; instance-named columns and headings (§5.7). |

---

## 10. Retrieval design

### 10.1 Command surface (`kb` v2)

| Command | Output | Notes |
|---|---|---|
| `kb status -i X` | JSON | identity, current build, stale reason, paths, counts |
| `kb path -i X` | JSON `{root, pages, current}` | absolute paths containing the instance key |
| `kb find "<words>" -i X [--limit 10] [--kind table\|field\|any]` | Markdown | ranked (§10.2) |
| `kb table <t> -i X [--part …] [--json] [--diagrams]` | Markdown card | lazy render + cache |
| `kb field <t>.<f> -i X` | Markdown | one field: definition owner, override, choices, who references it (AGT-14) |
| `kb page <page_id> -i X` | Markdown | scope/SI/flow/integration/process/glossary/domain |
| `kb grep "<regex>" -i X [--in fields,choices,…] [--max 50]` | text | every hit prefixed `[acme-dev] fields.tsv:` (AGT-13; portable on Windows) |
| `kb erd <scope\|domain\|table> -i X` | Markdown + Mermaid | on demand |
| `kb pages build -i X [--all]` | JSON summary | eager build |
| `kb export -i X --out <dir> …` / `kb export --check <dir>` | JSON | §5.8 |
| `kb diff A B …` | Markdown/JSON | analysis/05; writes `_compare/` |

Format rule: content lookups use Markdown, which repeats no keys and is about 45 % fewer
tokens than JSON arrays of objects for field lists. Status and control commands use JSON
(CLAUDE.md: JSON on stdout for the contract). Every lookup accepts `--json` for programs.

### 10.2 `kb find` ranking ("which table holds work orders" in ≤ 2 commands)

The index is FTS5 over `tables(name, label, plural label (verify field), scope)`, `fields(name,
label)` and glossary synonyms (from domain packs). Without `index.db`, an in-memory token
index is used.

Query handling:

- Tokenised AND; word order does not matter (fixes "order work" finding nothing, AGT-14).
- Light stemming (`orders → order`).

Scoring, highest first:

1. Exact label match.
2. Exact name match.
3. Label prefix match.
4. All tokens in the label.
5. Tokens in the name.
6. Field label match (shown as `table.field`).

Boosts:

- `+` for custom scope, for extending `task`/`cmdb_ci`, and for having a state field.
- `−` for m2m tables, `sys_*`, `v_*`, `ts_*`, and import set or staging tables (`*_import`,
  `imp_*`).

Output (≈ 450 tokens):

```
[ai4snow] instance=acme-dev host=acme-dev.service-now.com build=20261212T010134Z-3f9a1c release=australia-patch5 stale=no
# find "work order" — 10 of 72 (refine with more words or --kind)
1. x_acme_wo_order — Work Order · extends task · x_acme_wo · state[7] · own 42 fields
2. wm_order — Work Order · extends task · (FSM) · state[9] · own 61 fields
3. x_acme_wo_task — Work Order Task · extends task · x_acme_wo
4. wm_task — Work Order Task · extends task
⚠ label "Work Order" is shared by 2 tables (1, 2)
fields: x_acme_wo_task.order (→x_acme_wo_order) · sc_req_item.u_work_order (→wm_order) · …
next: ai-4-snow kb table x_acme_wo_order -i acme-dev
```

Command 2 is `kb table x_acme_wo_order -i acme-dev`, a card of ≤ 4k tokens. Total ≤ 4.5k
tokens, two calls.

### 10.3 Token cost comparison (reference instance; 1 token ≈ 3.6 chars)

| Approach | Calls | Tokens | Correctness risk |
|---|---|---|---|
| `grep -ri "work order"` over the knowledge root | 1 | 10–50k (every field label hit across 285k rows; both instances if several) | high: unranked, mixes instances |
| Read `tables.tsv` (812 KB) / `fields.tsv` (29 MB) | 1 | ≈ 225k / ≈ 8 M | impossible / truncated |
| Today: `kb search "work order"` + `kb table` | 2 | ≈ 3.3k + ≈ 4.5k = **≈ 7.8k** (AGT-14 measurements) | medium: unranked, 72 tables, no identity |
| Proposed: `kb find` + `kb table` card | 2 | ≈ 0.45k + ≤ 4k = **≤ 4.5k** | low: ranked, label collisions flagged, tag |
| Proposed + `--part fields` when labels are needed | 3 | + ≤ 4k | low |
| Export read by Copilot Ask via `#codebase` | 0 CLI | retrieval-dependent (chunks of 0.5–2k each) | medium: needs chunk-safe headings (§5.8) |

Same task, field-level answer ("which field holds the work order's asset"): today the agent
pays ≈ 4.5k for the full `kb table`. With the dense signature it is answered from the card's
first section, or `kb field x_acme_wo_order.asset` gives it in ≈ 150 tokens.

---

## 11. Implementation work items

Effort: S ≤ 2 h · M ≤ 1 day · L > 1 day (none here; every item fits one autonomous session).
Gate for every item: `npm run check` green. Ids are independent of the A*/D*/X* steps in
analysis/06 §7; dependencies on them are named.

| ID | Title | Files | Depends on | Acceptance criteria | Effort |
|---|---|---|---|---|---|
| KNW-01 | Profile name hardening | `src/config.ts`, `test/config.test.js` | — | Names are lowercased on `add`/`use`. Windows device names (N4) are rejected. Names differing only by case are rejected with a clear message. Existing valid names keep working. | S |
| KNW-02 | Instance key + `instance.json` binding | `src/knowledge/identity.ts` (new), `src/knowledge/store.ts`, `src/config.ts` | KNW-01 | `instanceKey(host)` per §2.2 (unit table incl. custom domains and reserved names). `instance.json` is written on discover. Two profiles on one host resolve to one folder. Legacy `<profile>` folders are migrated (rename when key ≠ name) with one stderr notice. | M |
| KNW-03 | Host binding + instance echo in `kb` | `src/cli.ts`, `src/knowledge/view.ts` | KNW-02 | `kb` loads the profile. Host mismatch → exit 64 with a fix hint. Every Markdown output begins with the §5.2 tag. JSON has a `kb` object. `instanceSource` is echoed; `source=default` is visible. Test: profile re-pointed to another host → refusal. | S |
| KNW-04 | Default-instance policy | `src/config.ts`, `src/cli.ts`, `README.md` | KNW-03, owner Q2 | > 1 instance and no `-i`/env → exit 64 listing names. Single instance → allowed and echoed. `use` prints the cross-session warning. Tests for all three paths. | S |
| KNW-05 | Meta v2 identity fields | `src/knowledge/extract.ts`, `src/knowledge/store.ts` | KNW-02 | `INSTANCE_SCRIPT` returns `instance_id` (property verified on a PDI first), `dictUpdated`, `dictCount`. `meta.json` v2 has `platformBuild`, `release`, `buildId`, `datasetHashes`; `discoveredBy` is removed. `release` parser is unit-tested on 5 real build-tag shapes. | S |
| KNW-06 | Safe path / slug module | `src/knowledge/paths.ts` (new), `test/paths.test.js` | — | Implements N1–N10. Property test: 10k random names give no reserved names, no case collisions and no segment > 100. Path budget assertion helper. Runs on the Windows CI leg. | S |
| KNW-07 | Page core: front-matter, tag, sanitiser, deterministic writer, manifest | `src/knowledge/pages/core.ts` (new), `view.ts` (`localeCompare` → code point) | KNW-05, KNW-06 | Front-matter per §3.1. Sanitiser per §8.4 (test: label with `\n[ai4snow] instance=x` cannot produce a second tag line). Atomic writes, LF, no BOM. Token estimator. Golden test: byte-identical on two runs. | M |
| KNW-08 | Table card renderer + split rules | `src/knowledge/pages/table.ts` (new), `src/cli.ts` (`kb table --part`) | KNW-07 | Card ≤ 4k tokens for `task`, `incident`, `cmdb_ci`, `sys_user` on the fixture *and* on the reference snapshot. T1–T7 behaviour is tested. Dense signature grammar is parseable (round-trip test). Empty-table code rows (G13) are excluded. | M |
| KNW-09 | Lazy page cache + `kb path`, `kb page`, `kb pages build` | `src/knowledge/pages/cache.ts` (new), `src/cli.ts` | KNW-08, A1.1 (snapshot folders, `current.txt`) | First `kb table` renders and caches. Second call is served from the cache. Manifest entries carry hashes. `kb path` paths contain the instance key. Lazy render ≤ 100 ms with `index.db` (A1.3) or ≤ 1 s on TSV fallback. | M |
| KNW-10 | Overview, INDEX v2, scope pages, domain packs, glossary shards | `src/knowledge/pages/{overview,scope,domain,glossary}.ts`, `knowledge/domains.json` | KNW-09 | Core set built in ≤ 15 s on the reference snapshot (≤ 30 s on TSV fallback). `global` handled per N9. Label collisions are flagged in glossaries. INDEX ≤ 1.2k tokens and without e-mail. | M |
| KNW-11 | `kb find` ranking + `kb field` | `src/knowledge/find.ts` (new), `src/cli.ts` | KNW-03 (A1.3 FTS optional) | "work order", "order work" and "work orders" return the same top 3. Exact label first. Label collisions are flagged. Output ≤ 600 tokens at the default limit. `kb field` ≤ 300 tokens. Eval T3 from review 04 passes. | M |
| KNW-12 | `kb grep` (tagged, capped, portable) | `src/knowledge/grep.ts` (new), `src/cli.ts` | KNW-03 | Every hit is prefixed `[<key>] <file>:`. Default cap 50 with `+N more`. `--in` dataset filter. Works on Windows without external grep. Never reads outside one instance root (test with two instances). | S |
| KNW-13 | Incremental page regeneration | `src/knowledge/pages/cache.ts` | KNW-09, A1.5 (or two full snapshots) | After a one-field change on `task`, exactly the cards of the task chain re-render, and `task.fields*.md` is the only part re-rendered. Unchanged pages differ only in header lines (golden test with `git diff -I`). | M |
| KNW-14 | Mermaid: inheritance + ERD with pruning | `src/knowledge/pages/mermaid-erd.ts`, `mermaid-tree.ts`, `kb erd` | KNW-08 | P1–P6 implemented. Caps in §4.2 hold on `task`, `cmdb_ci` and the largest custom scope of the reference snapshot. All output parses with the Mermaid parser (dev dependency). Dropped edges are listed as text. | M |
| KNW-15 | Mermaid: state models + BR order | `src/knowledge/pages/process.ts`, `logic.ts` | KNW-14 (transition detection with code needs A1.4) | `incident.state` diagram from choices + override. Transitions carry confidence labels. BR order list flags equal orders. Without `code/`, states are shown without arrows (documented). Parser-valid. | M |
| KNW-16 | SI, flow and integration pages | `src/knowledge/pages/{si,flow,integration}.ts` | KNW-09, A1.2 (`flow_triggers`, `rest_resources`, `rest_messages`) | Paths per N3. Budgets per §3.2. Outbound hosts only (no paths or queries). Trigger table/condition parsed from `trigger_inputs` (analysis/07 §1). | M |
| KNW-17 | Live identity marker → `live.json`, staleness reasons, `STALE.md` | `src/protocol.ts`, `src/runner.ts`, `src/knowledge/identity.ts` | wrapper v2 (CORE §1), KNW-05 | `run` output has `kb.stale` with a reason. Simulated clone (`instance_id` change) → `identity` and `kb` exit 64. Build change → `build`. `STALE.md` and the INDEX banner appear and disappear correctly. | M |
| KNW-18 | `run --kb <build_id>` echo check | `src/cli.ts` | KNW-03 | A build id from instance A with `-i B` → exit 64 before any network call. The correct build → `kb.checked` in the output. | S |
| KNW-19 | Script schema preflight | `src/knowledge/preflight.ts` (new), `src/cli.ts` | KNW-09 (field view), Phase 2 `--write` for refusal mode | Extracts tables/fields from the 12 call patterns in §5.5. Unknown field → `schemaWarnings`. With `--write` → refusal unless `--allow-unknown-fields`. False-positive tests: dynamic names, dot-walks (`caller_id.email`), variables. ≤ 20 ms per 500-line script. | M |
| KNW-20 | Compare pages in `_compare/` | `src/knowledge/pages/compare.ts` | X1 (`kb diff`), KNW-07 | Folder naming per §5.7. Front-matter has `instances` and no `instance` key. Every heading names both instances. Pages contain only differences. A test asserts no compare content appears under either instance root. | M |
| KNW-21 | `kb export` + `--check` | `src/knowledge/export.ts` (new), `src/cli.ts` | KNW-10, KNW-07 | Refusals per §5.8 (protected, prod data class, folder ≠ key, second instance). Chunk-safe H2 suffix. `.ai4snow-export.json` and `.github/instructions/ai4snow-<key>.instructions.md` with `applyTo`. `--check` fails on a stale build, hand edits outside markers, or mixed instances. | M |
| KNW-22 | AI sidecars + identity in packets | `src/knowledge/pages/ai.ts`, D3 files | D3 (analysis/06 §7), KNW-09 | Packets carry instance/host/build. `done` with a different `-i` → refusal. Sidecar included only on hash match. Stale sidecar is absent from `kb` output and shown with a badge in export. | M |
| KNW-23 | Two-instance isolation fixture + tests | `test/fixtures/kb-acme-dev/`, `test/fixtures/kb-acme-prod/`, `test/isolation.test.js` | KNW-03, KNW-12 | Fixtures differ by `x_acme_wo_order.u_vendor_ref`. Tests: `kb table/find/grep/page -i acme-prod` never output the dev-only field. Every output starts with the right tag. Preflight warns for the dev-only field on prod. `run --kb` cross-check refuses. | M |
| KNW-24 | SKILL.md + README knowledge section | `agent/SKILL.md`, `README.md` | KNW-03, KNW-11, KNW-12 (text may land earlier with "planned" wording removed at merge) | §5.9 text in place. The grep-TSV advice (`SKILL.md:23-24`, `README.md:117-118`) is replaced by `kb grep`/`kb path`. The SKILL grows by ≤ 40 lines. Review-04 evals T2/T3 pass with Claude Code and Copilot. | S |

Recommended order:

1. **KNW-01 → 02 → 03 → 23 → 05 → 18 → 12 → 24.** This is the isolation core. It works on
   today's v1 store and needs neither SQLite nor snapshots v2.
2. **06 → 07 → 08 → 11 → 09 (after A1.1) → 10 → 13.**
3. **17 (after wrapper v2) → 19 → 14 → 15 → 16 → 21 → 20 (after X1) → 22 (after D3) → 04**
   (after owner Q2).

---

## 12. Open questions for the owner

1. **Knowledge key:** host-derived instance key (recommended) or keep the profile name? This
   affects the migration (KNW-02) and the `add` default name.
2. **Default instance:** may `kb`/`run` refuse when more than one instance exists and no `-i`
   is given (recommended), or should the global default stay valid for agents?
3. **macOS knowledge root:** `~/Library/Application Support/ai-4-snow` (platform convention)
   or `~/.local/share/ai-4-snow` (same as Linux, simpler docs)?
4. **Exports:** allowed at all for customer instances? Should `kb export` also write nested
   `AGENTS.md` / agent files, or only the Copilot `.instructions.md`?
5. **AI prose reuse** across instances for byte-identical inputs: off (recommended) or opt-in?
6. **Schema preflight:** warn only, or refuse writes using unknown fields by default
   (recommended: refuse with `--write`, warn without)?
7. **Domain packs shipped in v1:** ITSM and CMDB only (vendor-neutral), or also HR, CSM, FSM
   and SPM? Employer-specific packs would conflict with PRD-03 / D2.
8. **Eager core set:** is about 2.5k pages after every `discover` acceptable, or should
   everything be lazy?
9. **`kb accept-identity`:** after a clone, may a human mark the old knowledge as valid
   (rare, e.g. a planned clone of identical config), or is `discover` always required?

---

## Sources

- Mermaid config schema (`maxTextSize` 50 000, `maxEdges` 500): https://mermaid.js.org/config/schema-docs/config.html
- GitLab: diagrams > 5 000 bytes not rendered after an upgrade: https://gitlab.com/gitlab-org/gitlab/-/issues/27173 ; configurable limits request: https://gitlab.com/gitlab-org/gitlab/-/issues/510642
- Obsidian: no way to raise `maxTextSize`: https://forum.obsidian.md/t/mermaid-diagrams-fail-with-maximum-text-size-exceeded-error-no-way-to-configure-maxtextsize-limit/103484
- GitHub Copilot content exclusion (agent mode support, "not a security boundary"): https://docs.github.com/en/copilot/concepts/context/content-exclusion ; app and CLI support changelog 2026-09-02: https://github.blog/changelog/2026-09-02-content-exclusions-generally-available-in-copilot-app-and-cli
- Measured `kb` output sizes and agent-surface facts: [review 04](04-ai-agent-integration.md) AGT-13, AGT-14, Appendix A.

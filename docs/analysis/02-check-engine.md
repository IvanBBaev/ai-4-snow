# Analysis design 02 — Check engine (L1)

Part of [DESIGN-INSTANCE-ANALYSIS.md](../DESIGN-INSTANCE-ANALYSIS.md). Design only.
The catalogue of concrete checks is in [03-check-catalogue.md](03-check-catalogue.md).

---

## 1. Purpose

Turn a snapshot (and, where needed, a few bounded live queries) into **findings**: specific,
evidence-backed, prioritised statements about the instance. The engine is deterministic; the
AI agent interprets and deep-dives the findings, it does not invent them.

## 2. Concepts

| Term | Meaning |
|---|---|
| **Check** | One rule, e.g. "business rule calls `current.update()`". Has id, pack, kind, severity, logic, rationale, fix. |
| **Pack** | A named group of checks (`health`, `security`, `performance`, `code-quality`, `upgrade`, `integration`, `data-quality`). |
| **Kind** | `offline` — runs on the snapshot only. `live` — runs a read-only script on the instance. |
| **Finding** | One occurrence of a check on one object, with evidence. |
| **Run** | One execution of selected packs against one instance; produces `findings.json`. |
| **Baseline** | Previous run's findings, used to mark `new` / `open` / `fixed`. |
| **Suppression** | An owner decision that a finding is accepted (with reason and expiry). |

## 3. Check definition format

Checks are files shipped in the package (`checks/<pack>/<id>.yaml`, plus `.sql` or `.js`
for logic). Users can add their own folder (`--checks-dir`), same format.

```yaml
id: CODE-BR-CURRENT-UPDATE            # unique, UPPER-KEBAB, stable forever
version: 1                            # bump when logic changes (affects baselines)
title: Business rule calls current.update()
pack: code-quality
kind: offline                         # offline | live
severity: high                        # info | low | medium | high | critical
confidence: high                      # high | medium | low (heuristics are medium/low)
applies_to: business_rules            # dataset (offline) or description (live)
requires: [code]                      # snapshot features needed: code, acls, row_counts …
logic:
  type: code-regex                    # sql | code-regex | code-ast | script
  dataset: business_rules
  where: "when IN ('before','after') AND active = 'true'"
  pattern: "current\\.update\\s*\\("
  exclude_pattern: "setWorkflow\\s*\\(\\s*false"   # optional, lowers confidence instead of excluding if set so
evidence: [line, snippet]             # what to attach: line number, ±2 lines snippet
rationale: >
  Calling current.update() in a before/after rule re-triggers rules and causes double
  updates or recursion.
fix: >
  In a before rule just set the field; after rules should not update current.
references:
  - ServiceNow docs: Business rules best practices
tags: [recursion, performance]
```

### 3.1 Logic types

| Type | Input | Engine behaviour |
|---|---|---|
| `sql` | `index.db` | Runs a read-only `SELECT` (validated: single statement, no PRAGMA/ATTACH). Each row → one finding; required columns `object_table`, `object_sys_id`, `object_name`, `scope`, optional `evidence`, `metric`. |
| `code-regex` | `code/` files of a dataset | Regex per file (comments stripped first); `exclude_pattern` handling; returns line numbers. |
| `code-ast` | `code/` files | Parsed with a JS parser (acorn, ES5/ES2021 per scope `js_level`) — for checks regex cannot do reliably: GlideRecord query inside a loop, `next()` loop without `setLimit`, empty catch. Parser is an optional dependency loaded only for these checks. |
| `script` | live instance | A shipped ES5 script with the fixed contract `return { findings: [{ object: {table, sys_id, name, scope}, evidence, metric }], stats: {...} }`; bounded queries only; reviewed like code. |

### 3.2 Severity model

| Severity | Meaning | Example |
|---|---|---|
| critical | Security exposure or data loss risk now | public processor without auth; ACL-less table readable by `public` |
| high | Likely defect / significant risk | `current.update()` in before rule; client-callable SI without ACL |
| medium | Performance or maintainability problem with real impact | GlideRecord in loop; query BR without index |
| low | Best-practice deviation | hard-coded sys_id; `gs.log` usage |
| info | Inventory / context | integration inventory, counts |

Final priority = severity × confidence × reach (reach: object active, on a high-volume table,
in a custom scope). The report sorts by priority, not raw severity.

## 4. Finding format

`findings.json` (JSON Schema shipped in `schemas/findings.v1.json`):

```json
{
  "run": {
    "id": "2026-12-12T10-00-00Z",
    "instance": "example",
    "host": "example.service-now.com",
    "build": "glide-australia-…",
    "snapshot": "2026-12-12T00-45-34Z",
    "packs": ["code-quality", "security"],
    "checks": 41,
    "durationMs": 12345,
    "liveQueries": 9
  },
  "findings": [
    {
      "id": "f-9c1e…",                         // stable: hash(check id + object sys_id + discriminator)
      "check": "CODE-BR-CURRENT-UPDATE",
      "checkVersion": 1,
      "pack": "code-quality",
      "severity": "high",
      "confidence": "high",
      "priority": 87,
      "object": { "table": "sys_script", "sys_id": "…", "name": "Set caller", "scope": "x_nuvo_cs", "onTable": "incident" },
      "evidence": { "line": 14, "snippet": "  current.update();", "link": "https://…/sys_script.do?sys_id=…" },
      "metric": null,
      "status": "new",                         // new | open | fixed | suppressed
      "firstSeen": "2026-12-12T10-00-00Z",
      "recommendation": "In a before rule just set the field; …"
    }
  ],
  "summary": { "bySeverity": {"critical": 0, "high": 3}, "byPack": {}, "new": 3, "fixed": 1, "suppressed": 2 },
  "errors": [ { "check": "PERF-SLOW-TX", "message": "timeout after 60s" } ]
}
```

Finding identity is stable across runs (hash of check id + object sys_id + discriminator such
as line-independent snippet hash), so status tracking survives line shifts.

## 5. Baseline, trends and suppressions

- **Baseline:** the previous run of the same instance and packs (`analysis/<instance>/runs/`).
  New finding id → `new`; present before → `open` (keeps `firstSeen`); missing now → listed
  in `fixed`.
- **Suppressions:** `analysis/<instance>/suppressions.yaml`:
  ```yaml
  - finding: f-9c1e…           # or check: CODE-HARDCODED-SYSID + object: <sys_id>
    reason: Vendor code, fixed upstream in 26.3
    by: ivan
    until: 2027-03-31          # expires → becomes open again
  ```
  Suppressed findings stay in `findings.json` with `status: suppressed`; reports hide them by
  default and count them.
- **Check version bump** → findings of that check are re-evaluated without carrying status
  (marked `recheck`).

## 6. Execution model

```
analyze -i X --packs p1,p2 [--checks id,…] [--scopes glob] [--offline-only]
        [--live-budget 120s] [--allow-protected] [--out <dir>]
```

1. Resolve snapshot (`latest`, or `--snapshot <id>`); if `requires` needs features the
   snapshot lacks (e.g. `code`) → tell the user which `discover` flags to rerun with.
2. Offline checks run in parallel worker threads (CPU-bound), each with a 30 s budget.
3. Live checks run sequentially in **one** session (read-only mode, sandbox if verified),
   each with its own time budget; the total is capped by `--live-budget`. Protected instances:
   live checks need `--allow-protected` and run with pace 1 s between scripts.
4. Merge, compute priority, apply baseline + suppressions, write outputs.

Outputs in `--out` (default `analysis/<instance>/runs/<run-id>/`):
`findings.json`, `findings.md` (doc 04 §5), `findings.csv` (for spreadsheets), `errors.log`.

## 7. Scope filtering

`--scopes` (glob on scope names) limits findings to objects in those scopes, plus objects in
`global` that act on tables of those scopes (e.g. a global BR on `x_nuvo_cs_*`). Default:
all non-ServiceNow-vendor scopes + global customer changes.

## 8. Extensibility and quality

- Every shipped check has: a positive fixture, a negative fixture, and a false-positive note.
- `ai-4-snow checks list|show <id>|test <id>` — inspect and test checks against fixtures.
- Live check scripts follow the ES5 rules, carry `setLimit`/time windows, and are reviewed for
  read-only safety (the read-only guard must pass them without `--write`).
- The AI may propose new checks as YAML files in `--checks-dir`; they run like shipped ones.

## 9. Acceptance criteria

1. Offline packs over the validation instance's snapshot (with code for `x_nuvo_*`) finish < 60 s.
2. Live packs finish < 2 min total, and none of their scripts is refused by the read-only guard.
3. Rerun without changes → zero `new`, same ids, same order.
4. Suppression with expiry in the past → finding reappears as `open`.
5. Each finding links to an existing record on the instance (spot-checked in tests with fixtures).

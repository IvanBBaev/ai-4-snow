# Analysis design 06 — Operations, safety, testing and delivery

Part of [DESIGN-INSTANCE-ANALYSIS.md](../DESIGN-INSTANCE-ANALYSIS.md). Design only.

---

## 1. Load policy on the instance

| Rule | Unprotected instance | Protected instance |
|---|---|---|
| Sessions in parallel | up to 3 | 1 |
| Pace between scripts | 0 | 1 000 ms (configurable, min 250) |
| Page size | 25 000 rows | 10 000 rows |
| Live checks | allowed | opt-in per pack (`--allow-protected --packs …`) |
| Data-quality (sampling) checks | opt-in | not allowed |
| Time window guidance | any | outside business hours (warning if run 08:00–18:00 instance time) |
| Script budget | 120 s per script | 60 s per script |

Query rules for every shipped script: `setLimit` or windowing; GlideAggregate for counts;
log tables only with `sys_created_on` windows (indexed); no `getRowCount()` on large tables;
no dot-walking inside loops over large result sets (use `getValue` + local maps).

## 2. Privacy and data handling

| Data | Stored? | Where | Note |
|---|---|---|---|
| Configuration metadata | yes | snapshot | the purpose |
| Code bodies | opt-in | snapshot `code/` | may contain hard-coded secrets → see secret scan |
| Business records | **no** | — | only counts/aggregates |
| Person data | **no** | — | role holders as counts; no user names |
| Log messages | samples, truncated 200 chars | findings | samples come from `syslog` messages — may contain record data → `--no-samples` option; samples are redacted (emails, phone numbers, sys_ids kept) |
| Secrets | **never** | — | redaction rules (doc 01 §4) |

**Secret scan of code:** after `--with-code`, a local scan (regex set: API keys, `password =`,
basic-auth headers, private keys, connection strings) flags files; matches are reported as
`SEC-SECRET-IN-CODE` (critical) findings **with the value masked**, and the matching lines are
masked in the stored code copy.

Outputs live under the user's config folder (snapshots) and the chosen documentation folder;
both inherit the user's file permissions; on Windows documented, on macOS/Linux 0700/0600.

## 3. Failure modes and recovery

| Failure | Detection | Behaviour |
|---|---|---|
| Login fails (bad password, lockout, SSO, MFA, hibernating PDI) | login classification (DESIGN-REVIEW C3) | stop before any query; precise message; no retries that could lock the account |
| Session expires mid-run | login page returned on a POST | re-login once, retry the page; second failure → stop with checkpoint |
| Page script error (missing field/table on this release) | `failure: script` | optional dataset → warning and continue; required → stop with checkpoint |
| Timeout of one script | per-request timeout | retry once with half page size; then stop with checkpoint |
| Instance overloaded (5xx, very slow pages) | status / latency > 3× median | back off (pace × 2, sessions − 1), continue |
| Disk full / write error | fs error | stop; staging folder kept; snapshot not swapped |
| Process killed | checkpoint present on next start | resume prompt-free (`discover` resumes automatically; `--restart` to discard) |
| Parser mismatch (ServiceNow changed the page) | no completion marker on a 200 page | stop with "unsupported page format" + saved raw response (redacted) for a bug report |

All failures keep the previous `latest` snapshot intact (atomic swap only on success).

## 4. Configuration and storage

```
<config>/ai-4-snow/
  instances/<name>.env
  knowledge/<name>/<snapshot>/…        (doc 01)
  analysis/<name>/runs/<run-id>/…      (doc 02)
  analysis/<name>/suppressions.yaml
  history/<name>.jsonl                 (run history, retention)
```

Settings (env or `config.json`): `AI4SNOW_SNAPSHOTS_KEEP=5`, `AI4SNOW_RUNS_KEEP=20`,
`AI4SNOW_HISTORY_DAYS=30`, `AI4SNOW_PACE_MS`, `AI4SNOW_SESSIONS`, `AI4SNOW_SCOPES` default
filter. `ai-4-snow gc` applies retention.

## 5. Testing strategy

| Level | What | How |
|---|---|---|
| Unit | parsers, redaction, TSV/SQLite store, diff classifier, priority scoring, renderers | node:test with fixtures |
| Script contract | every shipped ES5 script (page script, live checks) | (a) syntax: parsed in ES5 mode; (b) behaviour: run in Node against a **fake Glide runtime** (`FakeGlideRecord` over in-memory tables, `gs` stub, `GlideAggregate` stub) with fixture tables; (c) read-only: passes the read-only guard |
| Golden | `document` output and `diff.md` for a fixture snapshot | byte-compare with checked-in golden files; `--update-golden` to refresh |
| Diagram | Mermaid validity | parse every generated diagram with the Mermaid parser in tests |
| Check fixtures | each check: positive + negative fixture | `ai-4-snow checks test` runs them in CI |
| Recorded live | real (redacted) HTML responses of `login.do`/`sys.scripts.do` | parser regression |
| Live smoke | nightly against a PDI (credentials in GitHub Secrets), read-only: `probe`, small `discover --datasets scopes,tables`, `analyze --packs health` | catches platform changes; never against customer instances |
| Cross-OS | macOS, Windows, Linux × Node 22/24 | CI matrix; Windows path/encoding cases |

Fixture snapshot: a small synthetic instance (~40 tables, 2 custom apps, BRs with known
issues, ACL gaps, state model) checked into `test/fixtures/snapshot-small/` — drives unit,
golden and check tests without any instance.

## 6. Performance budgets (the validation instance's class: 11k tables, 285k fields)

| Operation | Budget |
|---|---|
| `discover` full metadata, 1 session | < 4 min |
| `discover` full metadata, 3 sessions | < 2 min |
| `discover --incremental`, small change | < 20 s |
| `discover --with-code --scopes 'x_acme_*'` | < 6 min |
| `analyze` offline packs | < 60 s |
| `analyze` live packs | < 2 min |
| `document` (generated parts, `x_acme_*`) | < 60 s |
| `kb table` / `kb search` with index.db | < 100 ms / < 300 ms |
| `kb diff` same instance, `x_acme_*` | < 10 s |
| Peak memory any command | < 300 MB |

## 7. Delivery plan (detailed)

Sizes: S ≈ 1 session, M ≈ 2–3 sessions, L ≈ 4–6 sessions of autonomous work; each step ends
with `npm run check` green on the CI matrix and a commit.

| Step | Content | Size | Depends on | Exit criteria |
|---|---|---|---|---|
| A1.1 | Streaming page writer, checkpoint/resume, atomic snapshot folders, `latest`, retention, `kb snapshots` | M | — | doc 01 §10 items 2, 3 |
| A1.2 | Dataset catalogue v2 (doc 01 §3) + redaction rules + property allow-list | L | A1.1 | redaction tests; a full run on the validation instance < 4 min |
| A1.3 | `index.db` (node:sqlite) + FTS + views; `kb` on SQLite with TSV fallback | M | A1.2 | `kb table` < 100 ms |
| A1.4 | `--with-code`, code export, on-instance hashes, secret scan | M | A1.2 | code tree for `x_acme_*`; masked secrets |
| A1.5 | Incremental refresh | M | A1.3 | doc 01 §10 item 4 |
| A1.6 | Parallel sessions, pace, back-off | S | A1.1 | 3-session run < 2 min |
| A2.1 | Check engine: YAML loader, sql/code-regex logic, findings schema, baseline, suppressions, priority | L | A1.3 | doc 02 §9 items 1, 3, 4 |
| A2.2 | Offline checks without code (doc 03 §9 step 1) + fixture snapshot | M | A2.1 | positive/negative fixtures pass |
| A2.3 | Offline checks with code (step 2) | M | A1.4, A2.1 | idem |
| A2.4 | AST checks (optional parser) (step 3) | M | A2.3 | idem |
| A3.1 | Live check runner + fake Glide runtime for script tests | M | A2.1, read-only mode | live scripts pass the guard |
| A3.2 | Live packs health, performance, security-live (step 4) | M | A3.1 | < 2 min on the validation instance |
| A3.3 | Data-quality sampling (opt-in) | S | A3.1 | — |
| A4 | `findings.md`/`.csv` report, trends | S | A2.1 | — |
| D1 | `document` generated pages: README, applications, tables, integrations, security, glossary, code inventory; markers; human text preserved | L | A1.3 | doc 04 §10 items 1–3 |
| D2 | ERD + state-diagram generation | M | D1 | Mermaid parses |
| D3 | AI slots: packets, `todo`/`done`/`check`, cache, budget, validation | M | D1 | doc 04 §10 items 4, 5 |
| D4 | Skill workflows Analyze + Document in `agent/SKILL.md` | S | A4, D3 | end-to-end run with Copilot and Claude Code |
| X1 | `kb diff` (snapshot↔snapshot, instance↔instance), `changes.md` | M | A1.3 | doc 05 §7 |

Suggested order: A1.1 → A1.2 → A1.3 → D1 (early visible value) → A2.1 → A2.2 → A4 → A1.4 →
A2.3 → D2 → D3 → D4 → X1 → A3.* → A1.5 → A1.6 → A2.4.

## 8. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Field/table names differ between families (several marked *verify*) | datasets missing | optional datasets, `fieldsExist` probe, verification task per dataset on the validation instance before coding |
| Snapshot size with code on huge instances | disk/time | scope filter default, streaming, retention |
| AI cost of documentation | money/time | budget flag, priority order, hash cache |
| False positives erode trust | users ignore findings | confidence levels, fixtures, suppressions, priority scoring |
| Live checks on production | load, policy | protected rules (§1), opt-in, owner approval |
| Code copies contain secrets | leakage | secret scan + masking, local-only storage |

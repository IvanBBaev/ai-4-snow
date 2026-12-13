# ai-4-snow — design review (v0.1.0, 85f0e6f)

> **Superseded in part** by the [senior review](reviews/00-SUMMARY.md): C1 → R-03, C4 → R-13, P1 and S4 → R-06 (no session reuse in 1.0), P7 → R-11, S1 → R-04/OD-07, S3 → R-12.\
> **Read with** [DECISIONS.md](DECISIONS.md) (binding decisions) and [BACKLOG.md](BACKLOG.md) (the items that now carry every finding).

Date: 2026-12-12 · Scope: the code on `main` plus what the live runs on the validation instance showed.
Each finding: **what**, **why it matters**, **proposal**, **priority** (P1 = before any
publish, P2 = before 1.0, P3 = later). Items marked *unverified* need a live check first.
Accepted items are folded into [ROADMAP.md](ROADMAP.md) (section "Design review items").

---

## 1. Architecture as built

```
cli.ts ──► config.ts (profiles)          knowledge/
   │                                      ├─ extract.ts  (12 datasets, ES5 window script)
   ├─► runner.ts ── withExecutor ─────────┤─ store.ts    (TSV + meta.json + INDEX.md)
   │      │  (one UI session, N scripts)  ├─ view.ts     (kb table / kb search)
   │      ├─ session.ts (cookie jar)      └─ discover.ts
   │      ├─ page.ts    (HTML parsing)
   │      └─ protocol.ts (wrapper + markers)
   └─► history.ts (local JSONL)
```

What is right and should stay:
- **Thin transport, smart script.** All instance logic lives in scripts; the CLI only
  moves bytes. New capabilities need no new CLI code.
- **Pure parsers separated from I/O** (`page.ts`, `protocol.ts`) — easy to test, easy to
  re-target if ServiceNow changes the page.
- **One session, many scripts** (`withExecutor`) — the right primitive; discovery uses it.
- **Explicit instance selection, protected flag, local history, exit-code contract.**
- **Knowledge as plain files** — any agent can read or grep it without our CLI.

---

## 2. Correctness findings

| # | Finding | Why | Proposal | Pri |
|---|---|---|---|---|
| C1 | Wrapper uses `gs.print`, which scoped applications do not offer (**confirmed live 2026-12-12**: "Function print is not allowed in scope"). | `--scope <app>` runs would fail before the user's code runs. | Wrapper uses `gs.info` when `--scope` is a scoped app and `gs.print` in global (a runtime `typeof` probe is not safe: the scoped access throws a Java exception that escapes `try/catch`); parser accepts both prefixes (`*** Script:` and `<scope>: `). | P1 |
| C2 | `JSON.stringify` of Java/Glide objects returns `{}` or throws. | Most common agent mistake (`gr.sys_id` without `String()`) costs a retry. | Wrapper passes a replacer that turns any Java object (has `getClass`) or GlideElement into `String(x)`. | P1 |
| C3 | Login failure is only detected indirectly (form missing). | Wrong password, locked account, MFA, SSO redirect and hibernating PDI all look the same: "auth". | Classify the login answer: login page again → bad credentials; redirect to SSO/IdP → SSO enforced; MFA page → MFA; developer-portal "hibernating" page → instance asleep; 5xx/maintenance → unavailable. | P2 |
| C4 | One overall timeout per session; no per-request timeout. | A hung page stalls `discover` for up to 30 min. | Per-request timeout (default 5 min for `run`, 2 min per discovery page) + overall session deadline. | P2 |
| C5 | Cookie jar ignores deletion (`Max-Age=0`/past `Expires`) and attributes. | Harmless today (one host), wrong if a cookie is cleared mid-session. | Honour deletion; keep host-only jar. | P3 |
| C6 | Knowledge ignores **dictionary overrides** (`sys_dictionary_override`). | Inherited fields can be mandatory/read-only/defaulted differently on a child; `kb table` then lies. | Add dataset; apply overrides in `kb table`. | P2 |
| C7 | Knowledge has no **reference qualifiers**, `document_id`/`table_name` dynamic links or m2m detection. | ERDs and "referenced by" miss real relations. | Extract `use_reference_qualifier`/`reference_qual`, dependent fields; flag m2m tables (two references + `m2m` naming/`sys_m2m`). | P2 |
| C8 | `protected` is a flag in a file the agent can edit. | An agent (or injection) can flip it. | Document as a guard, not a boundary; optional: protected list also in the OS keychain entry. | P3 |

## 3. Performance & token optimizations

| # | Finding | Measured | Proposal | Gain | Pri |
|---|---|---|---|---|---|
| P1 | Every `run` = login + form GET + POST + logout. | ~0.8–1.0 s of a 1.3–2 s run is session overhead; every run is a login event in the instance. | **Session reuse**: keep the session cookie + CSRF token in the OS keychain with a short idle TTL (e.g. 15 min); re-login transparently on expiry; `ai-4-snow logout -i X`. | ~50 % per run; far fewer login events / lockout risk | P2 |
| P2 | `discover` runs 25+ pages sequentially in one session. | 71–103 s on the validation instance. | ServiceNow serialises requests per session, so parallelism needs **N sessions** (2–3; 1 on protected instances). | ~2.5× faster | P3 |
| P3 | `kb` loads the 29 MB `fields.tsv` on every call. | 0.7 s for `kb table incident`; grows with instance size. | Build a local **SQLite index** (`node:sqlite`, built into Node 22.13+, no dependency) next to the TSVs; TSVs stay for grep. Enables FTS for `kb search`. | 10–50× faster lookups | P3 |
| P4 | Output JSON is pretty-printed and carries `host`, `historyFile`, `durationMs` every time. | ~15 % of a typical answer. | Compact by default, `--pretty` for humans; `--fields` to trim. | Tokens | P1 |
| P5 | Compile errors echo the whole script back. | Seen live: full source in `logs`. | Return the error line ± 2 source lines only. | Tokens | P1 |
| P6 | Large results go to stdout. | 2.2 MB fits, but floods an agent's context. | `--out <file>` + summary on stdout (row counts, keys). | Tokens | P1 |
| P7 | Knowledge staleness is invisible. | — | Wrapper prints the build tag + `sys_dictionary` max `sys_updated_on` in a marker line (zero extra round trip) → `knowledge.stale: true` when they moved. | Correctness | P2 |
| P8 | `discover` always re-pulls everything. | 37 MB each time. | **Incremental refresh**: datasets with `sys_updated_on > lastBuild` + deletions via `sys_update_xml`/`sys_metadata_delete`; full rebuild on build-tag change. | Minutes → seconds | P3 |

## 4. Security & safety findings

| # | Finding | Proposal | Pri |
|---|---|---|---|
| S1 | No read-only mode; every run can write. | Static write guard + `--write`; `sandbox` if it blocks DB writes (verify). Already in ROADMAP Phase 2. | P1 |
| S2 | Password in a plain file. | OS keychain (ROADMAP 1.3). | P1 |
| S3 | History stores full results, unbounded. | Retention + no results for protected instances (ROADMAP 2.4). | P1 |
| S4 | Session reuse (P1) would put a bearer credential on disk. | Keychain only, idle TTL, never in files; `logout` command; off for protected instances. | P2 |
| S5 | Instance data flows into the agent's context (prompt injection, data leaving to the model provider). | Guide rule: return aggregates and sys_ids, not record text, unless asked; `--redact` option masking emails/phones in results; SECURITY.md. | P2 |
| S6 | Knowledge folder includes choice labels and property names only — no record data. Keep it that way. | Lint rule in `extract.ts` review checklist: datasets must be metadata tables. | P2 |

## 5. Developer-experience & product findings

| # | Finding | Proposal | Pri |
|---|---|---|---|
| X1 | Agents re-derive common lookups (current user, scope sys_id by name, update set by name). | Built-in script helpers injected by the wrapper (`A4S.scopeId('x_acme_cs')`, `A4S.rows(gr, fields)`, `A4S.count(table, query)`), documented in the guide. Fewer tokens, fewer mistakes. | P2 |
| X2 | Scope must be given as sys_id. | Accept `--scope x_acme_cs` (resolved from knowledge). | P2 |
| X3 | No `--version`, no per-command help, no `doctor`. | ROADMAP 4.5/4.6. | P2 |
| X4 | No live integration test. | Optional nightly CI job against a PDI with credentials in GitHub Secrets (read-only scripts). | P3 |
| X5 | Comparing instances (dev vs test vs prod) is a frequent need. | `kb diff <a> <b>` — see [DESIGN-INSTANCE-ANALYSIS.md](DESIGN-INSTANCE-ANALYSIS.md) §7. | P2 |
| X6 | Build ships source maps and `.d.ts` that a CLI does not need. | Drop from `files` (smaller install). | P3 |

## 6. Risks to the design itself

- **Platform dependency on a UI page.** `sys.scripts.do` is not an API. Australia already
  ships `sys.scripts.modern`. Mitigation: page logic isolated in `page.ts` + `runner.ts`;
  recorded real responses as fixtures; a smoke test on every new family release; design
  the transport behind an interface so a second implementation (modern page) can be added.
- **Admin-only channel.** No way to run as a less-privileged user with ACLs enforced.
  Accept and document; do not pretend otherwise.
- **Agent quality.** The approach depends on the agent writing correct Glide code; the
  guide, the knowledge base and the helpers (X1) are what keep that reliable.

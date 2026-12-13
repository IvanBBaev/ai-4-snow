# ai-4-snow — design: core improvements

> **Superseded in part** by the [senior review](reviews/00-SUMMARY.md): §1 scoped printer → R-03, §1 meta marker → R-11, §2 exit 64 → R-01 (exit 3), §2 regex guard → R-10, §2 sandbox test plan → R-04, §3 TTY rule → R-02, §3 keyring → OD-12, §4 session reuse → R-06, §5 v2 → R-15 (`"v": 1`), §6 `--update-set` → R-14, §7 300 s → R-13, §8 `%APPDATA%` → R-07.\
> **Read with** [DECISIONS.md](DECISIONS.md) (binding decisions) and [BACKLOG.md](BACKLOG.md) (the items that implement the rest).

Date: 2026-12-12 · Design only. Detailed designs for the accepted items of
[DESIGN-REVIEW.md](DESIGN-REVIEW.md) and phases 1–4 of [ROADMAP.md](ROADMAP.md).
Each section: problem → design → interfaces → edge cases → tests.

---

## 1. Script wrapper v2

**Problem.** v1 wrapper: `gs.print` only (scoped apps lack it — C1), `JSON.stringify` breaks on
Java/Glide objects (C2), no context for staleness (P7), no helpers (X1).

**Design.** The wrapper becomes a small ES5 prelude + the user script + an epilogue, still
keeping the user's first line on line 1 (prelude is a single line):

```js
var A4S = (function(){ /* helpers, printer, replacer — one line */ })(); (function () { try { var __r = (function () {<USER SCRIPT>
})(); A4S.emit('R', __r); } catch (e) { A4S.emit('E', A4S.err(e)); } A4S.emit('M', A4S.meta()); })();
```

- **Printer:** chosen by scope, **not** by `typeof gs.print` — verified live: in a scoped run the
  access to `gs.print` raises a Java `MethodNotAllowedException` that a JS `try/catch` does not
  contain (the whole script fails). Rule: the CLI knows the target scope (`--scope`), so the
  prelude is generated with `gs.info` for scoped runs and `gs.print` for global ones. Markers: `@@A4S:R@@` (result), `@@A4S:E@@` (error), `@@A4S:M@@` (meta).
  Parser accepts the line prefixes `*** Script: ` (global) and `<scope>: ` / `*** Script: <scope>: `
  (scoped; verified live: `gs.info` lines appear as `<scope>: <text>`).
- **Replacer:** `JSON.stringify(v, function (k, x) { if (x && typeof x === 'object' && typeof x.getClass === 'function') return String(x); return x; })`
  — GlideElements and Java strings become strings; cycles caught → error with message
  "result not serialisable".
- **Chunking:** results > 512 KB are emitted as several `@@A4S:R#n/m@@` lines and re-joined
  (avoids any per-line limit in the page).
- **Meta marker:** `{ build: gs.getProperty('glide.buildtag'), dictUpdated: <max sys_updated_on of sys_dictionary, via GlideAggregate MAX>, scope: gs.getCurrentScopeName() }`
  — one cheap aggregate; the CLI compares with the knowledge `meta.json` → `knowledge.stale`.
  Opt-out `--no-meta`.
- **Helpers** (documented in the guide; all ES5, read-only unless stated):

  | Helper | Returns |
  |---|---|
  | `A4S.rows(gr, ['f1','f2'], limit)` | array of plain objects (`getValue` per field) |
  | `A4S.count(table, encodedQuery)` | number (GlideAggregate) |
  | `A4S.groupCount(table, field, encodedQuery, limit)` | `[{value, count}]` |
  | `A4S.scopeId(scopeName)` | sys_id or null |
  | `A4S.display(gr, field)` | display value string |
  | `A4S.link(table, sysId)` | instance URL |
  | `A4S.files.NAME` | contents of `--file NAME=path` (§6) |

**Edge cases.** User script defines `A4S` → reserved name, documented; prelude defined with
`var` inside the outer IIFE so it never leaks into global scope.
**Tests.** Evaluate wrapper in Node with fake `gs` (global and scoped variants), Java-like
objects (`{getClass(){}}`), chunked results, line numbers preserved.

## 2. Read-only mode and `--write`

**Problem.** Every run can write (S1).

**Design.** Two layers:

1. **Static guard (accident prevention).** Before posting, the CLI tokenizes the script
   (strings and comments stripped) and refuses with exit 64 if it finds, without `--write`:
   `.insert(`, `.update(`, `.updateMultiple(`, `.deleteRecord(`, `.deleteMultiple(`,
   `.setWorkflow(`, `.applyTemplate(`, `.savePreference(`, `GlideUpdateSet`, `.setValue(` on
   `gs.getUser()`, `RESTMessageV2`, `SOAPMessageV2`, `GlideHTTPRequest`, `GlideEncrypter`,
   `GlideSysAttachment` writes (`write(`, `deleteAttachment(`), `eval(`, `Packages.`,
   `gs.eventQueue(`, `new GlideRecord(...)` followed by `initialize()`.
   Message lists the matched tokens and says "rerun with --write if intended".
   **Not a security boundary** (obfuscation bypasses it) — documented as such.
2. **Platform sandbox (boundary, if verified).** Test plan on a dev instance: run with the form
   field `sandbox=on`: (a) read query → expect success; (b) `insert` on `sys_user_preference`
   for the own user with name `ai4snow.sandbox_test` → expect refusal; (c) `RESTMessageV2`
   → expect refusal; cleanup if (b) succeeded. If (b) and (c) are refused, read-only runs use
   `sandbox=on` by default and `--write` turns it off. If not, the guard stays the only layer.

**Interfaces.** `--write` (required for writes), `--allow-protected` (still required on protected
instances, in addition). Output gains `mode: "read-only" | "write"` and `sandbox: true|false`.
**Tests.** Guard token table (positive/negative), strings/comments not matched, `--write` bypass.

## 3. Credentials in the OS store

**Design.** Optional dependency `@napi-rs/keyring`; service `ai-4-snow`, account `<instance-name>`.
Resolution order for the password: `AI4SNOW_PASSWORD_<NAME>` env (CI) → keyring → `.env`
`SN_PASSWORD` (warning on Windows and when file mode is not 0600).

- `ai-4-snow login -i X` — hidden TTY prompt (refuses when stdin is not a TTY, so agents
  cannot script it), verifies by `probe`, stores in keyring, removes `SN_PASSWORD` from the
  file if present (asks first).
- `ai-4-snow logout -i X` — deletes the reused session (§4); `--forget-password` also removes
  the keyring entry.
- `instances` shows `passwordSource: env|keyring|file|missing`.

**Edge cases.** Keyring unavailable (headless Linux without secret service) → falls back with a
one-line notice. **Tests.** Resolution order with a fake keyring module.

## 4. Session reuse

**Problem.** Login + form + logout per run (~50 % of run time; many login events) (P1).

**Design.** After a successful run the CLI does **not** log out; it stores
`{cookies, csrfToken, createdAt, lastUsedAt, user, host}` in the keyring
(`ai-4-snow-session` / `<instance>`). Next run: if `lastUsedAt` < idle TTL (default 15 min,
`AI4SNOW_SESSION_TTL`), reuse; if the POST returns the login page or "not authorized" →
discard, full login, retry once. Concurrency: a lock file per instance
(`<config>/locks/<instance>.lock`) so parallel CLI calls do not race the same session (each
waits ≤ 5 s, else opens its own session).

**Security.** Never in files; disabled for protected instances; `logout` command; TTL;
documented in SECURITY.md (a stolen session = admin access until expiry).
**Tests.** Expired-session path with fake fetch; lock contention.

## 5. Output contract v2

- Compact JSON by default; `--pretty` for humans.
- Fields: `ok, instance, failure?, message?, mode, result?, error?, logs, knowledge?, durationMs`;
  `host`, `historyFile`, `historyId`, `scope` only with `--verbose`.
- **Compile errors:** `error: { kind: "compile", message, line, source: [line-2..line+2] }`;
  the platform echo removed from `logs`.
- **`--out <file>`:** writes the full JSON to the file; stdout gets
  `{ ok, out, bytes, resultShape }` where `resultShape` is a short type summary
  (e.g. `{rows: "array(1250) of {number,state}"}`) so the agent knows what to read.
- **`--fields a,b`**: project result arrays of objects to these keys (token saver).
- JSON Schemas in `schemas/` (`run.v2.json`, `probe.v1.json`, `discover.v1.json`); the guide
  links them.

## 6. `--file NAME=path` and `--update-set`

- `--file SRC=./MyUtils.js` (repeatable): file contents (UTF-8, CRLF normalized) injected as
  `A4S.files.SRC` (string) via a JSON literal in the prelude — no escaping by the agent.
  Size cap 1 MB per file.
- `--update-set <sys_id|name>` (requires `--write`): the prelude resolves the set
  (`sys_update_set` by sys_id or exact name, state `in progress`), remembers the user's current
  application and update set preferences, switches to the set, runs the script, then restores
  the previous application (lesson from the validation instance: `GlideUpdateSet.set` changes the current
  application). Output `updateSet: {sys_id, name, application}`. Missing/complete set → error
  before the user script runs.

## 7. Login classification and timeouts

**Login answer → failure kind** (all before any script runs):

| Observation | `failure` | Message hint |
|---|---|---|
| login page again with error text | `auth.credentials` | wrong user/password (no retry → no lockout) |
| redirect to an external IdP host | `auth.sso` | SSO enforced; local login disabled |
| MFA challenge page (`validate_multifactor_auth_code` (verify)) | `auth.mfa` | MFA required for this user |
| developer portal / hibernation page | `instance.hibernating` | wake the PDI |
| 5xx / maintenance page | `instance.unavailable` | retry later |
| form renders but no CSRF token | `auth.role` | user lacks admin |

**Timeouts.** Per request: login 30 s, form 30 s, script POST = `--timeout` (default 300 s);
session deadline for multi-script commands (`discover` 30 min). Timeout of a POST →
`failure: timeout` with the note "may still be running on the instance".

## 8. Config location per OS

| OS | Default | Override |
|---|---|---|
| Windows | `%APPDATA%\ai-4-snow` | `AI4SNOW_HOME` |
| macOS | `~/.config/ai-4-snow` (current; kept for continuity) | `AI4SNOW_HOME`, `XDG_CONFIG_HOME` |
| Linux | `$XDG_CONFIG_HOME/ai-4-snow` or `~/.config/ai-4-snow` | `AI4SNOW_HOME` |

`ai-4-snow doctor` prints the resolved paths.

## 9. `agent install`

```
ai-4-snow agent list
ai-4-snow agent install <copilot|claude|codex|cursor|windsurf|gemini|cline|continue|amazonq|junie|agents-md|skills-shared|all>
                        [--project <dir> | --user] [--dry-run]
ai-4-snow agent uninstall <target> …
```

- Files written: full `SKILL.md` copy for skill-based targets (front-matter `name`,
  `description`, plus `version: <cli version>`); for rule/instruction-file targets a
  **marker block** `<!-- ai-4-snow:begin v1.2.0 -->…<!-- ai-4-snow:end -->` with a condensed
  guide (≤ 60 lines) ending with "for details run `ai-4-snow guide`".
- Idempotent: rerun replaces the block/file; other content untouched; `--dry-run` shows the diff.
- `agent list` detects installed targets and flags outdated versions (`doctor` too).
- Never edits editor/agent **settings** (auto-approve etc.); prints the recipe instead.
- Target table and paths per ROADMAP Phase 3; each path verified against vendor docs per release.

## 10. `doctor`

Checks and prints (JSON, `--pretty` table): Node version (≥ 22.12), CLI version, resolved
config paths, PATH resolution of `ai-4-snow` (and `.ps1` shim + execution policy on Windows),
proxy env + `NODE_USE_ENV_PROXY`, CA settings, per instance: password source, `probe` result
(skippable `--offline`), knowledge snapshot age/build/staleness, installed agent integrations
and versions. Exit 0 when all green, 1 when warnings, 2 when errors.

## 11. Windows specifics (summary)

stdin via async stream; PowerShell-safe guide; `.cmd` shim fallback; UTF-8 console test →
ASCII-escaped JSON if needed; CRLF scripts; `latest.txt` pointer instead of symlink; path
length (snapshot paths kept short: `code/<scope>/<type>/<sys_id>.js` with the name in the
header, not in the file name, when the full path would exceed 200 chars).

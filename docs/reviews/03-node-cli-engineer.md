# Review 03 — Node.js / TypeScript CLI engineering

Reviewer lens: a senior Node/TS engineer who ships cross-platform npm CLIs. Scope: `package.json`,
`tsconfig.json`, `src/**`, `test/**`, `README.md`, `agent/SKILL.md`, `docs/ROADMAP.md`,
`docs/DESIGN-REVIEW.md`, `docs/DESIGN-CORE-IMPROVEMENTS.md` (plus `docs/analysis/01-snapshot.md`
where the roadmap points to it). Baseline: v0.1.0, commit ff65d8b. Date 2026-12-12.
Nothing was run against a ServiceNow instance. Offline CLI behaviour was checked with a temporary
`AI4SNOW_HOME`. Those checks are marked *verified*.

---

## 1. Verdict

**`npm run check` passes on macOS (Node 22.23.2, npm 10.9.8):** typecheck OK, build OK, `node --test`
**36/36 pass**, 0 fail, 0 skipped, about 0.4 s.

The core is well built. The parsers are pure, fetch is injected, the session primitive is
correct, and the code has no dependencies. As a library it is in good shape. **As a CLI that AI
agents consume, it is not ready for Windows or npm yet.** The problems are in the edges, not the
core:

1. **The exit-code and output contract is broken in ways that mislead an agent.** These are the
   most serious problems because agents act on this contract.
   - Local errors are reported as "the script did not run" (ENG-01).
   - A successful run's result can be lost when the history write fails (ENG-02).
   - A connection drop *after* the script was posted is reported as "did not run" (ENG-03).
   - The bundled undici puts a hidden 300 s cap on any `--timeout` and reports it as a transport
     failure (ENG-04).
   - In each case the agent is told to treat a write that may have run as one that did not.
2. **Corporate and Windows networking is not usable.**
   - Proxy settings are ignored (ENG-06).
   - TLS and DNS causes are swallowed into `"fetch failed"` (ENG-05).
3. **Script decoding and stdin are Windows hazards.** UTF-16 and BOM files and ANSI code pages are
   not detected (ENG-07). Reading stdin can block on a TTY (ENG-08).
4. **Auto-discovery inside `run` is fragile.** It is a 70–120 s crawl inside an agent's command
   timeout, followed by a non-atomic `rm`+`rename` swap that Windows antivirus breaks (ENG-09,
   ENG-10).
5. **The CLI layer, where the contract lives, has zero tests** (ENG-12). Output is unversioned
   (ENG-11).

All of these are S/M fixes with no new runtime dependencies. I recommend doing them **before**
keyring, session reuse and `agent install` (ENG-28).

## 2. What is right

- **Pure parsing is separated from I/O.** `page.ts:1-4` and `protocol.ts:1-5` contain no I/O, and
  their tests are trivial (`test/page.test.js`, `test/protocol.test.js`). Re-targeting to
  `sys.scripts.modern` stays local.
- **The fetch injection seam is in the right place.**
  - The seam: `FetchLike` (`session.ts:12,20`), threaded through `SessionOptions.fetchImpl`
    (`runner.ts:23-26,143`) and `discover()` (`discover.ts:18,21`).
  - `fakeInstance()` (`test/runner.test.js:10-20`) exercises the whole login → form → post →
    logout flow without a network.
- **`withExecutor` is the correct primitive.** It opens one session and runs N scripts, and its
  result is a discriminated union (`runner.ts:63-65,135-164`). `FailureKind` is a closed union
  (`runner.ts:12`).
- **Timeouts use an AbortController.** The timeout message is honest: "may still be running on
  the instance" (`runner.ts:153-158`). The session is not logged out after an abort, which is
  correct (`runner.ts:162`).
- **`redirect: "manual"` (`session.ts:31`)** surfaces login and SSO redirects instead of chasing
  them. `getSetCookie()` (`session.ts:37`) handles multiple `Set-Cookie` headers correctly.
- **The CLI sets `process.exitCode` instead of calling `process.exit()` (`cli.ts:247`),** so
  large JSON on a pipe is flushed before exit. Many CLIs get this wrong.
- **The safety defaults are good.**
  - HTTPS only (`config.ts:56`).
  - Instance names are validated before any path join in `loadInstance` (`config.ts:24,106`).
  - The CLI never guesses an instance (`config.ts:94-103`).
  - Protected instances need a flag (`cli.ts:215-217`).
- **The wrapper keeps the user's line 1 on line 1** (`protocol.ts:25-41`), and a test locks this
  in (`test/protocol.test.js:28-30`).
- **Strict TypeScript** with `noUncheckedIndexedAccess` (`tsconfig.json:9-10`). There are zero
  runtime dependencies, and the tarball is 34 kB.
- **The guide already says to pass a script file** (`agent/SKILL.md:25-26`). That is the only
  quoting-proof path on PowerShell and cmd.
- **`parseEnvFile` accepts CRLF** (`config.ts:36`). Tests isolate state through a temporary
  `AI4SNOW_HOME` (`test/config.test.js:17-20`).

## 3. Findings

| ID | Sev | Title | Evidence | Impact | Recommendation | Effort |
|---|---|---|---|---|---|---|
| ENG-01 | high | Exit codes misclassify local failures | `cli.ts:249-252` maps every non-`ConfigError` to `EXIT.channel` (2). *Verified:* `run nope.js` gives ENOENT and exit 2; `run build` gives EISDIR and exit 2. A Node crash (uncaught error, EPIPE) exits 1. | The agent reads exit 2 as "did not run, report" and exit 1 as "script failed, fix and retry" (`SKILL.md:118-123`). A missing file or a CLI bug gets the wrong reaction. | Typed error classes map to codes. Input errors exit 64; unexpected errors exit 70 (`EX_SOFTWARE`), with `uncaughtException`/`unhandledRejection` hooks. Document 70. | S |
| ENG-02 | high | Run result lost when the history write fails | `cli.ts:234` (`recordRun`) runs before `print` at `cli.ts:235`. `history.ts:11-14` has no try/catch. | If appending to history fails (EPERM/EBUSY from AV on Windows, ENOSPC, read-only home), the script already ran, possibly a write. Its JSON is never printed and the exit is 2 "did not run". | Print first, or make history best-effort: `historyError` field plus a stderr warning, and the exit code follows the script result. | S |
| ENG-03 | high | A transport failure after the POST is reported as "did not run" | `runner.ts:152-159` classifies any throw as `transport`. `SKILL.md:122` and `README.md:93-94` say exit 2 means "the script did not run". | ECONNRESET, a proxy idle cut or a TLS reset after the POST body was sent means the script **may have run**. The guide tells the agent otherwise, so writes can be duplicated. | Track the request phase (`login`/`form`/`post`/`logout`). On a POST-phase failure, return `failure: "transport"` with `phase: "post"` and `mayHaveRun: true`. Add a guide rule that matches the timeout rule. | S |
| ENG-04 | high | undici's 300 s headers/body timeout silently caps `--timeout` | *Verified* in the bundled undici of Node 22.23.2: `kHeadersTimeout … : 3e5`, `kBodyTimeout … : 3e5`. `session.ts:36` uses the global `fetch`. `cli.ts:221` accepts any `--timeout`. | `--timeout 900` on a long script fails at about 300 s with `"fetch failed"` (cause `UND_ERR_HEADERS_TIMEOUT`). It is classified `transport`, not `timeout`, so the agent hears "did not run" while the script is still running. | Short term: map `UND_ERR_HEADERS_TIMEOUT`/`UND_ERR_BODY_TIMEOUT` to `timeout`, and reject `--timeout` > 290 with exit 64. Proper fix: own the transport on `node:https` (no 300 s cap, explicit `ca`, CONNECT proxy, streamed body). Keep `FetchLike`-shaped injection for tests. | M |
| ENG-05 | high | Network causes are swallowed into `"fetch failed"` | `runner.ts:159` uses only `error.message`. Node's fetch throws `TypeError("fetch failed", { cause })`. The test at `test/runner.test.js:77-81` uses a plain `Error`, so this case is never exercised. | Corporate TLS inspection (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`, `SELF_SIGNED_CERT_IN_CHAIN`), `ENOTFOUND`, `ECONNREFUSED` and `ETIMEDOUT` all look the same. Neither the owner nor the agent can diagnose them. | Unwrap the `cause` chain and add `code`, plus a hint table (TLS: `NODE_EXTRA_CA_CERTS` / `--use-system-ca`; DNS/refused: proxy, see ENG-06). Add `failure` sub-kinds or a `cause` field. Test with a real `TypeError` that has a cause. | S |
| ENG-06 | high | No proxy support | `session.ts:36` uses the global fetch, which ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY=1` or `--use-env-proxy` is set. *Verified* that the flag exists in Node 22.23.2, but `engines` is `>=22.12` (`package.json:15-17`). The roadmap only documents this (`ROADMAP.md:56-57`). | On a proxy-only corporate network every command fails with "fetch failed". The documented fix needs an env var that agents' shells will not have and a Node version newer than the declared floor. | **(a)** In `bin`: when `HTTPS_PROXY`/`https_proxy` is set and env-proxy is not, re-spawn `process.execPath` with `--use-env-proxy` (stdio inherited, exit code propagated). Raise `engines` to the first 22.x that has it (verify against the Node changelog; 22.21 line). **(b)** Or do CONNECT tunnelling in the `node:https` transport (ENG-04), about 80 lines plus `NO_PROXY` matching. In both cases, document that NTLM/Kerberos proxies need a local relay (px, cntlm). | M |
| ENG-07 | high | Script files are decoded blindly as UTF-8 | `cli.ts:74-75` calls `readFileSync(…, "utf8")`. | Windows PowerShell 5.1 writes UTF-16LE with `>` and `Out-File`, ANSI (cp1251/1252) with `Set-Content`, and UTF-8 *with BOM* with `-Encoding UTF8`. The results are a cryptic compile error, or **Cyrillic silently converted to mojibake and written into instance records**. Piping into stdin from PS 5.1 replaces non-ASCII with `?` (`$OutputEncoding` is ASCII). | Sniff for a BOM (strip UTF-8; decode UTF-16LE/BE with `TextDecoder`). Validate the rest with `new TextDecoder("utf-8", { fatal: true })`. Reject invalid input with exit 64: "script is not UTF-8 (saved as ANSI/UTF-16?)". Normalise CRLF. Guide: on Windows, never pipe the script; write the file with the agent's file tool. | S |
| ENG-08 | high | stdin read blocks or misbehaves | `cli.ts:74` uses `readFileSync(0)` when the file is omitted or is `-`. | With a TTY stdin and no file, the CLI **waits for interactive input**, which breaks the no-prompt rule; the agent hangs until its tool timeout. Reads fail with EAGAIN on non-blocking stdin and have EOF quirks on Windows pipes (`ROADMAP.md:43-44`). | If there is no file and `process.stdin.isTTY`, exit 64 with "pass a script file or pipe one". Otherwise read stdin asynchronously (`for await` over `process.stdin`) with a size cap, for example 5 MB. | S |
| ENG-09 | high | Auto-discovery inside `run` and `probe` | `cli.ts:113-119,176,231`. Measured 71–103 s (`DESIGN-REVIEW.md:52`). `writeKnowledge` sits outside any try (`discover.ts:32`). | The first `run` turns into a 1.5–2 min crawl, beyond common agent command caps (e.g. a 120 s default bash tool timeout). A killed crawl saves nothing, so every following `run` crawls again (livelock). A thrown fs error aborts the user's run with exit 2. Two parallel first runs crawl twice and race on the swap (ENG-10). Each run also adds a second login session. | `run` never builds knowledge; it reports `knowledge: { status: "missing", hint }`. Build knowledge only from `discover`, and optionally from `probe`, which is a human setup step. If auto-build stays, it must run in a detached child under a per-instance lock, with the run itself never blocked. | M |
| ENG-10 | high | The knowledge swap is neither atomic nor Windows-safe | `store.ts:172-179`: `rmSync(staging)`, write, `rmSync(dir)`, `renameSync(staging, dir)`. There are no retries (Node's `rmSync` `maxRetries` defaults to 0) and no lock. | Between the rm and the rename there is no knowledge, so concurrent readers trigger a new discover. On Windows, Defender, the indexer, or an agent's open `grep` handle on a 29 MB TSV causes EPERM/EBUSY on the rm or the rename. A 2-minute crawl is then lost and the exception escapes. Orphaned `knowledge/<name>.staging-<pid>` folders are never collected. | Use generation folders with a pointer file, as already designed in `analysis/01-snapshot.md:27-37` and pulled forward. Add a `retryFs()` wrapper for EPERM/EBUSY/EACCES/ENOTEMPTY (exponential backoff, ≤ 10 s, as graceful-fs does on win32), a per-instance lock (`openSync(lock, "wx")` + pid + stale age), and best-effort garbage collection of old generations and staging folders. | M |
| ENG-11 | high | The JSON output contract is unversioned, untyped and incomplete | Ad-hoc spreads at `cli.ts:106,177,187,196,233`. `buildKnowledge` returns `Record<string, unknown>` (`cli.ts:101`). Usage and config errors print only to stderr with an empty stdout (`cli.ts:68-71`). | Agents parse stdout. Some exit paths have no JSON. Fields can collide (`host` + `...result`). Output v2 (`DESIGN-CORE-IMPROVEMENTS.md:110-122`) is a **breaking** change with no version signal. | Typed envelope per command: `{ v: 1, command, ok, failure?, message?, … }` on stdout for **every** exit code, including 64 and 70. Add schema snapshots in tests. Versioning policy in §4. | M |
| ENG-12 | high | The CLI layer is untestable and its contract untested | `cli.ts:245` runs `main()` when imported. No test imports `cli.js`. `config.ts:56` rejects `http:`, so a loopback fake server cannot back an end-to-end test of the binary. | ENG-01, ENG-02, ENG-08 and ENG-18 all live in the 254 untested lines that carry the product contract. Windows shim behaviour cannot be checked in CI. | Split into `src/bin.ts` (version guard, `main` call, exit) and `src/cli.ts` exporting `main(argv, io, deps)`, where `io` holds stdout, stderr, stdin and isTTY, and `deps` holds fetch, clock and env. Unit-test every command and exit path. Run the built bin in an e2e test for offline commands. Allow `http://127.0.0.1` only under `AI4SNOW_TEST_LOOPBACK=1`. | M |
| ENG-13 | medium | The per-OS config plan puts bulky data in the roaming profile and has no migration | `config.ts:26-28`. Plan in `DESIGN-CORE-IMPROVEMENTS.md:153-161` (everything under `%APPDATA%`). | `%APPDATA%` is *Roaming*. About 40 MB of knowledge per instance (`README.md:118-119`) plus unbounded history then syncs with roaming profiles or FSLogix on corporate machines. Existing `~/.config` users on Windows lose their profiles silently after the switch. | Keep config and credentials in `%APPDATA%\ai-4-snow`. Put knowledge, history, locks and sessions in `%LOCALAPPDATA%\ai-4-snow`. On Linux use `XDG_CONFIG_HOME`, `XDG_DATA_HOME` (knowledge) and `XDG_STATE_HOME` (history). Read the legacy `~/.config/ai-4-snow` if present and warn; `doctor --migrate` moves it. Add `AI4SNOW_DATA_HOME`. | M |
| ENG-14 | medium | The test suite fails on Windows | `test/config.test.js:37` asserts `mode & 0o777 === 0o600`. On win32 `chmod` only toggles read-only (`config.ts:139-140`). | The Windows CI leg is red from day one. | Skip that assertion on win32. Add a Windows-only test that checks the file ACL with `icacls`, or document inherited profile ACLs. | S |
| ENG-15 | medium | Instance names are not portable and are unchecked on the `kb` path | `config.ts:24` allows `con`, `nul`, `aux`, `com1`… (*verified*: `add con` succeeds on macOS). The case-insensitive pattern allows `Dev` and `dev` (*verified*: after `add Dev`, `add dev` fails with "already exists" on macOS but would succeed on Linux). `cli.ts:193-194` does not call `assertName` (*verified*: `kb status -i ../../etc` exits 0 and reads outside the config folder). | Instances that cannot be created on Windows, profiles that differ by OS, and path traversal on read. | Lower-case names on input, deny Windows reserved device names, and call `assertName` inside `resolveInstanceName` (which also covers `AI4SNOW_INSTANCE` and the `default` file). | S |
| ENG-16 | medium | Logout has no deadline | `runner.ts:161` clears the timer, then `runner.ts:162` awaits `logout()` with a signal that can no longer abort. | A hung `logout.do` holds a successful run's output for up to undici's 300 s. | `logout()` with `AbortSignal.timeout(10_000)` and errors ignored. | S |
| ENG-17 | medium | Discovery and `kb` memory | `extract.ts:192-217` accumulates all rows. `store.ts:71-122` builds full TSV strings. `store.ts:160` splits each body again only to count rows. `view.ts:29-50` loads every TSV on each `kb` call. `rows.push(...got)` (`extract.ts:207`) spreads page-size arguments. | Peak is in the hundreds of MB at 285 k fields, against a target of < 300 MB (`analysis/06-operations-and-quality.md:102`). That is risky on small VDIs. Larger `pageSize` hits the argument-count limit. Streaming is planned but scheduled in Phase 6 (A1.1), while auto-discovery already ships. | Pull the streaming page writer (A1.1) forward: write rows per page to `staging/<dataset>.tsv` and count while writing. Load scopes and tables first for name resolution (already the order in `DATASETS`). Use `for (const r of got) rows.push(r)`. Replace `kb` full loads with a line scan or SQLite later. | M |
| ENG-18 | medium | No `--version`, and options are shared by all commands | *Verified:* `--version` exits 64 ("Unknown option"). One option table serves every command (`cli.ts:122-139`). *Verified:* `instances --rollback` exits 0. `run --protected` is accepted and ignored. Extra positionals are dropped (`cli.ts:223`). | Agents and `doctor` probe `--version`. The roadmap's pack smoke test calls it (`ROADMAP.md:61-63`), but it is scheduled in Phase 4 (`ROADMAP.md:140`). Typos pass silently. | A per-command option spec with a strict `parseArgs` per command. `--version` reads `package.json` through `createRequire` or a build-time constant. Reject extra positionals. Per-command `--help`. | S |
| ENG-19 | medium | Non-ASCII stdout gets mangled by Windows code pages | `cli.ts:64-66` writes raw UTF-8. | When an agent captures output (`$r = ai-4-snow … \| ConvertFrom-Json`), PS 5.1 decodes it with `[Console]::OutputEncoding` (OEM 437/866), so Cyrillic becomes mojibake. A TTY display is fine. | `--ascii` (escape U+007F and above as `\uXXXX`; lossless for JSON), on by default when `win32 && !stdout.isTTY`. Override with `AI4SNOW_ASCII=0`. Markdown from `kb` stays UTF-8 and is documented. | S |
| ENG-20 | medium | Packaging gaps | *Verified* with `npm pack --dry-run`: 36 files, including 13 `.map` and 13 `.d.ts`; the maps point to `src/`, which is not shipped (`tsconfig.json:13-14`). `private: true` (`package.json:4`). No `license`, `repository`, `keywords` or LICENSE file. No `prepack`. `tsc` never cleans `build/`. `README.md:133-138` links to `docs/`, which is not shipped. | Stale or missing build output ends up in the tarball, the package is bloated, and links are dead on npmjs.com. | Add `"prepack": "npm run clean && npm run build"` and a clean step with `node -e "fs.rmSync('build',{recursive:true,force:true})"`. Turn off `declaration` and `sourceMap` for release, or exclude them in `files` (`!build/**/*.map`). Add the metadata fields. Use absolute GitHub links in the README. Assert a tarball allowlist in CI. | S |
| ENG-21 | medium | No runtime Node guard, and the floor does not match planned features | `package.json:15-17` (`>=22.12`, advisory only). The proxy and system-CA flags need later 22.x releases (ENG-06). Node 22 leaves maintenance on 2027-04-30. | On a corporate Node 18 or 20, failures appear as random errors that map to exit 2. | Check `process.versions.node` in `bin` before anything else and exit 64 with an upgrade message. Raise the floor once the proxy approach is chosen. Test Node 22 (floor + latest), 24 and 26 in CI. | S |
| ENG-22 | low | `--timeout` overflows `setTimeout` | `cli.ts:221-222` has no upper bound; `runner.ts:142`. *Verified:* a delay ≥ 2^31 ms fires after 1 ms (`TimeoutOverflowWarning`). | `--timeout 3000000` reports `timeout` immediately. | Cap the value; see ENG-04 for the real cap. | S |
| ENG-23 | low | Duplication in `cli.ts` | Instance resolution plus the protected guard at `cli.ts:174,182-185,214-217`. Host derivation at `cli.ts:177,187,233` and `discover.ts:31`. `listInstances` re-parses `.env` files and duplicates the protected regex (`cli.ts:81-93` vs `config.ts:114-122`). | The config format leaks into the CLI, and guards can drift. | `config.describeInstances()`, a `requireProfile(values, { allowProtectedFlag })` helper, and `profile.host` computed once. A command table instead of a 100-line `switch`. | S |
| ENG-24 | low | `\r` progress in non-TTY stderr | `cli.ts:103`. | It becomes one long line of `\r` updates in agent logs and wastes tokens. | When `!stderr.isTTY`, print one line per dataset; add `--quiet`. | S |
| ENG-25 | low | EPIPE on stdout | `cli.ts:64-66` has no `stdout.on("error")`. | `ai-4-snow kb search x \| Select-Object -First 5` or `\| head` produces an unhandled error and exit 1 ("script failed"). | Ignore EPIPE and exit with the computed code. | S |
| ENG-26 | low | User-Agent carries no version | `session.ts:26`. | Instance admins and support cannot attribute traffic to a CLI version. | `ai-4-snow/<ver> (node <v>; <platform>)`. | S |
| ENG-27 | low | CRLF leftovers | `protocol.ts:81` splits on `\n` only, so log lines keep `\r`. `store.ts:58` has the same issue. There is no `.gitattributes`. | Stray `\r` in `logs` and TSV cells; files built from a Windows checkout differ. | `split(/\r?\n/)`; add `.gitattributes` with `* text=auto eol=lf`. | S |
| ENG-28 | high | The roadmap order carries avoidable engineering risk | `ROADMAP.md:39-67` (Phase 1 includes keyring 1.3 and CI 1.9 is last). The output contract change and `--version` are in Phase 4 (`ROADMAP.md:124-126,140`), after the Phase 3 compatibility matrix (`ROADMAP.md:114-116`). Session reuse in the keyring (`DESIGN-CORE-IMPROVEMENTS.md:94-108`). | The compatibility matrix gets tested against an output that will then break. The Windows tester is handed a tarball before CI exists. The riskiest packaging item (a native optional dependency) blocks M1. Session cookies may not fit a Windows credential (blob cap 2560 bytes). | Reordered plan in §4 / ENG-28. | — |

## 4. High findings: implementation direction and acceptance criteria

### ENG-01 — Exit-code contract
**Direction.** Introduce `class CliError extends Error { exit: 64 | 70; kind: string }` and two
subclasses: `UsageError` (64) and `InputError` (64; missing or unreadable script, bad encoding).
`ConfigError` maps to 64. In `bin.ts`, map anything else to **70** and print
`{ v, ok:false, failure:"internal", message }`. Add `process.on("uncaughtException")` and
`process.on("unhandledRejection")` with the same mapping. Reserve **1 exclusively for
`failure: "script"`**. Document 70 in `README.md:93-94` and `SKILL.md:118-123`.
**Acceptance.**
- `run missing.js -i dev` gives exit 64, `failure:"usage"`, JSON on stdout.
- `run <dir>` gives 64.
- An injected throw inside a command gives 70.
- No code path except `result.failure === "script"` returns 1. Assert this with a table-driven test
  over every command.

### ENG-02 — Result never lost after the script ran
**Direction.** Wrap `recordRun` in try/catch. On failure, set `output.historyError = message`,
write one stderr line, and keep the exit code derived from `result`. Apply the same rule to any
post-run step (knowledge staleness, `--out` writing later): **after the POST returns, the only
thing that may change the exit code is the script result.**
**Acceptance.**
- With `AI4SNOW_HOME/history` made read-only (POSIX) or locked (Windows: held open with
  `FileShare.None`), a successful fake run prints `ok:true` and `historyError`, and exits 0.

### ENG-03 — "May have run" after a POST failure
**Direction.** `UiSession.send` tags errors with the phase. `postScript` catches errors itself:
- an error before the request body was flushed means `transport` with `mayHaveRun:false`;
- any later error means `transport` with `mayHaveRun:true` and `phase:"post"`.

With `fetch` it is not possible to tell whether the body was flushed, so treat any POST error as
`mayHaveRun:true`. Change the guide: on `mayHaveRun:true` (and on `timeout`), check the effect
before any retry.
**Acceptance.**
- A fake fetch that throws on `POST sys.scripts.do` gives `mayHaveRun:true` and `phase:"post"`.
- A fake fetch that throws on `POST login.do` gives `mayHaveRun:false`.
- The README and SKILL.md wording is updated, and a test checks that the guide contains the
  `mayHaveRun` rule (grep test).

### ENG-04 — Real timeouts
**Direction.**
- **Step 1 (S):** in the catch at `runner.ts:152`, walk `error.cause` and treat
  `UND_ERR_HEADERS_TIMEOUT` and `UND_ERR_BODY_TIMEOUT` as `timeout`. Reject `--timeout` above 290
  with exit 64 until step 2 lands.
- **Step 2 (M):** add `src/transport.ts` built on `node:https.request`, exposing the same
  `FetchLike`-compatible surface the session needs:
  - `(url, { method, headers, body, signal })` returns `{ status, headers.getSetCookie(), text() }`;
  - per-request `timeout` (login and form 30 s, POST = `--timeout`, as in
    `DESIGN-CORE-IMPROVEMENTS.md:149-151`);
  - an optional `ca`;
  - an optional `proxy` (ENG-06);
  - `agent: false`, or a keep-alive agent per session.

  Tests keep injecting a fake fetch-like.
**Acceptance.**
- A loopback server that sends headers after 310 s (simulated with fake timers, or a real 2 s run
  with a 1 s cap) produces `failure:"timeout"`, never `transport`.
- `--timeout 600` is honoured by the node:https transport. Test it with a scaled clock, by
  injecting `setTimeout`.

### ENG-05 — Diagnosable network errors
**Direction.** `describeNetworkError(e)` walks `e.cause` up to 5 levels deep and collects `code`,
`errno`, `syscall` and `hostname`. It maps codes to hints:

| Codes | Hint |
|---|---|
| `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`, `SELF_SIGNED_CERT_IN_CHAIN`, `CERT_HAS_EXPIRED`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE` | TLS: corporate inspection; set `NODE_EXTRA_CA_CERTS=<pem>` or run with `--use-system-ca` |
| `ENOTFOUND`, `EAI_AGAIN` | DNS or proxy |
| `ECONNREFUSED`, `ETIMEDOUT`, `ECONNRESET` | Network or proxy |

The output gains `cause: { code, hint }`.
**Acceptance.**
- A fake fetch rejecting with `new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }) })`
  produces `cause.code` equal to that code and a hint that mentions `NODE_EXTRA_CA_CERTS`.
- The same test exists for `ENOTFOUND`.

### ENG-06 — Proxy
**Direction.** Pick one approach.
- **(a) Re-exec, zero code in the transport.** In `bin.ts`:
  1. If `HTTPS_PROXY`/`https_proxy`/`HTTP_PROXY` is set,
  2. and neither `NODE_USE_ENV_PROXY` nor `--use-env-proxy` is in `process.execArgv`,
  3. and the Node version supports it,

  then `spawnSync(process.execPath, ["--use-env-proxy", ...process.execArgv, script, ...argv], { stdio: "inherit" })`
  and exit with its status. The cost is about 40 ms, only behind a proxy.
- **(b) Built-in CONNECT tunnel in the ENG-04 transport.**
  1. `http.request({ host: proxy, method: "CONNECT", path: "host:443" })`;
  2. `tls.connect({ socket, servername })`;
  3. `NO_PROXY` matching (suffix, `*`, ports), Basic proxy auth taken from the proxy URL.

Recommend **(b)** once ENG-04 exists, with (a) as a stop-gap. `doctor` reports the proxy env, the
resolved route and the CA env.
**Acceptance.**
- A local CONNECT proxy test server records the tunnel, and a run through it succeeds.
- `NO_PROXY=dev1.service-now.com` bypasses the proxy (unit test of the matcher).
- On Windows CI, the same test runs with the proxy on 127.0.0.1.
- Without a proxy env, no re-exec happens (assert `process.execArgv` unchanged).

### ENG-07 — Script decoding
**Direction.** `decodeScript(buf: Buffer): string` works in this order:
1. `EF BB BF`: strip and decode UTF-8.
2. `FF FE` or `FE FF`: decode UTF-16LE or UTF-16BE.
3. No BOM but every odd byte is `00` in the first 64 bytes: UTF-16LE heuristic.
4. Otherwise `TextDecoder("utf-8", { fatal: true })`; an exception gives an `InputError` that names
   the likely cause ("saved in a legacy code page; re-save as UTF-8").

Normalise `\r\n` to `\n`. Use the same function for stdin.
**Acceptance.** Fixtures `utf8.js`, `utf8-bom.js`, `utf16le-bom.js`, `utf16le-nobom.js` and
`cp1251.js`, each containing `return 'Иван';`:
- the first four produce an identical script string;
- `cp1251.js` gives exit 64 with the hint;
- a CRLF fixture with a throw on line 3 reports `line: 3`.

### ENG-08 — stdin
**Direction.**
- No file and `process.stdin.isTTY`: `UsageError`.
- `-` or piped input: `async readStdin(limit)` collects chunks from `process.stdin` and rejects
  input above 5 MB.
- No synchronous fd-0 reads.
**Acceptance.**
- A spawned bin with `stdio: ["inherit", …]` under a pseudo-TTY (POSIX via `script`; on Windows,
  just assert the `isTTY` branch in a unit test through the `io` injection) exits 64 within 1 s.
- `echo "return 1;" | ai-4-snow run - --no-discover` reads the script, checked through the
  injected fetch.
- An empty pipe exits 64 "the script is empty".

### ENG-09 — No crawl inside `run`
**Direction.**
- Delete `ensureKnowledge` from `run`.
- `run` adds `knowledge: { status: "missing", hint: "ai-4-snow discover -i X" }` when `meta.json`
  is absent. Later, add `stale` (P7).
- `probe` builds only when `--discover` is passed, or keeps auto-build because it is the
  human-driven setup step. Owner choice; see §7.
- `discover` takes the per-instance lock (ENG-10). A second concurrent `discover` exits 2 with
  `failure:"busy"`, or waits with `--wait`.
- Update `SKILL.md:67-73` and `README.md:102-108`.
**Acceptance.**
- `run` on an instance without knowledge makes exactly 4 requests (login, form, post, logout),
  asserted by the fake-fetch call log, and returns `knowledge.status:"missing"`.
- Two concurrent `discover` processes on the same home: one succeeds, the other reports `busy`,
  and the knowledge folder is intact.

### ENG-10 — Windows-safe knowledge swap
**Direction.**
- Layout: `knowledge/<inst>/<generation>/…` plus `knowledge/<inst>/current` (one line with the
  generation name).
- Write the pointer as `current.tmp-<pid>` and rename it over `current`. A file rename over a
  file is supported on Windows (`MoveFileEx` with `REPLACE_EXISTING`). Wrap it in `retryFs`.
- Readers resolve `current`, falling back to the newest complete generation that has `meta.json`.
- GC keeps the last N generations and deletes `*.staging-*` folders older than 1 h, best-effort,
  with errors ignored.
- `retryFs(fn)` retries EPERM, EBUSY, EACCES and ENOTEMPTY with 50 ms × 2^n backoff up to about
  10 s, on win32 only. Use `rmSync(…, { maxRetries: 10, retryDelay: 100 })` for deletes.
**Acceptance.**
- A Windows CI test holds an open handle on `fields.tsv` of the current generation (a child
  `node -e` with `fs.openSync` kept open) while `writeKnowledge` runs. The new generation becomes
  current and the old one stays until the handle closes.
- `readMeta` never returns `undefined` during a swap (a loop reader racing 50 swaps).
- A crash injected between the write and the pointer update leaves the previous generation as
  current.

### ENG-11 — Output contract and its versioning
**Direction.**
- `src/output.ts` defines a discriminated `Output` type per command: `RunOutput`, `ProbeOutput`,
  `DiscoverOutput`, `InstancesOutput`, `KbStatusOutput`, `ErrorOutput`.
- Every JSON document starts with `"v": 1`. Add `"command"` too.
- `print()` accepts only `Output`.
- The error envelope goes to stdout for 64 and 70 as well; stderr keeps human text.
- `--json` for `kb table` and `kb search`, or keep Markdown and document it as non-contract
  output.

**Versioning policy:**
- `v` is independent of the package SemVer.
- *Additive* changes (new optional fields) keep `v`.
- Removing or renaming a field, changing its type, or changing the meaning of an exit code
  bumps `v`.
- For one minor release both are available (`--output v1|v2`, env `AI4SNOW_OUTPUT`). The default
  switches in the next minor release, and `v1` is removed at the next major release.
- JSON Schemas ship in `schemas/<command>.v<N>.json` (Phase 3.5, pulled forward). CI validates
  fixture outputs against them.
- Because output v2 (compact JSON, `host`/`historyFile` behind `--verbose`) is breaking, **ship
  it as v1 before the first npm publish.** Nothing external depends on v0.1.0 yet, so there is
  nothing to migrate.

**Acceptance.**
- Each command's output, including every error path, validates against its schema in tests.
- `v` is present in 100% of stdout JSON. Assert this in the table-driven CLI test (ENG-12).
- A snapshot test fails on any unintended field change.

### ENG-12 — Testable CLI
**Direction.**
- `src/bin.ts` contains the shebang, the Node version guard (ENG-21), proxy re-exec (ENG-06a) and
  `main(process.argv.slice(2), realIo, realDeps).then(code => process.exitCode = code)`.
- `src/cli.ts` exports `main` and a `commands` table `{ name, options, handler(ctx) }`.
- `ctx` contains:
  - `io`: stdout, stderr, stdin, isTTY;
  - `fetchImpl`;
  - `now()`;
  - `env`.

  Point `bin` at `build/bin.js`.
- Do not abstract fs: temporary `AI4SNOW_HOME` folders are adequate.
- Add `test/cli.test.js`, a table of `[argv, env, fake answers] → { exit, stdout JSON subset }`.
- Add `test/bin.e2e.test.js`, which spawns `node build/bin.js` for `--version`, `guide`,
  `instances` and usage errors. In the pack-smoke CI job, the same runs against the installed
  shim.
**Acceptance.**
- Every `EXIT.*` value and every `fail()` site is covered.
- c8 line coverage of `cli.ts` is at least 90%.
- The e2e tests pass on all three OSes.

### ENG-28 — Roadmap ordering (engineering-risk view)
Proposed order. Each step is gated by `npm run check` on the CI matrix.

1. **M0: repo hygiene** (≤ 1 day).
   - CI matrix plus pack smoke (§5).
   - `.gitattributes`, `--version`, `bin.ts` split (ENG-12), ENG-14.
   - CI first, because every later Windows claim needs it.
2. **M1a: contract and transport hardening.**
   - ENG-01, 02, 03, 04 (step 1), 05, 08, 07, 11 (output v1 = the planned v2), 16, 18, 19, 22, 25.
   - Usable on Windows with no new deps. **This is the tarball to hand to the Windows tester.**
3. **M1b: platform.**
   - Config and data locations with legacy migration (ENG-13).
   - Proxy and CA (ENG-06, ENG-04 step 2).
   - ENG-09 and ENG-10 (with streaming from ENG-17).
   - ENG-15, ENG-21.
4. **M2: safety model** (unchanged: read-only guard, wrapper v2 C1/C2, history retention,
   SECURITY.md). Wrapper v2 changes the parser, so do it after the fixtures (roadmap 1.8).
5. **M3: credentials.** Spike first and compare two options:
   - `@napi-rs/keyring` as an optional dependency. Risks:
     - corporate npm mirrors that lack the platform sub-packages, causing silent fallback;
     - macOS Keychain ACL prompts after a Node binary upgrade, which is an interactive prompt
       that hangs agents;
     - the end of "zero runtime deps".
   - Zero-dependency OS tools:
     - macOS `security find-generic-password -w`;
     - Linux `secret-tool`;
     - Windows DPAPI through PowerShell `ConvertTo-SecureString` with a per-user-encrypted blob
       in the file. It costs about 300 ms per run on PS 5.1, so cache it in-process.
   - Decide after measuring on the Windows machine.
6. **M4: agents** (`agent install`, compatibility matrix) only **after** the output contract is
   frozen, so the matrix is not run twice.
7. **M5: performance.** Session reuse last. It depends on M3, the lock design, and on whether the
   cookie set fits: Windows Credential Manager caps a credential blob at 2560 bytes, and
   ServiceNow sets several long cookies (JSESSIONID, glide_session_store, glide_user_route, load
   balancer cookies). Measure, and chunk or encrypt-to-file if needed.
8. **M6: npm publish** (§5), then Phase 6 analysis.

**Acceptance for the reorder.**
- ROADMAP.md shows CI as the first item of M1.
- The `--version` and output-contract items sit before the compatibility matrix.
- Keyring has a written spike result (Windows, macOS, Linux; corporate mirror; Node upgrade
  prompt) before it is accepted.

## 5. CI matrix and release pipeline

### CI (`.github/workflows/ci.yml`, on push and PR)
```yaml
permissions: { contents: read }
jobs:
  check:
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, macos-latest, windows-latest]
        node: ['22.x', '24.x', '26.x']
        include:
          - { os: ubuntu-latest,  node: '22.12.0' }   # declared floor (raise with ENG-21)
          - { os: windows-latest, node: '22.12.0' }
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@<sha>        # pin by SHA; Dependabot for actions
      - uses: actions/setup-node@<sha>
        with: { node-version: '${{ matrix.node }}', cache: npm }
      - run: npm ci
      - run: npm run check                  # typecheck + build + node:test (+ c8 later)
  pack-smoke:
    needs: check
    strategy: { matrix: { os: [ubuntu-latest, macos-latest, windows-latest] } }
    runs-on: ${{ matrix.os }}
    steps:
      - checkout, setup-node 24.x, npm ci
      - run: npm pack --json > pack.json    # assert the file allowlist (no .map/.d.ts, has agent/SKILL.md, LICENSE)
      - run: npm i -g --prefix "$RUNNER_TEMP/p" ./ai-4-snow-*.tgz
        shell: bash
      # Run the installed shim in every shell the product supports:
      - bash:        ai-4-snow --version; ai-4-snow guide | head -1; AI4SNOW_HOME=$RUNNER_TEMP/h ai-4-snow instances
      - pwsh:        same + $LASTEXITCODE checks (usage error → 64)
      - powershell:  same (Windows PowerShell 5.1, .ps1 shim; then .cmd shim explicitly)
      - cmd:         same + %ERRORLEVEL%
      - non-ASCII:   offline fixture command (e.g. kb search over a seeded AI4SNOW_HOME with a Cyrillic label) captured via PS 5.1 → must round-trip with --ascii default
```
- Windows-only tests run inside `check`: the ACL test (ENG-14), the AV-lock simulation (ENG-10),
  the decoding fixtures (ENG-07), the reserved names (ENG-15) and a long `AI4SNOW_HOME` (> 260
  chars).
- Lint (eslint + prettier, roadmap 1.10) is a separate ubuntu job.
- Optional nightly `live.yml` (X4): read-only `probe` and `run` against a PDI using GitHub
  Secrets. Never on PRs from forks.

### Release
- **Versioning.** SemVer. While on 0.x, breaking CLI or contract changes bump the minor version.
  The output `v` is versioned separately (ENG-11). `CHANGELOG.md` follows Keep a Changelog and is
  hand-written; CI checks that a released version has a section.
- **Cutting a release** (owner only, per the global rule): `npm version <x.y.z|prerelease --preid rc>`,
  then `git push --follow-tags`.
- **`release.yml` on `v*` tags:**
  1. `verify` reuses the CI jobs.
  2. `publish` uses `environment: npm-release` with the owner as required reviewer, the explicit
     go gate. Permissions: `id-token: write`, `contents: write`.
  3. Node 24.x (npm ≥ 11.5 is needed for trusted publishing).
  4. Guards: `npm ci`, `npm run check`, tag == `package.json` version == `ai-4-snow --version`,
     no `private: true`.
  5. `npm publish --access public --tag ${{ contains(github.ref_name, '-') && 'next' || 'latest' }}`
     through **npm trusted publishing** (OIDC, no `NPM_TOKEN`). Provenance is attached
     automatically, **but only for a public repository**; see §7.
  6. A GitHub Release with the tarball, its SHA-256 and the CHANGELOG excerpt.
- **Pre-1.0 testers** use `0.9.0-rc.N` on `next`, or the tarball artifact from `pack-smoke`
  (D1 "tarball first").

## 6. Windows acceptance tests

Run on the owner's Windows machine. Each test must pass in **PowerShell 7, Windows PowerShell 5.1
and cmd**, and also in Git Bash for items 1–3. `$LASTEXITCODE` / `%ERRORLEVEL%` is checked each
time.

1. **Install and shims.**
   - `npm i -g .\ai-4-snow-x.y.z.tgz`, then `ai-4-snow --version` prints the tarball version.
   - The `.ps1` shim works with execution policy RemoteSigned. With `Restricted`, the error is
     documented and `ai-4-snow.cmd --version` works.
2. **Node guard.** With Node 20 on PATH (nvm-windows), `ai-4-snow --version` exits 64 with an
   upgrade message, not a stack trace.
3. **Exit codes.**
   - `ai-4-snow run missing.js -i dev` gives 64 with JSON on stdout.
   - An unknown option gives 64.
   - Each code is checked in every shell.
4. **Config location.**
   - `add dev …` writes to `%APPDATA%\ai-4-snow\instances\dev.env`.
   - Knowledge and history go to `%LOCALAPPDATA%\ai-4-snow\…`.
   - A pre-existing `%USERPROFILE%\.config\ai-4-snow` is detected and `doctor` reports the
     migration.
   - `AI4SNOW_HOME` overrides everything.
5. **Profile paths.** A user profile with a space and with Cyrillic (`C:\Users\Иван Баев\`) works
   for add, run and discover. `AI4SNOW_HOME` longer than 260 characters works for discover and
   `kb`.
6. **Names.** `add con` and `add NUL` are rejected. After `add Dev`, `add dev` is rejected with a
   clear message.
7. **Script encodings.**
   - Files saved by PS 5.1 `>` (UTF-16LE), `Set-Content -Encoding UTF8` (BOM), PS 7 default
     (UTF-8) and VS Code (UTF-8, CRLF), each with `return 'Иван';`, return `"Иван"`.
   - `Set-Content` without an encoding (ANSI) gives exit 64 with the re-save hint.
   - A CRLF file that throws on line 3 reports `line: 3`.
8. **stdin.**
   - `ai-4-snow run -i dev` with no file in an interactive console exits 64 immediately and does
     not wait.
   - `Get-Content q.js -Raw | ai-4-snow run - -i dev` works for ASCII.
   - The documented limitation of non-ASCII under PS 5.1 is shown.
9. **Output encoding.**
   - `ai-4-snow run cyr.js -i dev | ConvertFrom-Json` in PS 5.1 yields the correct Cyrillic
     string (`--ascii` default on non-TTY).
   - Direct console display is readable in all shells.
10. **Discovery under antivirus.**
    - `discover -i dev` completes, about 40 MB, under Defender real-time protection.
    - Re-running `discover` while `fields.tsv` is open in another process (`Get-Content -Wait` or
      an editor) succeeds, and the old generation is GC'd later.
    - Two parallel `discover` runs: one reports `busy`.
11. **Kill safety.** Ctrl+C during `discover`, then `kb status` still shows the previous
    generation, and the next `discover` cleans the staging folder.
12. **Long run.** A script that sleeps 320 s with `--timeout 400` returns `ok` (ENG-04 step 2), or
    is rejected up front with exit 64 (step 1). It is never reported as `transport`.
13. **Proxy.**
    - Behind the corporate proxy, with `HTTPS_PROXY` set in the user environment only,
      `probe -i dev` succeeds without `NODE_USE_ENV_PROXY`.
    - `NO_PROXY` bypass works.
    - With the proxy unset on a proxy-only network, the error shows `cause.code` and a proxy hint.
14. **TLS inspection.** On the corporate network, if TLS inspection is on:
    - without settings, `cause.code` is `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` (or similar) with the
      CA hint;
    - with `NODE_EXTRA_CA_CERTS=<corp.pem>`, or with `--use-system-ca` via `NODE_OPTIONS`, the run
      succeeds.
15. **History lock.** With `history\dev.jsonl` opened exclusively by another process, a run still
    prints its result with `historyError` and exits 0.
16. **Agents.** Copilot in VS Code (PowerShell terminal), then the other installed agents:
    - `instances`, `kb search`, write the script with the file tool, `run`, answer;
    - the first `run` on a fresh instance does not block on discovery.

## 7. Open questions

1. **Package name and scope (D1).** Should it be unscoped `ai-4-snow` or `@ivanbbaev/ai-4-snow`?
   Check availability on the registry before naming anything in docs or `agent install` stamps.
2. **Repository visibility vs provenance.** The repo is private (WORKLOG). npm provenance
   requires a public source repo. Choose: public repo with provenance, or private with trusted
   publishing only.
3. **Auto-discovery policy (ENG-09).**
   - Remove it from `run` entirely?
   - Keep it in `probe`?
   - Or run it as a detached background build?
4. **Credentials (ENG-28 M3).** Is a native optional dependency acceptable, or should the
   zero-dep OS-tool approach be preferred? Is a DPAPI blob in the file acceptable on Windows?
5. **Node floor.** Raise `engines` to the 22.x that has `--use-env-proxy`, or own the proxy
   tunnel and keep 22.12? Should Node 22 still be supported after its EOL on 2027-04-30?
6. **Proxy auth scope.** Is Basic proxy auth enough, with NTLM/Kerberos delegated to px or cntlm?
7. **Output contract.** Confirm "ship the planned v2 shape as `v: 1` before the first publish".
8. **Supported shells.** Is Git Bash or WSL in scope as a first-class shell? Is Windows on ARM64?
   It matters for the keyring prebuilds and the CI runner choice.
9. **History.** Should it be on by default for agent runs, given results can carry record data
   (S3/S5)? And should it go in `%LOCALAPPDATA%` / `XDG_STATE_HOME`, per ENG-13?

# Spike B-112 — Credential store

Date: 2026-12-12 · Item: [B-112](../BACKLOG.md#b-112--credential-store-spike) · Sources: ENG-28,
SEC-R-15, SEC-R-16 · Feeds: **OD-12** (owner decision; this report recommends, it does not decide).

## 1. Question

Where should `ai-4-snow` keep instance passwords once they leave the plain `.env` profile
(B-225)? The candidates:

- **A. OS keychains through their CLIs** (zero dependencies): macOS `security`, Linux
  `secret-tool`, Windows DPAPI via PowerShell or Credential Manager (`cmdkey` / PowerShell).
- **B. A native module**: `@napi-rs/keyring` 2.1.2 as an optional dependency.
- **C. The `.env` profile** (today) with permission checks.

## 2. Method

- A throwaway probe (`probe.mjs`, kept outside the repo under
  `~/Development/_temp/ai4snow-spikes/credential-store/`, not committed) runs every backend
  available on the current OS. It uses the service name `ai4snow-spike-b112-DELETE-ME` only and
  deletes everything it wrote. Each run checked `cleanup: clean`, and a final
  `security find-generic-password -s ai4snow-spike-b112-DELETE-ME` found nothing.
- Per backend it measures:
  - round trips of awkward secrets: ASCII, shell metacharacters, Unicode, an embedded newline,
    padding spaces, a hex-looking string, and 1280 / 2560 / 4096 / 16384-byte cookie-like blobs;
  - read latency (30 samples) and write latency;
  - the result for a missing entry;
  - on macOS, the keychain ACL of the item it created, and whether other Node binaries can read
    it.
- No backend passes a secret in argv. Where an OS tool forces argv, the report says so.
- **Exercised here:** macOS 27.2.1, arm64, Node 22.22.2 (the nodejs.org build).
- **Linux and Windows:** prepared, not yet run. The local, unpushed branch `spike/b-112-ci`
  carries the probe (`spikes/b-112/probe.mjs`) and a temporary workflow
  (`.github/workflows/spike-credential-store.yml`) for `ubuntu-latest` (with and without a
  D-Bus session), `macos-latest` and `windows-latest` (PowerShell 5.1 and 7, Credential
  Manager, `cmdkey`, `.env` ACL through `icacls`). The owner runs it with
  `git push -u origin spike/b-112-ci`, reads the job logs, then deletes the branch locally and
  on the remote. It is never merged.
- **WSL:** not available here. To verify on the owner's Windows machine (§6).

## 3. Measured on macOS (arm64, Node 22.22.2)

| Backend | Read, median / p95 | Write, median | Round trips | Size limit | Prompt / ACL |
|---|---|---|---|---|---|
| `security` CLI, raw | 25–30 / 32–53 ms | 59–91 ms | Unicode and newline come back **hex-encoded** | `security -i` line ≤ 4094 chars, so ≤ 2014 bytes with `-X` | ACL trusts `/usr/bin/security`, partition `apple-tool:`. No prompt. |
| `security` CLI, base64-wrapped | 38 / 71 ms | 35 ms | all ok up to 1280 B | ~1.5 KB secret; 2560 B fails | same |
| `@napi-rs/keyring` | 1.2–2.3 / 1.6–3.0 ms | 10–11 ms | all ok up to 16 KB | none hit at 16 KB | ACL trusts the creating `node`, partition `teamid:HX7739G8FX`. Node 24.15.0 and 22.12.0 read it with no prompt. |
| `.env` 0600 + checks | 0.1–0.5 ms | 0.4–4 ms | all ok (JSON-quoted value) | none | n/a. Refuses mode 0644, a 0755 dir and a symlink. |

The native module loads in about 4 ms when warm. The first load after install took 294 ms,
once (macOS scans a new binary).

### macOS findings

1. **`security find-generic-password -w` prints a non-ASCII or non-printable secret as hex.** The
   output is ambiguous: a password `6162` is indistinguishable from the hex for `ab`, and a
   "hex-aware" decoder returned `ab`. The fix: store `base64(UTF-8 secret)` and decode it on
   read. The base64-wrapped variant round-tripped everything up to 1280 bytes.
2. **Feeding the secret without argv has three traps.**
   - `add-generic-password -w <pw>` puts the password in argv, visible in `ps`.
   - With `-w` as the last option, `security` prompts. It reads `/dev/tty` when one exists, so
     it **hung under a pty** (agent terminals are ptys). Without a TTY it reads stdin and
     **silently truncates to 128 bytes**.
   - The safe path is `security -i`: the command arrives on stdin, with `-X <hex>`. It works with
     and without a pty. Its line limit (4094 chars) caps the secret at about 1.5 KB once
     base64-wrapped: enough for a password, too small for a session cookie set (SEC-R-16).
3. **Same-user access is equal across A, B and C.**
   - An item created by `security` trusts `/usr/bin/security`, so any process of the same user
     can run `security find-generic-password -w` without a prompt.
   - An item created by the native module trusts any binary signed by the Node.js Foundation
     team ID. That is every nodejs.org Node, so every npm script and every Node-based agent.
   - Neither is a boundary against a same-user process (R-03). What the keychain adds over
     `.env` is encryption at rest, no plaintext in backups, and no file for an agent to `cat` or
     a user to commit.
4. **The ENG-28 "ACL prompt after a Node upgrade" risk only applies to some Node builds.** All
   three nodejs.org builds here (22.12.0, 22.22.2, 24.15.0) share one designated requirement
   (`identifier node` + team `HX7739G8FX`), and cross-version reads did not prompt. Ad-hoc
   signed builds (for example Homebrew on arm64) have no team ID. With them, each upgrade is
   expected to trigger a GUI prompt, which hangs an agent. *To verify on a Homebrew Node.* The
   spike did not trigger prompts on purpose, to avoid GUI dialogs on the owner's machine.
5. **Locked keychain / SSH.** Over SSH, or when the login keychain is locked, both A and B are
   expected to fail with `errSecInteractionNotAllowed` (-25308) instead of prompting. *To verify:
   `macos-latest` job and an SSH session.*

### Install friction and supply chain of the native module (measured)

- `npm i -g --ignore-scripts` of a package with `optionalDependencies: {"@napi-rs/keyring":
  "2.1.2"}` (into a throwaway prefix) took under 1 s. It installed 2 packages, 688 KB in total.
  The module has no install scripts, so `--ignore-scripts` is harmless.
- If the platform sub-package is missing, `require` throws
  `Cannot find native binding. npm has a bug related to optional dependencies…`. This happens
  with a corporate mirror that lacks the sub-package, or with a wrong-platform install (`--os` /
  `--cpu` / `--libc`, a `node_modules` shared between WSL and Windows). The caller must catch
  it and fall back, which ENG-28 calls the "silent fallback" risk.
- `--omit=optional` did **not** omit it for a global install. It cannot be relied on as an
  opt-out.
- Size and makeup:
  - 12 platform packages (published by 2 maintainers), with npm provenance attestations
    (`npm audit signatures` verified them);
  - a 48 KB JS wrapper, plus one native binary of 0.6 MB (darwin-arm64), 2.0 MB (win32-x64) or
    3.4 MB (linux-x64-gnu);
  - 38 / 51 / 137 Rust crates on macOS / Windows / Linux;
  - the Linux binaries statically link `libdbus` (AFL-2.1 OR GPL-2.0-or-later, an input to
    OD-03).
  - 4 releases between 2026-08-31 and 2026-10-19, including a major (2.0.0).
- It ends "zero runtime deps" (R-10, SEC-R-15). If it is chosen, it needs an exact pin,
  `npm-shrinkwrap.json` (the throwaway lockfile listed all 12 platform entries), and native code
  that runs in-process with every password.

## 4. Comparison

"Exercised" means run by the probe on a real OS. "Expected" means taken from the tool's
documented behaviour, *to verify* with the `spike/b-112-ci` workflow or on the owner's Windows
machine.

| Backend | Exercised on | Install friction (`npm i -g --ignore-scripts`) | Headless / CI | WSL | Supply-chain size | Read latency | Failure modes |
|---|---|---|---|---|---|---|---|
| **A1** macOS `security` | macOS ✅ | none (OS binary) | expected: fails on a locked keychain or over SSH (-25308) | n/a | 0 packages | ~25–40 ms | hex output for non-ASCII (use base64); `-w` prompt hangs under a pty or truncates at 128 B; `-i` line cap ≈ 1.5 KB; any same-user process can read |
| **A2** Linux `secret-tool` | expected (CI job ready) | none, but `libsecret-tools` is often absent (servers, containers, WSL) | expected: needs a D-Bus session and an unlocked Secret Service. Without them: `Cannot autolaunch D-Bus…` / `org.freedesktop.secrets was not provided`. A locked collection prompts in a GUI or fails. | expected: absent by default, so it fails | 0 packages | expected tens of ms | missing package or daemon; locked collection; the secret goes through stdin (fine) |
| **A3** Windows DPAPI blob in the profile file, via `powershell.exe -Command -` | expected (CI job ready) | none (PowerShell 5.1 ships with Windows) | expected to work without a desktop: user-scoped DPAPI, no prompt | via `powershell.exe` interop, *to verify* | 0 packages | expected ~300 ms+ per spawn on PS 5.1 (ENG-28); one read per invocation | Constrained Language Mode / AppLocker / EDR may block or flag PowerShell; DPAPI keys are lost after an admin resets a local-account password; the console code page mangles non-ASCII unless it is base64-transported (the probe does this) |
| **A4** Windows Credential Manager (`cmdkey`; PowerShell `Add-Type` + `CredRead`) | expected (CI job ready) | none | expected to work | n/a | 0 packages | expected ≥ 1 s (compiles C# on every run) | `cmdkey` is write-only and needs the password in argv; reading back needs `Add-Type`, which Constrained Language Mode blocks; 2560-byte blob cap |
| **B** `@napi-rs/keyring` 2.1.2 | macOS ✅ (Linux and Windows in the CI job) | <1 s, 688 KB on darwin-arm64; a missing platform package gives "Cannot find native binding" | macOS: as A1. Linux: **silently falls back to the in-memory kernel keyring**, which is lost on reboot. Windows: Credential Manager. | expected: keyutils fallback (forgets on WSL restart); a `node_modules` shared with Windows has the wrong binary | 2 packages per install (12 published); 0.6–3.4 MB native; 38–137 crates; static `libdbus` on Linux | **~1–2 ms** | ACL prompt with ad-hoc-signed Node after an upgrade (to verify); Windows stores UTF-16, so ~1280 chars (2560 B cap, to verify); breaks zero-deps; a mirror lacking sub-packages |
| **C** `.env` 0600 + checks | macOS ✅ | none | works everywhere; CI can use `AI4SNOW_PASSWORD_<NAME>` | works in the Linux home. On `/mnt/c` (DrvFs) the mode bits are fake, so the check must refuse or skip there. | 0 packages | <1 ms | plaintext at rest and in backups; readable by any same-user process or an agent `cat`; Windows mode bits are synthetic, so the check needs `icacls` or relies on the inherited `%LOCALAPPDATA%` ACL (the CI job prints both) |

## 5. Recommendation for OD-12

Recommended: **zero-dependency OS tools (A)**, behind one small `CredentialStore` interface, with
`.env` (C) as the explicit, reported fallback. Not the native module (B).

- **macOS:** `security -i` with `add-generic-password -U -s ai-4-snow -a <profile> -X <hex of
  base64(secret)>` on stdin. Read with `find-generic-password -w` and base64-decode. Never
  `-w <pw>`, never the `-w` prompt. Measured at 25–40 ms per run, with no prompt.
- **Windows:** a DPAPI (CurrentUser) blob kept in the profile under `%LOCALAPPDATA%` (R-07).
  Run `powershell.exe -NoProfile -NonInteractive -Command -` with the payload on stdin and
  base64 transport. Read once per invocation and cache it in-process. Not Credential Manager:
  `cmdkey` cannot read, and `Add-Type` is slow and blocked under Constrained Language Mode.
- **Linux:** `secret-tool` when a Secret Service answers. Otherwise use `.env` with a one-line
  notice. Never fall back silently (unlike B's in-memory fallback). `instances` reports
  `passwordSource: env|keychain|dpapi|secret-service|file|missing`.
- **Everywhere:** keep the `.env` permission checks (owner, 0600 file, 0700 dir, no symlink) for
  the fallback, and the environment variable for CI.

**Why:**

1. It keeps zero runtime deps (R-10, SEC-R-15) and puts no native code in-process with every
   password.
2. It installs identically from any mirror with `npm i -g --ignore-scripts`.
3. It is the owner's stated preference "if latency and prompt behaviour are acceptable". On
   macOS they are: tens of ms, and no prompt even after a Node upgrade, because the trusted
   binary is `/usr/bin/security`, not `node`.
4. Against a same-user process it protects no less than B.

**Conditions** (to confirm before B-225 starts):

1. PowerShell 5.1 DPAPI latency on the owner's Windows machine. Acceptable if ≤ ~0.5 s per
   invocation.
2. PowerShell is not blocked or flagged on the owner's corporate image (Constrained Language
   Mode, AppLocker, EDR).
3. The `spike/b-112-ci` jobs confirm the expected Linux and Windows behaviour.

**If a condition fails:** take B as an **optional** dependency. Pin it exactly, ship
`npm-shrinkwrap.json`, run `npm audit signatures` in CI, set `linux.store: 'secret-service'` so
it never falls back to keyutils silently, and keep the explicit `.env` fallback.

**Out of scope, but it shapes B-801 (session reuse):** a ServiceNow cookie set does not fit
`security -i` (~1.5 KB) or a Credential Manager blob (2560 B). Whichever option wins, store
sessions as a file encrypted with a key kept in the store (on Windows, a DPAPI blob), not as a
keychain entry.

## 6. Still to verify

- [ ] Push `spike/b-112-ci`, then record the results: Linux with and without D-Bus (A2, B,
      B keyutils), `macos-latest` (A1 and B on a CI keychain), `windows-latest` (A3 on PS 5.1
      and 7, A4, B's size cap, the `.env` `icacls` output). Delete the branch afterwards.
- [ ] On the owner's Windows machine: time A3 on PS 5.1, check the language mode
      (`$ExecutionContext.SessionState.LanguageMode`), and check for EDR alerts.
- [ ] WSL: `secret-tool` is absent; B falls back to keyutils; A3 works via `powershell.exe`
      interop.
- [ ] macOS with an ad-hoc-signed Node (Homebrew): does B prompt after an upgrade? Does A1 still
      not prompt? Check the SSH / locked-keychain error code.

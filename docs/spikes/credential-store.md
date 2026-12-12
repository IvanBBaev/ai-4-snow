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
- **Exercised locally:** macOS 27.2.1, arm64, Node 22.22.2 (the nodejs.org build).
- **Exercised in CI:** the unmerged branch `spike/b-112-ci` carries the same probe
  (`spikes/b-112/probe.mjs`) and a temporary workflow
  (`.github/workflows/spike-credential-store.yml`). Run 49006945180 (2026-12-12) passed on all
  three runners, all with Node 22.23.5 (§3b):
  - `ubuntu-latest`: Ubuntu 26.04, x64. Run twice: once without a session D-Bus address, and
    once inside `dbus-run-session` with an unlocked gnome-keyring.
  - `macos-latest`: macOS 26, arm64.
  - `windows-latest`: Windows Server 2025, x64.
- **Still unverified:** WSL, and the owner's real Windows machine (corporate image, PowerShell
  5.1 started from a normal terminal). See §6.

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
   expected to fail with `errSecInteractionNotAllowed` (-25308) instead of prompting. The
   `macos-latest` runner's login keychain was unlocked (`no-timeout`), so CI did not reach this
   case. *To verify over SSH.*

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

## 3b. Measured in CI (run 49006945180)

Latency is per operation, as a median over 10–20 reads. For the CLI backends it includes the
process spawn.

| OS / backend | Read, median / p95 | Write, median | Round trips and size | Notes |
|---|---|---|---|---|
| macOS runner · A1 `security`, base64-wrapped | 17 / 45 ms | 21 ms | all ok up to 1280 B; 2560 B fails (`-i` line cap) | Same ACL as locally: `/usr/bin/security`, `apple-tool:`. The login keychain was unlocked (`no-timeout`), so the locked / SSH case was not reached. |
| macOS runner · A1 `security`, raw | 18–21 / 45 ms | 24–27 ms | Unicode and newline come back hex; `6162` decodes to `ab` | Confirms finding 1. |
| macOS runner · B `@napi-rs/keyring` | 1.1 / 1.7 ms | 6.9 ms | all ok up to 16 KB | ACL partition `teamid:HX7739G8FX`. |
| Linux, D-Bus + unlocked gnome-keyring · A2 `secret-tool` | 10.3 / 13.8 ms | 12.5 ms | ok up to 4096 B; **16384 B silently truncated to 8192** | The secret goes in through stdin. |
| Linux, D-Bus + unlocked keyring · B (default store) | 6.1 / 7.8 ms | 9.1 ms | all ok up to 16 KB | Used the Secret Service. |
| Linux, D-Bus + unlocked keyring · B (`store: 'secret-service'`) | 6.1 / 6.2 ms | 7.3 ms | all ok up to 16 KB | |
| Linux · B (`store: 'keyutils'`) | 0.01 / 0.03 ms | 0.01 ms | ok up to 4096 B; 16384 B → `QuotaExceeded` | In-memory kernel keyring: it does not survive a reboot. |
| Linux, no session bus address, keyring never unlocked · A2 | — | — | every write fails: `Object does not exist at path "/org/freedesktop/secrets/collection/login"` (16384 B: `password is too long`) | A Secret Service answered (activated on D-Bus) but had no `login` collection. |
| Linux, same headless case · B (default and `secret-service`) | — | — | every call fails: `Couldn't access platform storage: Secret Service: no result found` | **B did not fall back to keyutils here**, because a Secret Service answered. The no-Secret-Service-at-all case that triggers the silent fallback was not reproduced. |
| Windows · A3 DPAPI via **pwsh 7.6** | 381 / 396 ms | 366 ms | all ok up to 16 KB, Unicode included | `FullLanguage` mode on the runner. |
| Windows · A3 DPAPI via **powershell.exe 5.1** | — | — | **every call failed**: `ConvertTo-SecureString … CouldNotAutoloadMatchingModule` | The step ran under `shell: pwsh`, so Node and its `powershell.exe` child inherited pwsh 7's `PSModulePath`. Windows PowerShell 5.1 then cannot autoload `Microsoft.PowerShell.Security`. The same thing happens to a user who runs the CLI from a pwsh 7 terminal. Likely fix: drop `PSModulePath` from the child's environment (unverified). So the 5.1 DPAPI cost is **not measured**. |
| Windows · A4 Credential Manager via powershell.exe 5.1 + `Add-Type` | 283 / **5998** ms | 296 ms | ok up to 2560 B; 4096 / 16384 B fail (blob cap) | One of the 10 reads took 6 s, probably the per-run C# compile. Add-Type worked under the inherited `PSModulePath`. This is the only 5.1 timing: a 5.1 spawn plus a compile costs about 0.3 s, which bounds a 5.1 DPAPI read. |
| Windows · `cmdkey` | — | — | add, list and delete work; no read | The password goes on the command line (`/pass:`). |
| Windows · B `@napi-rs/keyring` | 0.07 / 1.6 ms | 12 ms (one 334 ms outlier) | ok up to 1280 B; **2560 B and more refused**: `password encoded as UTF-16 is longer than the platform limit of 2560` | Credential Manager underneath. A password fits; a cookie set does not. |
| All three · C `.env` + checks | 0.02–0.07 ms | 0.15–0.26 ms | all ok | Linux refused 0644, a 0755 dir and a symlink, as macOS did. On Windows, Node reports mode `666` for every file. `icacls` (18 ms) showed that a file outside the profile inherits `BUILTIN\Users:(RX)`, so on Windows the check has to read the ACL. |

Install of the native module (`npm i --ignore-scripts @napi-rs/keyring@2.1.2`, 2 packages):

| Runner | Time | Native package size |
|---|---|---|
| Linux | 651 ms | 3.3 MB |
| macOS | 849 ms | about 0.6 MB (as locally) |
| Windows | 1254 ms | 2.0 MB |

Warm module load: 4–22 ms.

## 4. Comparison

"Exercised" means run by the probe on a real OS: locally on macOS, or in CI run 49006945180
(§3b). "Expected" means taken from the tool's documented behaviour and not yet run; that covers
WSL and the owner's Windows machine.

| Backend | Exercised on | Install friction (`npm i -g --ignore-scripts`) | Headless / CI | WSL | Supply-chain size | Read latency | Failure modes |
|---|---|---|---|---|---|---|---|
| **A1** macOS `security` | macOS ✅ (local + CI) | none (OS binary) | CI runner: works (17–21 ms; keychain unlocked). Expected: fails on a locked keychain or over SSH (-25308). | n/a | 0 packages | ~17–40 ms | hex output for non-ASCII (use base64); `-w` prompt hangs under a pty or truncates at 128 B; `-i` line cap ≈ 1.5 KB; any same-user process can read |
| **A2** Linux `secret-tool` | Linux ✅ (CI) | none, but `libsecret-tools` is often absent (servers, containers, WSL); CI had to `apt-get install` it | Needs a D-Bus session **and** an unlocked collection. With them: works (10 ms). Without an unlocked `login` collection: every write fails. | expected: absent by default, so it fails | 0 packages | ~10 ms | missing package or daemon; no or locked collection; **silent truncation at 8192 B** |
| **A3** Windows DPAPI blob in the profile file, via PowerShell `-Command -` | Windows ✅ (CI, pwsh 7); PS 5.1 failed | none (PowerShell 5.1 ships with Windows; pwsh 7 does not) | works without a desktop: user-scoped DPAPI, no prompt | via `powershell.exe` interop, *to verify* | 0 packages | pwsh 7: ~380 ms. PS 5.1: not measured (expected ≤ ~0.3 s, from A4). One read per invocation. | **powershell.exe 5.1 started under a pwsh 7 parent fails** (inherited `PSModulePath`), so the child needs a clean `PSModulePath`; Constrained Language Mode / AppLocker / EDR (CI ran `FullLanguage`); DPAPI keys are lost after an admin resets a local-account password; code pages (base64 transport fixes it) |
| **A4** Windows Credential Manager (`cmdkey`; PowerShell `Add-Type` + `CredRead`) | Windows ✅ (CI, PS 5.1) | none | works | n/a | 0 packages | ~280 ms median, **6 s p95** (C# compile) | `cmdkey` is write-only, with the password in argv; reading back needs `Add-Type`, which Constrained Language Mode blocks; 2560-byte blob cap |
| **B** `@napi-rs/keyring` 2.1.2 | macOS ✅, Linux ✅, Windows ✅ (CI) | 0.65–1.25 s; 0.6–3.3 MB native; a missing platform package gives "Cannot find native binding" | macOS: as A1. Linux: fails like A2 when the Secret Service has no unlocked collection; falls back silently to the in-memory kernel keyring only when no Secret Service exists (documented, not reproduced). Windows: works. | expected: keyutils fallback (forgets on WSL restart); a `node_modules` shared with Windows has the wrong binary | 2 packages per install (12 published); 38–137 crates; static `libdbus` on Linux | **0.07–6 ms** | Windows: UTF-16 → **refuses ≥ 2560 B** (≈ 1280 chars); keyutils `QuotaExceeded` at 16 KB; ACL prompt with ad-hoc-signed Node after an upgrade (to verify); breaks zero-deps; a mirror lacking sub-packages |
| **C** `.env` 0600 + checks | macOS ✅, Linux ✅, Windows ✅ (CI) | none | works everywhere; CI can use `AI4SNOW_PASSWORD_<NAME>` | works in the Linux home. On `/mnt/c` (DrvFs) the mode bits are fake, so the check must refuse or skip there (to verify). | 0 packages | <1 ms | plaintext at rest and in backups; readable by any same-user process or an agent `cat`; Windows mode bits are synthetic (`666`), so the check must read the ACL (`icacls`, 18 ms); a file outside the profile inherits `Users:(RX)` |

## 5. Recommendation for OD-12

Recommended: **zero-dependency OS tools (A)**, behind one small `CredentialStore` interface, with
`.env` (C) as the explicit, reported fallback. Not the native module (B).

- **macOS:** `security -i` with `add-generic-password -U -s ai-4-snow -a <profile> -X <hex of
  base64(secret)>` on stdin. Read with `find-generic-password -w` and base64-decode. Never
  `-w <pw>`, never the `-w` prompt. Measured at 25–40 ms per run, with no prompt.
- **Windows:** a DPAPI (CurrentUser) blob kept in the profile under `%LOCALAPPDATA%` (R-07).
  Run `powershell.exe -NoProfile -NonInteractive -Command -` with the payload on stdin and
  base64 transport. Read once per invocation and cache it in-process.
  - Spawn the child **with `PSModulePath` removed from its environment**. CI showed that 5.1
    fails under a pwsh 7 parent otherwise.
  - Use pwsh 7 only as a fallback; it worked in CI at ~380 ms.
  - Not Credential Manager: `cmdkey` cannot read, `Add-Type` had a 6 s p95 in CI and is blocked
    under Constrained Language Mode, and the 2560-byte blob cap also limits the native module.
- **Linux:** `secret-tool` when a Secret Service answers with an unlocked collection.
  Otherwise use `.env` with a one-line notice. CI showed that headless boxes usually have no
  unlocked collection, and A2 and B failed there alike. Never fall back silently (unlike B's
  in-memory fallback). `instances` reports
  `passwordSource: env|keychain|dpapi|secret-service|file|missing`.
- **Everywhere:** keep the `.env` permission checks (owner, 0600 file, 0700 dir, no symlink) for
  the fallback, and the environment variable for CI.

**Why:**

1. It keeps zero runtime deps (R-10, SEC-R-15) and puts no native code in-process with every
   password.
2. It installs identically from any mirror with `npm i -g --ignore-scripts`.
3. It is the owner's stated preference "if latency and prompt behaviour are acceptable".
   Measured so far, they are:
   - macOS: 17–40 ms, and no prompt even after a Node upgrade, because the trusted binary is
     `/usr/bin/security`, not `node`;
   - Linux: about 10 ms;
   - Windows: about 0.3–0.4 s once per invocation (the CI runner, not the owner's machine).
4. Against a same-user process it protects no less than B.
5. CI took away two of B's apparent advantages:
   - on Linux headless boxes it fails exactly like `secret-tool`;
   - on Windows it refuses anything of 2560 bytes or more.
   So B's real gain is latency (milliseconds instead of a 0.3 s spawn on Windows), not reach.

The CI evidence does not change the recommendation. It adds one engineering requirement: the
clean `PSModulePath` for the Windows child.

**Conditions** (to confirm before B-225 starts):

1. PowerShell 5.1 DPAPI on the owner's Windows machine, started with a clean `PSModulePath`:
   it works, and costs ≤ ~0.5 s per invocation. CI measured pwsh 7 at ~0.38 s, and a 5.1
   spawn plus a C# compile at ~0.28 s, but never 5.1 DPAPI itself.
2. PowerShell is not blocked or flagged on the owner's corporate image (Constrained Language
   Mode, AppLocker, EDR). The CI runner was `FullLanguage`, which proves nothing about a
   managed image.
3. ~~The `spike/b-112-ci` jobs confirm the expected Linux and Windows behaviour.~~ Done (run
   49006945180). Linux and macOS behaved as expected. On Windows, the 5.1 failure under a pwsh 7
   parent is the new finding behind condition 1.

**If a condition fails:** take B as an **optional** dependency. Pin it exactly, ship
`npm-shrinkwrap.json`, run `npm audit signatures` in CI, set `linux.store: 'secret-service'` so
it never falls back to keyutils silently, and keep the explicit `.env` fallback.

**Out of scope, but it shapes B-801 (session reuse):** a ServiceNow cookie set does not fit
any of these:
- `security -i` (~1.5 KB);
- a Credential Manager blob (2560 B);
- the native module on Windows (refuses ≥ 2560 B);
- `secret-tool` (truncates at 8192 B). Whichever option wins, store
sessions as a file encrypted with a key kept in the store (on Windows, a DPAPI blob), not as a
keychain entry.

## 6. Still to verify

- [x] `spike/b-112-ci` run 49006945180 on Linux, macOS and Windows runners (§3b). The branch can
      now be deleted, locally and on the remote. Never merge it.
- [ ] Windows PowerShell 5.1 DPAPI with `PSModulePath` removed from the child's environment.
      Does it work, and what does it cost? Check this on CI (re-run the branch with that fix,
      or start the step from `shell: cmd`) and on the owner's machine.
- [ ] On the owner's Windows machine: time A3 on 5.1 from both a `cmd`/5.1 terminal and a
      pwsh 7 terminal. Check the language mode
      (`$ExecutionContext.SessionState.LanguageMode`), and check for EDR alerts on
      `powershell.exe -Command -`.
- [ ] WSL (not covered by CI):
      - `secret-tool` is absent;
      - B falls back silently to keyutils when no Secret Service exists at all;
      - A3 works via `powershell.exe` interop;
      - the `.env` check on `/mnt/c`.
- [ ] macOS:
      - with an ad-hoc-signed Node (Homebrew), does B prompt after an upgrade? Does A1 still not
        prompt?
      - check the error code over SSH or with a locked keychain (the CI keychain was unlocked).

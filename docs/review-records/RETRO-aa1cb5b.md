# RETRO-aa1cb5b — retroactive review record

- **Commit:** `aa1cb5b46c7000e0656efb6d94b71404fa63e5f9` — Refuse a non-http proxy setting instead of misreading it
- **Reviewed patch-id:** `ec0f24ff5649e79488e3adfe091cae39a7b72922` (`git patch-id --stable`)
- **Paths:** `src/http.ts`, `src/cli.ts`, `test/http.test.js`, CHANGELOG (and, by effect, `src/doctor.ts`)
- **Why:** OD-38 (C16) lists this commit among the changes that reached `main` without an
  independent review; the owner's commits are no exception.
- **Reviewer:** an independent code-review agent (its own context, not the session that wrote
  the commit), 2026-12-13; the commit's diff and the code it left on today's `main` (`e15bd74`)
- **Verdict:** changes, round 1: findings that are still live are filed below; nothing needs
  the commit itself to change

| # | Severity | Finding | Today and where it is handled |
|---|---|---|---|
| 1 | medium | An `https://` proxy passes the check, then receives the CONNECT and its Basic credentials in clear text, on port 80 when no port is given; the CHANGELOG and the error text say it is refused. | still live: FIX-001 |
| 2 | medium | Before this commit (f7fb4a8): through a proxy, an instance addressed by IP has its certificate checked against the proxy's host name, so a proxy with a valid certificate for its own name receives the sign-in. | still live: FIX-001 |
| 3 | low | `doctor --online` still signs in through a proxy setting that `run` and `probe` refuse. | still live: FIX-001 |
| 4 | low | A `%` in the proxy's credentials or an IPv6 literal passes the check and then breaks the transport with a misleading error. | still live: FIX-001 |
| 5 | low | The check ignores NO_PROXY, so it refuses runs that would never use the proxy (a regression). | still live: FIX-001 |

**Checked and fine:** `socks4`, `socks5`, `socks5h`, `ftp`, `wss`, garbage and malformed values are refused with exit 64 and `failure: "config"` before any request; proxy credentials reach no output, hint, error or history; empty values count as unset; NO_PROXY matching needs a dot boundary and compares ports; for named hosts the instance password never travels in clear text; both new tests fail on a revert.

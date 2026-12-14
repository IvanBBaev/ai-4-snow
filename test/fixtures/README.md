# Platform fixtures

Recorded answers of an instance, replayed offline by `test/support/replay.mjs`.
Everything under `test/fixtures/` is scanned by the fixture guard
(`test/fixtures-guard.test.js`) and the identifier gate (`test/identifier-gate.test.js`) on
every `npm test`.

## Where fixtures come from

- **Recorded** fixtures come from a personal developer instance (PDI) only, and only for the
  families the owner approved (R-27, OD-06). The validation instance and any customer or
  vendor instance are never recorded. They live under `platform/<family>/<build-short>/<scenario>/`.
- **Synthetic** fixtures are hand-written and live under `synthetic/<scenario>/` only. Their
  `scenario.json` says `"synthetic": true`. They stand in until real recordings exist (B-114) and
  are never used to fill the case matrix of a family.

A test checks that `"synthetic"` matches the folder.

The live tier's dry-run stand-ins (same format, also guarded) live in `test/live/fixtures/`; see
[test/live/README.md](../live/README.md).

## Knowledge fixtures

`kb-acme-dev/` and `kb-acme-prod/` each hold one synthetic `extracted.json` (the `info`,
`warnings` and `datasets` that `discover` would extract) for the two-instance isolation tests
(`test/isolation.test.js`, KNW-23). They differ only by the field `x_acme_wo_order.u_vendor_ref`,
which exists on acme-dev alone; a test checks this. They hold no host: the tests pair them with
the profiles `acme-dev` / `acme-prod`. `knowledgeFixture(name)` in `test/support/knowledge.mjs`
loads one and tops it up with filler tables so that `writeKnowledge()` accepts it.

`kb-acme-ds/` is a synthetic domain-separated instance (B-611, `test/domains.test.js`): domains
TOP → ACME → ACME Beta, a business rule overridden in two sub-domains, one that exists in ACME
only, and an overridden client script and UI action. Its process rows end with the domain columns
(`sys_domain`, `sys_overrides`, `sys_domain_path`) as a domain-separated discover reads them.

## Old layouts

`old-layouts/data/` is a synthetic data folder as versions before B-025 left it: a history file
named by profile whose fingerprint is a bare per-profile HMAC, a knowledge folder named by profile,
and a story folder with no `story.key`; its host is the sanitizer's placeholder. `test/keys.test.js` reads it through the CLI: every entry
reads, and its fingerprint compares as unknown with the new `<keyId>:<hex>` ones.

## Format

A scenario is a folder holding an ordered list of exchanges plus `scenario.json`.

- One JSON file per exchange, replayed in file-name order (`01-login.json`, `02-form.json`, …):

  ```json
  {
    "request": { "method": "POST", "path": "/login.do", "form": { "user_name": "fixture.user" } },
    "response": { "status": 302, "headers": { "location": "/welcome.do" }, "body": "" }
  }
  ```

  - `request.method`: `GET` or `POST`. `request.path`: the absolute path, without a query.
  - `request.form` (optional): the posted fields. The replay checks every listed field. Fields
    the CLI sends on top of them are allowed. The values of `script` and `user_password` change
    per run, so only their presence is checked.
  - `response.headers`: lower-case names. A value is a string or an array of strings (use an
    array for repeated `set-cookie`). Only `content-type`, `location`, `set-cookie` and
    `x-is-logged-in` are kept by the sanitizer.
  - `response.body`: the exact body as a JSON string. Because CR, LF, NBSP and the like are
    escaped inside JSON strings, line-ending conversion cannot change them.
  - An optional `note` string is allowed. Any other key is rejected.
- `scenario.json`:

  ```json
  {
    "synthetic": false,
    "description": "What the scenario shows",
    "family": "zurich",
    "buildTag": "glide-zurich-…",
    "recordedAt": "2026-01-01",
    "sanitizerVersion": 1,
    "run": { "argv": ["run", "--no-history"], "stdin": "return 1;" },
    "expect": { "exit": 0, "json": { "ok": true, "result": 1 } }
  }
  ```

  `test/replay.test.js` replays every scenario: it runs `run.argv` (plus `-i fixture`, an
  instance whose host and user are the placeholders below) with `run.stdin`. It then checks that
  every exchange was used in order, that the exit code is `expect.exit`, and that each key of
  `expect.json` matches the output. A changed fixture fails until its `expect` block is reviewed.

Using the harness in a test:

```js
import { loadScenario, replayFetch } from "./support/replay.mjs";

const replay = replayFetch(loadScenario(dir)); // or replayFetch([exchange, ...])
await runCli([...], { fetchImpl: replay.fetchImpl });
replay.assertComplete(); // throws on an out-of-order, unexpected or unused exchange
```

## Recording and sanitizing

1. Record only on the PDI, under the live-tier rules, into a folder **outside** the repository
   (`AI4SNOW_RECORD_DIR` with `npm run test:live`; the recording is already sanitized, see
   [test/live/README.md](../live/README.md)).
2. Sanitize:

   ```sh
   node scripts/sanitize-fixture.mjs <raw-scenario-dir> --out test/fixtures/platform/<family>/<build>/<scenario>
   ```

   Pass `--host <host>` for a custom instance domain and `--user <name>` for any other user name
   that appears in the pages. The sanitizer is deterministic (`--salt` changes the sys_id
   hashes). It applies these placeholders:

   | What | Becomes |
   |---|---|
   | instance host / instance name | `example.service-now.com` / `example` |
   | user name, display name | `fixture.user`, `Fixture User` |
   | email addresses outside `example.com` | `fixture@example.com` |
   | user and session sys_ids | a stable salted hash (same id → same replacement) |
   | `sysparm_ck` / `g_ck` values | `FIXTURE_CSRF_TOKEN` |
   | cookie values (all `set-cookie`, and session cookies in bodies) | `FIXTURE_COOKIE` |
   | `user_password` and other password fields | `FIXTURE_PASSWORD` |
   | IPv4 addresses | `192.0.2.1` |
   | other response headers, all request headers | dropped |

   The build tag is kept, because it is the point of the fixture. The summary lists each
   category with its count and location, and never prints the original values.
3. Read the sanitized files and the summary, then run `npm test` (the guard runs there), then
   commit.

## The guard

`test/fixtures-guard.test.js` fails when any file under `test/fixtures/` contains:

- an instance host other than `example.service-now.com` (also with escaped dots, as a regular
  expression or a JSON pattern writes it), or a URL host outside `example.com`
  (XHTML namespaces on `www.w3.org` are allowed);
- a session cookie value (`JSESSIONID`, `glide_session_store`, `glide_user_route`, BIG-IP pool
  cookies, …) or a `sysparm_ck` / `g_ck` token that is not the placeholder;
- a password value that is not the placeholder;
- an email address outside `example.com`;
- an entry of the identifier gate's hashed deny-list, when `AI4SNOW_DENYLIST` names one: the
  same list and matcher as `scripts/identifier-gate.mjs` (B-504), kept outside the repository,
  so an entry is found in any case, inside longer words and behind escapes. Put the names you
  must never commit there, such as employer or instance names
  ([CONTRIBUTING → Identifier gate](../../CONTRIBUTING.md#identifier-gate)). A finding names the
  entry number, never the text; no excerpt of a text that holds an entry is shown, and file
  names are printed as the identifier gate prints paths (a segment with an entry is `<withheld>`);
- a file larger than 2 MB.

The plain `test/fixtures/.deny-list` of earlier versions is retired: the guard reports it as a
finding and never reads it. Hash it into the list outside the repository, then delete it.

The identifier gate also covers every fixture, with the host patterns of
`scripts/identifier-patterns.json`.

Script answers store the wrapper markers as `@@A4S:{{NONCE}}:R@@` / `@@A4S:{{NONCE}}:E@@` (also
the meta marker `M` and result chunks such as `R#2/4`): the
sanitizer replaces the recording's random per-run nonce with `{{NONCE}}`, and the replay
harness substitutes the nonce of the script the CLI posts, so recorded answers stay valid.

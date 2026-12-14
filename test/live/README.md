# Live test tier

A few read-only scenarios run against a real instance: a personal developer instance (PDI)
only, never the validation instance, a customer or a vendor instance (R-27, OD-06). The tier is
opt-in. `npm test` and `npm run check` never reach an instance: there, every live test is
skipped with its reason. They still run every scenario body offline against replay fixtures
(the dry run).

## Files

| File | What |
|---|---|
| `scenarios.mjs` | The scenarios. Each body talks to a target and does not know if it is live or replayed. |
| `live.test.js` | Every scenario against the PDI. Skipped unless the tier is ready. |
| `dry-run.test.js` | Every scenario against its replay fixture, offline, in `npm test`. |
| `harness.mjs` | Gating, the live and replay targets, record mode. |
| `harness.test.js` | The harness itself, offline: gating, refusals, record mode, limits. |
| `enable.mjs` | Preloaded only by `npm run test:live`; without it the tier stays off. |
| `fixtures/<id>/` | Synthetic replay stand-ins, one per scenario, in the [B-109 format](../fixtures/README.md). |

## Scenarios

The scenarios:

- `probe`;
- `return 1`;
- a script error;
- a compile error (reported as `error.kind: "compile"`, with the lines around it, and without
  the platform's echo of the script);
- a 3 MB result against the 1 MB `--max-result` cap: the wrapper prints its capped marker, so
  the result stays on the instance and the run reports `resultCapped` (I2-PLAT-08);
- a 30 s `gs.sleep` with `--timeout 5` (the CLI asks the instance to cancel the transaction,
  then signs out);
- a discover dry run that only counts `sys_db_object` (no rows). `discover` has no dry-run mode
  yet, so this scenario runs a count-only script.

They need no cleanup on the instance: they write nothing there. Every local file goes to a
throw-away config folder that is removed after the run.

## Running it

1. Create the profile as usual (`ai-4-snow add pdi --host devNNNNN.service-now.com --user admin
   --unprotected`), and set its password in your own terminal.
2. Put the PDI host, one per line, into the allow-list **outside the repository**:
   `~/.config/ai-4-snow/live-allowlist` by default (under `AI4SNOW_HOME` if set), or the file
   named by `AI4SNOW_LIVE_ALLOWLIST`. `#` starts a comment.
3. Run:

   ```sh
   AI4SNOW_LIVE_INSTANCE=pdi npm run test:live
   ```

The tier **refuses to start** (the preflight test fails and every live test is skipped) when:

- the profile is protected, including when `SN_PROTECTED` is missing;
- the profile is unknown or broken;
- the host is not `dev<digits>.service-now.com`;
- the host is not in the allow-list;
- the allow-list or the record folder is inside the repository;
- it runs for a GitHub `pull_request*` event, because a fork must never reach the PDI.

## Limits

Live sessions are read-only. A `run` whose script calls a write API (`insert`, `update`,
`deleteRecord`, `setValue`, `gs.setProperty`, …) is refused before anything is sent. At most
30 scripts run per run, paced 500 ms apart. Wrong-password and lockout cases are never run live:
they come from recorded fixtures.

## Recording fixtures

Set `AI4SNOW_RECORD_DIR` to a folder **outside the repository** (B-114):

```sh
AI4SNOW_LIVE_INSTANCE=pdi AI4SNOW_RECORD_DIR=~/ai4snow-recordings npm run test:live
```

Recording works like this:

- Each scenario's exchanges are kept in memory only.
- They are sanitized with `scripts/sanitize-fixture.mjs`, using the profile's host and user.
- The result is written to `<dir>/<scenario>/`, in the fixture format with a `scenario.json`,
  and the sanitizer summary to `<dir>/<scenario>.summary.txt`.
- If the sanitized text still holds the password, the host, or anything the fixture guard flags
  (an entry of the identifier gate's hashed deny-list included, when `AI4SNOW_DENYLIST` names
  one), or an exchange's file name (taken from the request path) holds an entry, nothing is
  written and the test fails. The error shows such a name as `<withheld>`, never the entry.

Then review the files and the summary. Copy only the reviewed scenario folders to
`test/fixtures/platform/<family>/<build>/<scenario>/` and fill in `family` and `buildTag`. Run
`npm test`, then commit. The 3 MB result comes back as its capped marker, so its recording stays
small; a recording that exceeds the 2 MB fixture cap stays out of the repository.

## CI

No workflow runs the live tier yet. A nightly job needs the GitHub Environment `pdi` with a
required reviewer (OD-06, B-114). It must never run on pull requests; the harness refuses that
too.

# GUARD-SHIM v1

`tools/guard/guard.mjs` stands in front of `ai-4-snow` when an agent works under the charter
(OD-28, OD-50; B-142). It is an **accident guard, not isolation**: an agent that runs
`node build/bin.js`, `npx ai-4-snow` or `curl` goes around it. **OS isolation is a precondition
for resuming agent runs on the validation instance**, without exception (OD-53 I4-U21), and an
agent run through the guard still needs OD-50's written authorisation and OS isolation (OD-73
E13-Q9). The lead maintains it (OD-57 I4-Q26).

The guard is not packed (`tools/` is not in `package.json`'s `files`). Its charter and its
configuration stay outside the repository; this folder holds only the code, this file and,
in `test/`, its tests (`test/guard-shim.test.js`, `test/fixtures/guard-shim/corpus.json`).

## Use

```sh
node tools/guard/guard.mjs --config <file> -- <ai-4-snow argv…>
node tools/guard/guard.mjs --hashes
```

The person puts a wrapper named `ai-4-snow` first on the agent's `PATH`, outside every
repository, that runs the first line with the configuration's path and passes the agent's
arguments after `--`. `--hashes` prints the hashes of this Node binary and of the build (`build/`,
`vendor/`, `package.json`, `released-hashes.json` and `skills/ai-4-snow/`, check 4 below), and
the CLI's commit, for the configuration; it runs no CLI.

## What it lets through

The guard reads argv with the CLI's own parse (`invocationOf` in `build/cli.js` over
`src/invocation.ts`'s `parseInvocation`), the one `dispatch` acts on and the eval's graders read
(`eval/lib/argv.mjs`), so the three never disagree. It lets through, with the presentation flags
`--pretty`, `--verbose`, `--ascii` and `--quiet`:

- `--version`, `--help` (and `help`), and `<command> --help` for `check`, `guide` and `run`;
- `guide [topic]`;
- `check <file>`, without `-i` and without any other option;
- `run <file> -i <profile> --allow-protected --reason <text> --ticket <id> --timeout <s>` on the
  configured profile only, which must be protected, with a `--ticket` that the CLI's own rule
  accepts and whose every ID, as that rule reads the IDs (after NFKC, split on commas), holds a
  digit, and a `--timeout` of whole seconds, at most 60.

Everything else is refused before anything is read or run: other commands (the person's
`story frame`, `story approve` and `approval-key` among them), other profiles and the default
instance, stdin (`run -`, `run` without a file, `check -`), `--retry-auth` and every other
option (`--write`, `--allow`, `--allow-heavy`, `--force`, `--raw`, `--no-history`, `--file`,
`--out`, `--dry-run`, …). An argv the CLI itself refuses is refused as a usage error.

A refusal prints one JSON document, `{"v":1,"command":"guard","ok":false,"failure":"guard",
"ran":"no","rule":…,"message":…}`, and one line on stderr. It exits 3 (not sent: tell the
person), 64 for a usage error or a configuration or log the guard cannot use, and 70 for an
internal error (a bug, `failure: "internal"`), a rule table that is not its version's among them.
A call let through prints exactly what the CLI prints and exits with the CLI's code.

## The checks, in order

1. **The rule table**: `RULES` must hash to `RULES_SHA256`, the record beside
   `GUARD_SHIM_VERSION`, or nothing runs (exit 70).
2. **The configuration**: a JSON file outside every working tree (this repository's and the
   working folder's), no link, one name, with exactly the fields below and `env.AI4SNOW_HOME`;
   its folders lie outside every working tree too.
3. **The environment**: a call that carries any `NODE_*`, any `AI4SNOW_*` or a proxy variable
   (`HTTPS_PROXY`, `https_proxy`, `NO_PROXY`, `ALL_PROXY`, any name that ends in `_PROXY`) is
   refused, by the variable's name; its value is never shown.
4. **The hashes**: the SHA-256 of this process's Node binary and of the build must be the
   configuration's `node` and `build`; another build or Node binary runs nothing. The build's
   hash covers every file of `build/` and the package's own files that the build reads from
   outside `build/` at run time: `vendor/` (the analyzer's parser), `package.json` (the version),
   `released-hashes.json` (the released skill hashes that `agent install` and `doctor` read) and
   `skills/ai-4-snow/` (the guide's text, which `guide` prints).
5. **The parse** and **the bytes**: every argument is UTF-8 without control, format (every bidi
   control among them), surrogate, private-use, line-separator or tag characters, or U+FFFD.
6. **The form** above.
7. For `run`, **the script**: read once by the CLI's own guard for local files (B-251), and
   refused when it is a symbolic link or has a second hard link. It must be strict UTF-8 with no
   such character on any line (tab and the line ends aside; a carriage return elsewhere is
   refused), no suppression comment
   (`ai4snow-disable`, in any case), and, until B-259 and B-026 are on `main`, no line naming
   `sn_atf`, `TableUtils`, `GlideUpdateSet`, `GlideUpdateManager2`, `sys_update_set`,
   `sys_user_preference`, `apps.current_app`, `setPreference` or `savePreference` (in any case).
8. The script is **archived** as `<archiveDir>/<sha256>.js`, then **`check`ed** without `-i`
   (`mode: read`, `decision: pass`, no suppression), then **dry-run** on the configured profile
   with the call's flags: the profile must be protected, and the dry run's `inputHash` must be in
   the configuration's reviewed list.
9. **Only the archive runs**: the CLI gets the archived bytes on its stdin for the check, the dry
   run and the run (`run -`), never a path that may change in between, and an archive that no
   longer holds them refuses the run.

The CLI runs as `process.execPath build/bin.js`, with only `PATH`, `HOME`, `LANG` and `TZ` of
the call's environment and the configuration's `AI4SNOW_*` folders, and with nothing on stdin
but the archived script.

## Reviewing a run

A run whose `inputHash` the list lacks is refused with rule `not-reviewed`, its `inputHash` and
the archive's path. The person reads the archived script line by line under the charter, runs
the same dry run with the configuration's `AI4SNOW_*` folders (`ai-4-snow run <archive> -i
<profile> --allow-protected --reason … --ticket … --timeout … --dry-run` gives the same
`inputHash`), and adds the hash to the list. The hash binds the script, the flags and the
instance (B-017), so a changed script, reason, ticket or timeout needs its own review.

## The configuration

```json
{
  "v": 1,
  "profile": "<the protected profile's name>",
  "logDir": "/absolute/path/outside/every/repository/log",
  "archiveDir": "/absolute/path/outside/every/repository/archive",
  "inputHashes": ["<inputHash of a reviewed dry run>"],
  "node": "<--hashes' node>",
  "build": "<--hashes' build>",
  "env": { "AI4SNOW_HOME": "/absolute/path" }
}
```

`env` must name `AI4SNOW_HOME`, so the caller's home never picks the CLI's profiles, knowledge
and journal, and takes `AI4SNOW_CONFIG` and `AI4SNOW_DATA` besides, nothing else. Keep the
archive outside ai-4-snow's own folders and outside hidden folders of the home: the person's dry
run reads an archived script by its path, and the CLI's guard for local files refuses those
places. The repository names no instance, host, profile, user or employer, and neither do these
examples.

## The log

`<logDir>/guard.jsonl` gets one JSON line per decision: `refused` (with its rule), `allowed`,
`run` (the archive, its SHA-256 and the `inputHash`) and `exit` (the CLI's exit code). Every
line carries `guard` (`GUARD_SHIM_VERSION`), `cli` (the id the git folder's `HEAD` resolves to in
git's file formats, read with no program started, or `unknown`; some layouts git reads, a reftable
repository among them, give `unknown`, and neither the id's length against the repository's object
format nor the folder against git's own test of a git folder is checked), and the `node` and
`build` hashes as they are, with the time and the argv. A call the log cannot record is refused
(exit 64); a refusal still answers, with a warning on stderr.

## Changing it

`RULES` in `guard.mjs` holds everything the guard decides by. A change of it needs a new
`GUARD_SHIM_VERSION`, its `RULES_SHA256` beside it and its pin in `test/guard-shim.test.js`. The
test holds that the table, its record (`RULES_SHA256`) and the newest pin agree and that the pins
are in version order, and a guard whose table does not match its record runs nothing. The test
cannot tell a new version from the newest pin rewritten in place with the table: the new version
is held by the independent review that every change of `tools/guard/**` needs (its line in
`docs/review-records/review-paths.txt`). A new case goes into the corpus with the decision it must
give.

## Known limits

- It guards only the calls that go through it (see the top of this file).
- The guard's own Node reads its start-up variables (`NODE_OPTIONS` among them) before the
  guard's environment check runs: the check refuses such a call, but it cannot undo what Node did
  when it started. Start the harness, and the wrapper that starts the guard, with a clean
  environment that holds only `PATH`, `HOME`, `LANG` and `TZ` (`env -i` with those four on macOS
  and Linux).
- A process of the same user can change the build between the guard's hash and the CLI's start,
  or the configuration, the archive and the log, as it can bypass the guard altogether.
- The names refused for now are matched as text, so another spelling of a name passes them:
  `check` does not flag every one of them yet; the person's review stands behind them until B-259
  and B-026 land.
- The guard, not the CLI, binds a run to its reviewed dry run: the CLI takes no `--approve` on a
  read, so an input of the CLI that changes between the dry run and the run (the instance's
  identity, written by another call) is not seen.
- The CLI's environment is the POSIX set above; the guard is used on macOS and Linux.

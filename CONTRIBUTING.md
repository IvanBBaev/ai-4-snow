# Contributing to ai-4-snow

This file covers how the project is built, tested and changed. Releases are in
[docs/RELEASING.md](docs/RELEASING.md); binding decisions are in
[docs/DECISIONS.md](docs/DECISIONS.md).

Contributions are under the MIT licence ([LICENSE](LICENSE); OD-03). An outside contribution
needs a [DCO 1.1](https://developercertificate.org/) sign-off by a person (`git commit -s`): an
agent never signs off, and the person who submits agent-assisted work signs off for it.

## Never put instance data in issues, pull requests or commits

ai-4-snow runs with admin rights on real instances. Before you post or commit anything, remove:

- passwords, session cookies, `sysparm_ck`/`g_ck` tokens and `.env` profile files;
- instance hosts and names, user names, email addresses and sys_ids from a real instance;
- script results, history entries, knowledge files and spill files from a real instance;
- the name of an employer or a customer, and their scope prefixes. Use "the validation
  instance", `example.service-now.com` and `x_acme_*` placeholders instead.

Report security problems privately as described in [SECURITY.md](SECURITY.md), never in a
public issue.

A bug report needs the `ai-4-snow --version` output, the OS, the shell, the Node version, the
agent (if any), the command and the JSON document with its values replaced by placeholders.
Never the credentials. When a value is needed to reproduce a bug, reproduce it on a personal
developer instance (PDI) instead.

## Setup

- Node.js 22.13 or later (`engines` in `package.json`; CI runs 22.13.0, 22.x, 24.x and 26.x; OD-25).
- npm 10 (`packageManager` in `package.json`).

```sh
npm ci
npm run check
```

`.npmrc` sets `ignore-scripts=true`, so installs never run package scripts. There are no
runtime dependencies; the parser (acorn) is vendored under `vendor/acorn/` and refreshed with
`node scripts/vendor-acorn.mjs` after bumping the pinned dev dependency.

## Scripts

| Command | What it does |
|---|---|
| `npm run check` | Typecheck, lint, format check, then build and every offline test with line coverage (`npm run test:coverage`). **The gate**: it must be green before every commit. |
| `npm run lint` | ESLint: no unused variables (prefix `_` for an intended one), no floating promises in `src/`, no `console` in `src/` outside `output.ts`. |
| `npm run format` | Prettier over the TypeScript/JavaScript sources only (`npm run format:check` checks). Golden files, fixtures, the analyzer corpus and `vendor/` are never formatted (`.prettierignore`). |
| `npm run test:coverage` | `scripts/coverage.mjs`: the offline tests under Node's V8 coverage, failing below 80 % lines over `src/` or 90 % for `protocol.ts`, `page.ts`, `runner.ts` and `config.ts`; the lcov report is in `coverage/`. Wall-clock budgets in tests are relaxed under coverage (`test/support/timing.mjs`). |
| `npm test` | `npm run test:unit`, then `npm run test:perf`. |
| `npm run test:unit` | Build, then `node --test` over `test/**/*.test.js` with `test/support/no-network.mjs` preloaded: any request a test did not fake fails, every `AI4SNOW_*`/`XDG_*` variable (except the [identifier gate](#identifier-gate)'s `AI4SNOW_DENYLIST` and `AI4SNOW_DENYLIST_REQUIRED`), `LOCALAPPDATA` and `APPDATA` are removed and `HOME` is a temporary folder (B-256), and a test that hangs fails after 3 minutes. CI's `test` legs run it ([CI](#ci)). |
| `npm run test:perf` | The budget tests (`test/**/*.perf.js`: the analyzer's cold start, the discover memory peak), one file at a time after the main suite, so other test files do not compete for the machine while they are measured. Part of `npm test` and `npm run check`; CI runs them in the nightly run and the `full` tier only. |
| `npm run golden:update` | Rewrite `test/golden/` from the current build after an intended change to a script posted to the instance. Review the diff: every changed byte is sent to the instance. It also rewrites the analyzer's golden `check` outputs (`test/analyzer/golden/*.json`). |
| `npm run analyzer:mutate` | The analyzer's mutation recall: renames, aliases, computed members, hoisted strings and wrappers applied to the positive fixtures, plus writes injected into the negative corpus; prints recall per block rule and operator (`-- --json` for JSON) and exits 1 when a block rule is below 98 %. `npm run check` enforces the same gate (`test/analyzer/mutation.test.js`). |
| `node scripts/backlog.mjs <command>` | The backlog status files in `docs/backlog/` and the generated ROADMAP table: `ready`, `claim`, `release`, `status`, `done`, `table --write`, `check` (see [Working on a backlog item](#working-on-a-backlog-item)). The `check` also runs in `npm test` (`test/backlog.test.js`). |
| `node scripts/fact-script.mjs <id>` | A platform fact's script, generated from the shipped code, with its sha256 (`check`'s `scriptHash`), its oracle and its control; `--script` prints the script alone, `--list` the entries. Contacts nothing; needs a build (see [Platform facts](#platform-facts)). |
| `npm run test:live` | The opt-in live tier against a PDI (see [Test tiers](#test-tiers)). Never part of `check`. |
| `npm run pack:smoke` | Pack the tarball, install it into a temporary prefix and run the installed shim in every shell found on this machine, with an empty `AI4SNOW_HOME`. Contacts no instance. |
| `npm run bench` | Knowledge timings on a seeded synthetic snapshot (`scripts/gen-snapshot.mjs`, under the git-ignored `.bench/`), printed as JSON. Not part of `check`; it always exits 0. |
| `npm run eval` | The agent-eval harness ([eval/README.md](eval/README.md)): replay the scripted transcripts; `npm run eval -- tasks` is the dry run of the tasks T1–T20 and T27 with scripted fake agents, `--agent claude\|codex\|copilot\|manual` runs a real agent against mock instances. Not part of `check` (its self-tests are, in `test/eval/`). |

## CI

`.github/workflows/ci.yml` runs on pushes to `main` and to work branches (`wp/**`), on pull
requests and on manual dispatch, with read-only permissions. It is tiered (B-128; OD-38 C15,
refined by OD-57, I4-U15): a push runs the legs its changed paths need. An item merges
into `main` only once its exact SHA has a green **`gate`** from its pushed `wp/<id>` branch
(OD-26, OD-38). A
newer push to a work branch cancels its older run, while every push to `main` runs to the end:
each SHA on `main` has its own concurrency group, because a shared group keeps only one pending
run and cancels the one before it (U19).

The jobs:

- **`plan`** (`scripts/ci-tier.mjs`) diffs the push against a base and sorts the changed paths
  with the globs of `scripts/ci-paths.json`. The base is the newest ancestor on the branch (first
  parents, at most 50) whose `gate` passed, else the merge base with `origin/main`; for a pull
  request, the merge base with its base branch. When the check runs cannot be read, the base is
  the merge base: more testing, never less. The run's summary shows the tier, the base and why.
  A claim push (B-118) skips the plan, and with it every job.
- **`check`**, on every tier: Linux with Node 22.13.0 (the floor) and every commit and ref.
  `npm ci --ignore-scripts`, then `typecheck`, `lint`, `format:check` and `test:coverage` as
  separate steps, the identifier gate's history range on the push of a branch other than `main`,
  and `npm audit signatures`.
- **`test`**: `npm run test:unit` on the legs the plan picks (no perf tests).
- **`pack-smoke`**, after `check`: `npm run pack:smoke` with Node 24.x in bash, zsh (macOS),
  PowerShell 7, Windows PowerShell 5.1 and cmd.exe, on the OSes the plan picks.
- **`gate`** passes only if `plan` passed and every other job passed or was left out by the plan:
  a job the plan wanted that did not run, for example a pack smoke after a failed `check`, fails
  it. It is the one check to read (B-119) and to require on `main`.

| Tier | When | Legs | Cost per push (private repository) |
|---|---|---|---|
| `docs` | Every changed path is documentation: `docs/**` or Markdown outside `skills/**`. `skills/**`, `src/**` (the recipes and help texts) and `schemas/**` never count. | `check` | about $0.01–0.03 |
| `branch` | Anything else. | `check`; `test` on Linux 26.x and Windows 24.x | about $0.15–0.3 |
| + platform | A path on the `platform` list: code that depends on the OS or the file system, the test support, the package and build files, and CI itself. | `test` also on Windows 22.13.0 and macOS 24.x | about +$0.5 |
| + packaging | A path on the `packaging` list: what npm packs and how the installed CLI starts, and CI itself. | `pack-smoke` on Linux and Windows | about +$0.05 |
| `full` | A dispatch with `tier: full`. | `check` and `test` on Linux, macOS and Windows with Node 22.13.0, 22.x, 24.x and 26.x, each running `npm run check` with the perf tests; every pack smoke | about $1.1–2.6 |

A dispatch (Actions → CI → Run workflow) takes a `tier`: `auto`, `branch` or `full`. It only ever
raises the tier the paths need, so a dispatch never leaves a green `gate` on a SHA that was
tested less. Review paths (B-120) do not change the matrix. Every `src/**/*.ts` that names
`process.platform`, `win32`, `icacls`, `symlink`, `chmod`, `LOCALAPPDATA` or `XDG_` must be on
the platform list (`test/ci-tier.test.js`).

**On `main`**, one job runs: `audit` (`scripts/ci-audit.mjs`) checks that the pushed tip, the
head of the fast-forward, has a `gate` check run from GitHub Actions that completed with success.
Then nothing else runs: a SHA that passed on its branch is not tested again, and the commits under
the tip need no run of their own. A tip without one fails the audit, so `main` turns red, and the
plan tests that tip with the branch tier. `gate` never runs on a push to `main`, so `main` stays
red until a branch with a green `gate` lands.

**Nightly.** `.github/workflows/nightly.yml` runs at 03:17 UTC on `main`'s tip: `npm run check`
(with the perf tests) and `npm audit signatures` on Linux, macOS and Windows with Node 22.13.0,
22.x, 24.x and 26.x, every pack-smoke shell, and the identifier gate's full history scan. A
scheduled run skips when a nightly run already passed on the same SHA less than 7 days ago: its
skip check alone may read the workflow runs (`actions: read`). The macOS legs run two at a time,
as GitHub's hosted macOS runners run short at times. If GitHub never assigned a runner to a job,
the next scheduled run tests the same SHA again. **Before a release**, dispatch it
on `main` (Actions → Nightly → Run workflow) once the release commit is `main`'s tip, and wait for
it to pass ([docs/RELEASING.md](docs/RELEASING.md)).

**Budget.** The owner sets the monthly spending limit for Actions in the account's billing
settings: proposed $50; DEL proposes $150 for the month of the story wave, then $50 again. While
the repository is public, the standard runners cost nothing.

When the repository secret `AI4SNOW_DENYLIST` is set, every job that runs the tests first writes
it to a file in the runner's temp folder and exports that path as `AI4SNOW_DENYLIST`; the tests
get the repository variable `AI4SNOW_DENYLIST_REQUIRED` ([Identifier gate](#identifier-gate)).
Only `plan` and `audit` may read check runs (`checks: read`). Every action is pinned to a full
commit SHA with its version in a comment, and no workflow runs on `pull_request_target`,
`workflow_run` or `issue_comment` (`test/repo-hygiene.test.js` checks all three). Dependabot
proposes npm and action updates weekly. `.gitattributes` keeps LF line endings on every checkout
(CRLF for `.cmd` files).

## Test tiers

Put each test in the lowest tier that can express it. Tests are plain JavaScript on `node:test`
and import the compiled modules from `build/`: `npm run test:unit` builds first, so run
`npm run build` before a single `node --test <file>`. `test/pack.test.js` skips itself outside
npm; run it through `npm test`.

| Tier | Where | What |
|---|---|---|
| Unit | `test/*.test.js`, `test/analyzer/` | One module at a time, offline. |
| Analyzer quality gates | `test/analyzer/fixtures.test.js`, `cold-start.perf.js`, `mutation.test.js` | Rule fixtures (`test/analyzer/fixtures/<RULE>/{pos-*,neg-*}.js` with inline `// expect: RULE@+1` / `// expect-none`); the negative corpus (own server scripts, `skills/ai-4-snow/SKILL.md` examples, `test/analyzer/corpus/*.js`) with no block and at most 1 warning per 200 lines; 1 000 lines judged cold in < 250 ms and 10 000 in < 1 s; mutation recall ≥ 98 % per block rule. A new read-only example belongs in the corpus; a new rule needs a fixture folder. |
| CLI contract | `test/cli/` | The whole CLI in-process through `main()` (`test/support/cli.mjs`): fake fetch, fake stdin and clock, a fresh `AI4SNOW_HOME`, and every JSON document checked against `schemas/`. Add a test here whenever the stdout or exit-code contract changes. |
| Replay | `test/replay.test.js`, `test/fixtures/` | Recorded or synthetic instance answers replayed offline by `test/support/replay.mjs`. |
| Fake instance | `test/fake-glide.test.js`, `eval/fake-glide/` | Scripts run for real against a fake Glide runtime (ES5 `vm`, `gs`, GlideRecord, GlideAggregate over seeded tables; writes recorded). Answers `POST sys.scripts.do` for fake fetch: [eval/fake-glide/README.md](eval/fake-glide/README.md). |
| Golden | `test/golden/` | Every server-side script the CLI posts must match its golden file byte for byte, attribution trailer included (with `<version>` and `<id>` placeholders), and parse as ES5. Update with `npm run golden:update`. |
| Static guards | `test/es5.test.js`, `test/canary.test.js`, `test/dataset-allowlist.test.js`, `test/repo-hygiene.test.js`, `test/identifier-gate.test.js`, … | ES5 only on the instance, every call that posts a script passes the attribution trailer (`test/cli/attribution.test.js`, type-checked), the password never leaks to any output, discovery reads only allow-listed tables, pinned actions, LF endings, the Node floor, no employer identifier or real instance host in the tree ([Identifier gate](#identifier-gate)). |
| Package | `test/pack.test.js`, `test/pack-files.txt` | The `npm pack` file list must equal `test/pack-files.txt` exactly. Update that list in the same commit as any change to `package.json` `files` or to the set of source files. |
| Live (opt-in) | `test/live/` | Read-only scenarios against a PDI only, run with `npm run test:live`. In `npm test` every live test is skipped, and the scenario bodies run offline against replay stand-ins (the dry run). Setup, refusals and limits: [test/live/README.md](test/live/README.md). |

No test may reach the network: fake `fetch` (`test/support/fake-fetch.mjs`) or replay a fixture.
Write temporary files with `test/support/tmp.mjs`, never into the user's real config folder.

## Fixtures

The format, the sanitizer and the guard are described in
[test/fixtures/README.md](test/fixtures/README.md). The rules:

- Recorded fixtures come from a PDI only (R-27). The validation instance, customer and vendor
  instances are never recorded.
- Record into a folder **outside** the repository (`AI4SNOW_RECORD_DIR` with
  `npm run test:live`), then sanitize with `node scripts/sanitize-fixture.mjs`. It replaces
  hosts, users, emails, sys_ids, CSRF tokens, cookies, passwords and IP addresses with fixed
  placeholders and prints a summary that never shows the original values.
- Read the sanitized files and the summary yourself before you copy them into
  `test/fixtures/platform/<family>/<build>/<scenario>/`.
- Hand-written fixtures go under `test/fixtures/synthetic/` with `"synthetic": true`.
- `test/fixtures-guard.test.js` runs in every `npm test` and fails on real hosts, cookies,
  tokens, passwords, foreign email addresses, entries of the identifier gate's hashed deny-list
  and files over 2 MB. Names that must never be committed go into that list, outside the
  repository ([Identifier gate](#identifier-gate)).

## Platform facts

What the code, the guide and the fake Glide runtime assume about the platform is in
[docs/verification/platform-facts.md](docs/verification/platform-facts.md), one row per fact; its
rules are in [docs/verification/README.md](docs/verification/README.md) (OD-28, OD-39 C17).

- Facts are written into the register by hand, in your own words and in register form, never
  copied from result files: a run's output, a result file and a recording stay outside the
  repository, like any other instance data.
- A finding rests on a script that `node scripts/fact-script.mjs <id>` generates from the
  shipped code, with the oracle and the control the entry fixes before the run, on a PDI of a
  supported family (OD-06, E5-Q3). A hand-written probe never makes a row `observed`.
- A comment in `src/` that says `provisional` names its row (`verify: PF-c-37`); a fact without a
  row says `unobserved` and names the item that observes it (`unobserved: B-138`).
  `test/platform-facts.test.js` checks the register, these markers and the kit.

## Identifier gate

`test/identifier-gate.test.js` runs `scripts/identifier-gate.mjs` in every `npm test` and
`npm run check` (B-504; OD-04, OD-39). It reads the contents and paths of every file git would
commit (`git ls-files --cached --others --exclude-standard`; binary files by path only) and the
output of `scripts/gen-snapshot.mjs` at its smallest scale, with two checks:

- **Hashed deny-list.** The identifiers that must never be committed live in a list **outside
  the repository**, as salted HMAC pairs; the variable `AI4SNOW_DENYLIST` names the file. Text,
  paths and entries are normalised alike (NFKC, lower case, each run of characters outside
  `[a-z0-9]` as one space), and every window of each listed length is checked: an entry is found
  inside a longer word, a file name or a CamelCase name, in any case, with any punctuation or
  line break between its words, and behind JSON, HTML or URL escapes. Every suffix of a host's
  labels and every single label is also looked up as an exact token. Without `AI4SNOW_DENYLIST`
  this part is skipped with one notice; `AI4SNOW_DENYLIST_REQUIRED=true` makes a missing list
  fail. The test preload keeps both variables (B-256).
- **Host patterns.** Every `*.service-now.com`, `*.servicenow.com` and
  `*.servicenowservices.com` host, also with escaped dots (`dev1\.service-now\.com` in a
  regular expression or a JSON pattern), must be allow-listed in `scripts/identifier-patterns.json`:
  placeholders (`example*`, `acme*`, `dev00000`, …), public ServiceNow web hosts and the tests'
  synthetic hosts, each in the group that gives its reason. Use `example.service-now.com` in new
  text. The hits of the tree as it was when the gate arrived are accepted by path and line hash
  in `scripts/identifier-baseline.json`. The baseline only shrinks (B-509 empties it): an edited
  line is a new hit, and an entry that matches no hit fails until it is removed.

A hit prints the file, the line and the entry number or rule, never the matched text; a path
segment that holds a hit is printed as `<withheld>`. Export `AI4SNOW_DENYLIST` in your shell
profile to have every `npm test` check the list. On its own, after a build:

```sh
npm run build
AI4SNOW_DENYLIST=~/.ai4snow-denylist.txt node scripts/identifier-gate.mjs
```

The windows run in every test (about a second): stricter than OD-39's tiers, which leave them to
pre-push and nightly runs for cost. The history has two modes:

```sh
node scripts/identifier-gate.mjs --history --range refs/remotes/origin/main..HEAD   # this branch
node scripts/identifier-gate.mjs --history                                          # everything
```

- **The range** checks the messages and notes of the commits in the range and the current
  branch's name. `npm test` runs it for `refs/remotes/origin/main..HEAD` wherever the checkout
  is a git work tree, HEAD has a commit and that ref resolves (the full name, which a tag or
  branch called `origin/main` cannot shadow); CI's `check` job runs it on every push of a branch
  other than `main`. A hit fails like a tree hit, and a range accepts no baseline entry: reword
  the commit (`git commit --amend`, `git rebase -i`), edit its note or rename the branch before
  you push.
- **The full scan**, the slower tier and never part of `npm test`, checks every commit message
  reachable from any ref with the notes attached to it (`git log --all --notes='*'`) and every
  ref (`git for-each-ref`: its name, and an annotated tag's message); it refuses a shallow
  clone. The nightly run (`nightly.yml`) runs it on `main`: every branch, tag, note and
  pull-request ref on the remote (the step fetches notes and pull-request heads first). Locally
  it sees the local refs and the remote-tracking refs fetched so far. A commit reachable only
  from pull-request refs (`refs/remotes/pull/*`) gives a warning with its short sha, not a
  failure: anyone can open a pull request, from a fork or long closed, and nobody here can
  delete its ref.

A history hit names the commit's short sha (with `(note)` for its note), the ref's position in
`git for-each-ref` output or `branch`, never the text. Commit messages that cannot change any
more (those on `main` from before the scrub) are accepted by full sha in the baseline's
`commits`, by the full scan only, until B-505 publishes a fresh history: FIX-038 committed the
output of `--history --print-baseline` (JSON entries, full shas only), run under the owner's
list. A note is never accepted, since it can be added or edited without changing the
sha: edit or remove it (`git notes edit`, `git notes remove`). That list only shrinks too: an
entry whose commit is gone from the history (or only in pull-request refs) fails until it is
removed, and so does one whose message no longer hits when AI4SNOW_DENYLIST is set (without the
list the hashed part cannot be judged). Ref and branch names are never baselined: rename or delete them.

**What the list holds (owner).** The identifier classes of OD-28 and OD-39: the validation
instance's id and its host label, the profile aliases, the names of custom applications and of
update sets, the instance user's name, and the employer's name and scope prefixes.

**Building the list (owner).** `hash` reads one entry per line on stdin (blank lines and `#`
comments are skipped) and prints the list on stdout: a salt line, then per entry its salted HMAC
pair (the normalised length and the HMAC-SHA256 keyed by the salt) and a prefilter value. The
plain entries are never written to disk: the tool takes them from stdin only, writes no file,
and names entries by number in its warnings. Pipe them in, from a password manager for example,
and keep the output outside the repository, readable by you only:

```sh
(umask 077 && pbpaste | node scripts/identifier-gate.mjs hash > ~/.ai4snow-denylist.txt)
```

- An entry needs at least 3 letters or digits after normalisation; below 5 it also matches
  inside unrelated words (the tool warns).
- An entry with several words matches with any separator between them, but not joined
  (`Acme Widgets` is not `AcmeWidgets`): add the joined form as an entry of its own where it can
  occur, in CamelCase or host names. Accented letters count as separators: list `Café` and
  `Cafe` both.
- "Entry *n*" in a hit is the *n*-th entry of the input. To add an entry, hash the whole list
  again (it gets a new salt).
- The hashes keep the entries out of sight, not out of reach: whoever holds the file can test
  guesses against it ([DECISIONS B-504](docs/DECISIONS.md#b-504--identifier-gate-hashed-list-format-window-matching-host-patterns-baseline-and-history)).
  Treat the list file as a secret.

**CI.** The repository secret `AI4SNOW_DENYLIST` holds the list's content: every job that runs
the tests (`check` and `test` in `ci.yml`, `check` in `nightly.yml`) writes it to a file in the
runner's temp folder and exports its path, for the tests and the history steps.
`AI4SNOW_DENYLIST_REQUIRED` is the owner's switch: once the list exists
(B-509), the owner sets the repository variable to `true`, so the main repository's CI fails
closed without the list, while a worktree without it only shows the notice. No workflow runs on
`pull_request_target`, `workflow_run` or `issue_comment` (`test/repo-hygiene.test.js` checks
it), so a pull request or comment from a fork never sees the secret; with the variable set, a
fork's pull request fails for want of the list.

The fixture guard and the live tier's record mode use the same list and matcher. The plain
`test/fixtures/.deny-list` is retired: the gate and the guard fail while it exists and never read
it. Hash it into the list above, then delete it.

## Changing the contract

- Every invocation prints exactly one JSON document on stdout, starting with
  `"v": 1, "command": …`. The exit codes are listed in
  [BACKLOG → Shared contract](docs/BACKLOG.md#shared-contract-from-r-01-implemented-by-b-002b-003b-005b-011b-210).
- Update `README.md`, `skills/ai-4-snow/SKILL.md` and `schemas/` in the same commit as the behaviour change.
- Add a `CHANGELOG.md` line under `[Unreleased]` for every user-visible change.
- Record a decision that binds later work in `docs/DECISIONS.md`, in the same commit.

## Working on a backlog item

Specs are in [docs/BACKLOG.md](docs/BACKLOG.md); each item's status lives in
[docs/backlog/](docs/backlog/README.md), and the table in [docs/ROADMAP.md](docs/ROADMAP.md) is
generated from it. The full rules are in
[How to work this backlog](docs/BACKLOG.md#how-to-work-this-backlog). In short:

1. **Pick and claim.** `node scripts/backlog.mjs ready` lists the claimable items in order;
   `node scripts/backlog.mjs claim <ID>` pushes `wp/<id>` (the claim) and adds the worktree
   `~/Development/_branches/ai-4-snow-<id>`. Never pick a `blocked-owner` item and never decide
   an `OD-xx`.
2. Read [docs/DECISIONS.md](docs/DECISIONS.md), the item and the "Context to read" sections it
   names.
3. Keep the diff focused on the item. If it reveals a new owner question, finish what is safe and
   report the question instead of widening the item.
4. Commit:
   - subject `<ID>: <summary>`, e.g. `B-005: Report unknown outcome after the POST`;
   - body: one line `AC: 1-6 met` (name any AC that was split off, with the follow-up ID);
   - no AI attribution (no `Co-Authored-By`, no "Generated with").
5. Rebase on `origin/main`, run `npm run check`, then `node scripts/backlog.mjs done <ID>`: it
   sets `done <sha>` in the item's status file, regenerates the table and commits
   `<ID>: mark done` (re-run it after a later rebase; it amends that commit only while it is
   the branch's tip). It refuses a dirty tree, reads your local `origin/main` and validates
   nothing: fetch first, and run `node scripts/backlog.mjs check` yourself. Before you ask for a
   review, read [What reviews keep finding](docs/BACKLOG.md#what-reviews-keep-finding).
6. Push the branch and wait for its `gate` to pass ([CI](#ci); OD-26); a `security` or
   `contract` item also needs an independent review record in
   [docs/review-records/](docs/review-records/README.md). Then fast-forward `main` to exactly
   that SHA, push, remove the worktree and delete the branch (locally and on the remote).

Never commit harness files (`CLAUDE.md`, `CLAUDE.local.md`, `WORKLOG.md`, `.claude/`,
`docs/ai/`), `.env` files, passwords, tokens or real instance hosts. Check the staged diff for
secrets before every commit.

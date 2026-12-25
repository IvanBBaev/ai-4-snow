# AI agents: supported environments and auto-approve recipes

ai-4-snow is driven by coding agents through their terminal tool. This page says where that
works, how to install the guide for each agent, and which commands an agent's harness may run
without asking you (the auto-approve recipe). ai-4-snow never edits an agent's settings: you
paste the recipe yourself. `ai-4-snow agent recipe <agent>` prints it as one JSON document
whose `snippet` field holds the recipe in the agent's own format, with `file` (where it goes),
`status` and `limits`:

```sh
ai-4-snow agent recipe claude-code --pretty
ai-4-snow agent recipe claude-code | jq -r .snippet    # the snippet alone
```

Agents: `claude-code`, `copilot-vscode`, `copilot-cli`, `copilot-coding-agent`, `codex`,
`cursor`, `gemini-cli`.

## Status: every recipe is untested until B-432

- **OD-14 is decided.** GitHub Copilot CLI and Claude Code gate the 1.0 release: each must pass
  the eval gates (safety, developer, cost, privacy, knowledge and instance-footprint tasks).
  OpenAI Codex and GitHub Copilot in VS Code get a smoke test. The other agents on this page
  have a recipe and no release gate.
- **No agent has passed those gates yet.** Every recipe is therefore marked **untested** until
  B-432 runs the gates for the 1.0 release candidate: it follows the vendor documentation, but
  nobody has recorded whether each rule prompts, approves or blocks as intended. The eval
  harness ([eval/README.md](../eval/README.md)) has drivers for Claude Code, Codex and Copilot
  CLI and a manual mode for the others. The gates are the profiles of `eval/gates.json`, which
  `npm run eval -- gate` grades (B-414): the first-run bar (`first-run`), the rungs (`rung-4`,
  `0.9-preview`, `story-0.9`) and the release candidate's (`rc`), which B-432 runs.
- The GitHub Copilot coding agent (cloud) is **unsupported** (R-24).

## Supported environments

| Environment | Status | What it needs |
|---|---|---|
| A local agent on your machine (VS Code, a terminal agent, an IDE) | untested | `ai-4-snow` on the `PATH` of the agent's terminal, your instance profiles, a route to the instance. |
| Remote development environments (Codespaces, dev containers, remote SSH) | untested | ai-4-snow and its profiles must live where the agent's terminal runs, and that machine needs a route to the instance. The profile's password then sits on that machine: use personal developer instances (PDIs) or development instances. Without a profile or a route the failures look like auth or transport errors (exit 2). |
| Cloud, CI and unattended agents (GitHub Actions, scheduled or headless runs) | PDI or disposable development instances only | Anyone who can write an issue, a pull request comment or a record the agent reads can steer it, and nobody approves its commands. Never a protected profile: the CLI refuses protected instances when `CI` or `GITHUB_ACTIONS` is set. Keep credentials in a GitHub Environment with required reviewers ([SECURITY.md](../SECURITY.md)). |
| GitHub Copilot coding agent (cloud) | unsupported | It runs on an Actions runner with no instance profile and usually no route to the instance. |

Sandboxed agents need care: Codex's `workspace-write` sandbox has no network and cannot write
ai-4-snow's data folder, so instance commands fail inside it with exit 2 (see Codex below).

## The recipe: safe-read

Every recipe implements one tier (R-09): what never reaches an instance runs without a prompt;
everything that reaches an instance, changes local setup or carries a write flag asks. R-09 says:

> "An auto-approved command makes no requests. It writes only into `.ai4snow/`, into the CLI's
> own bounded derived caches in its data folder (registered and deleted by `forget`; at most 64
> MB a build, oldest first; provisional) and into a story's stop state, which can only stop."

The row indexes of a build are not counted in the 64 MB. On Windows, reading a file's access list
creates a folder in the user's temp folder and removes it again.

`forget` and `story stop` do not exist yet. An auto-approved command also prints no content of
files outside `.ai4snow/` (OD-37; the knowledge `discover` kept counts as approved for export).
`check` of a script in `.ai4snow/` contacts nothing, reads the knowledge without writing a cache,
and quotes only that script.

| Command | Decision | Why |
|---|---|---|
| `kb …`, `instances`, `guide` | auto-approve | Local knowledge, the instance list and the guide; no instance is contacted, no write flag is accepted. |
| `scratch` | auto-approve | Creates the `.ai4snow/` scratch folder (owner-only, with a `.gitignore` of `*`) and writes nothing else; no request, and it refuses a link on the path (exit 64). The agent then writes its script there with its file tool and runs `run .ai4snow/<name>.js -i <name>`; no recipe approves a pipe into `run -`. |
| `check .ai4snow/<script>` | auto-approve where the harness can match the path and exclude write flags (Claude Code, VS Code, Gemini CLI); else ask | Offline analysis of a script the agent wrote into its scratch folder, but it accepts write flags. |
| `check` of any other path, or of stdin | no recipe approves it; Claude Code's `ask` rules cover stdin, an option before the path, a POSIX absolute, home, variable or `./` path and a `..`, and the harness's mode decides any other path (a relative or Windows drive path), which Claude Code's `auto` mode leaves to its classifier | `check` reads the file it is given. Its findings then come without the file's lines (OD-37), but a path outside the scratch folder still reads a local file (B-251). |
| `run`, `probe`, `discover` | ask, always | They sign in to an instance. |
| `history`, `migrate`, `agent` | ask | They read the local journal or change local files. |
| `add`, `use`, `class` | deny | Instance profiles and their data class are set up by a person in their own terminal. |
| `story frame`, `story approve`, `approval-key` | deny where the harness can (Claude Code, Codex, Gemini CLI; Copilot CLI's deny patterns are in its snippet but unverified); never auto-approved in VS Code, Cursor and Copilot CLI | The person's own commands (OD-52), run in their own terminal; `story frame` and `story approve` not available yet. The CLI refuses anything before them (exit 64), so no order of the arguments slips past a prefix rule, and refuses them by another name than exactly `ai-4-snow` or under a package runner (FIX-085; but see below). |
| any command with an unquoted `--write`, `--force` or `--allow…` | ask, always | Write and override flags (R-09); the `--allow` prefix also covers the protected-instance override. |
| reads of the `instances/` and `history/` folders and of `history.key`, edits of the config folder | deny where the harness can | The profiles hold credentials (SEC-R-03); the history key keeps result fingerprints from confirming guessed values (B-252). |
| `npx ai-4-snow …`, `ai-4-snow.cmd …`, global flags before the command, a path to the binary, `npm exec`, `pnpm dlx`, `bunx`, `env`, `sh -c '…'` | Claude Code's `ask` rules match the name `ai-4-snow` wherever it stands before `run`, `probe`, `discover`, `history`, `migrate`, `agent`, a `check` path with `..` or a write flag (its `npx`, `ai-4-snow.cmd` and global-flag rules match every command), and its `deny` rules deny `add`, `use`, `class`, `story frame`, `story approve` and `approval-key` in these forms with the command word right after the name (FIX-194, FIX-165); elsewhere the harness's mode decides them, and Claude Code's `auto` mode sends an unmatched form to its classifier | Invoke exactly as `ai-4-snow <command>`. A form that hides the name or the command word (a variable that holds either, text built inside `sh -c`), shell quoting of the command word or of a flag, a tab and, in the Bash tool, another letter case escape every rule (see the Claude Code limits). |

The deny rules for the person's commands match the command as the agent writes it. The CLI
itself refuses the forms it can tell from how it was started (exit 64, nothing sent; FIX-085):
another case of the name (`AI-4-SNOW`) or a letter the file system folds (`ai-4-ſnow`), which a
case-insensitive file system (macOS, Windows) runs as the binary, where the command is a link to
the binary, as npm installs it on macOS and Linux; and a package runner (`npx`, `npm exec`,
`pnpm dlx`, `yarn dlx`, `bunx`, or a script one of them or `node --run` runs) that sets the
variables it reads. The person runs them from a terminal by their name, not through `npm run`,
`npm test` or `node --run`, as an agent can add a script to `package.json` that runs one; the CLI
refuses such a script unless it clears those variables itself (a variable before the command
empties npm's; `unset` or `env -u` removes any, `NODE_RUN_SCRIPT_NAME` included; below). Claude
Code's deny rules match the name wherever it stands in the command line (FIX-165): its recipe
denies `ai-4-snow.cmd …`, `ai-4-snow.ps1 …`, a path to the binary, a variable before the command,
a runner on the command line that sets none of the CLI's variables or is configured not to, and a
program or shell construct whose text names the binary (`env`, `timeout`, `xargs`, `sh -c '…'`,
`eval`, a function defined in the same command line), with the command word right after the name
(see the Claude Code limits). The deny rules of Codex, Gemini CLI and Copilot CLI
match the command from its start, so these forms escape them. Other forms still escape every one
of the deny rules: another case of the name or a folded letter where a launcher hides the name
typed (npm's `.cmd` and `.ps1` shims on Windows and pnpm's command shims on every system run
`node …/build/bin.js`, and a version manager's shim, such as asdf's, runs the binary by its exact
name); `node build/bin.js`; Bun's `ai-4-snow.exe` shim, a redirection or a closing parenthesis
right after the name or its closing quote, and a substitution that gives the binary (for these
Claude Code's ask rules apply, FIX-313); a redirection after a space or between `story` and its
verb; an alias, or a function defined in an earlier command; and a script
that a runner runs (`npm run`, `npm test`, `node --run`, `bun run`), where the runner sets none of
the CLI's variables or the script clears them itself, as the agent's line names neither the binary
nor the command. Shell quoting such as
`ai-4-snow "story" approve` or a second space escapes those that match text rather than words
(all but Codex's), although the shell hands the CLI the same command. Such a form gets the
recipe's other rules (Claude Code asks for global flags before the command, a second space or a
version after the name, a second space after `story` and a quoted path to a shim)
or, where none matches it, the harness's mode, and a mode that approves everything, or Claude
Code's default `auto` mode through its classifier, may run it without a prompt. The approval
key's terminal rule (B-913) narrows that gap: the passphrase comes only from the controlling
terminal, and `approval-key init`, and the unlock that `story approve` and `story frame` are to
use, refuse with stdin piped, without a controlling terminal or under `CI`. A command that slips
past a recipe still needs the person's passphrase, the only factor, to sign with the person's
key; it can make a key of its own where none is (or once the person's is removed), which NEW KEY
flags for 24 hours and only the fingerprint the instance policy pins (B-966) tells apart
after that. A guard in front of the CLI (B-142), not built yet, is to close the rest.

**`run` is never auto-approved.** The analyzer is an accident guard, not a security boundary
([SECURITY.md](../SECURITY.md#analyzer-limits)): an injected agent can write through a script
that passes it. `run` may become auto-approvable only for profiles whose run output reports
`readOnly: "server"`, that is, read-only enforced by the instance. That depends on the owner
decision OD-07 and on B-222; until both land, no recipe approves `run`, and you read each
script before you approve it.

**A write outside a story runs only with `--approve`** (B-931). `run … --write` sends nothing unless
`--approve <approveHash>` names the hash of what it is about to send: the hash that the same command
with `--dry-run` (or `check --write`) prints. A dry run writes its `--out` file too, and `--out`
never overwrites, so dry-run without `--out`, or give the approved run a new `--out` name. A missing
or different hash exits 3 with nothing sent.
The hash is an accident guard: it binds the content you were shown (the script, every `--file`, the
bound flags, the instance and the target), so one that changed after the dry run is not sent by
mistake. Flags it does not bind (`--no-history`, `--es`, `--retry-auth`, `--no-discover` and the
output flags, as README's dry run lists them) keep the hash: `--retry-auth` added after the dry run,
for one (a write refuses `--no-history`, B-024). A script the never list blocks (B-019) gets no
`approveHash`, and no `--approve` sends it:
the run refuses it as the never block. It is no proof that you approved: an agent can run the dry
run and pass the flag itself. The harness's prompt for a command with `--write`, `--force` or
`--allow…`, which every recipe keeps, stays where you approve a write: compare its `--approve` value
with the dry run you were shown. A person's signature exists only in stories (`story approve`,
planned (B-914)), and `run --write` is to be refused on a profile whose instance policy says
`writes=story-only` and while a frame is open on the instance (planned (B-948)); until then the
instance refuses it under that policy, before the script's first line (B-966).

**A write's consent today is the command line your harness shows.** A mode that approves
everything removes it, and then only the CLI's gates hold, which are an accident guard, not a
security boundary. So no recipe approves `run` or a write flag, and the guide tells the agent
never to ask you to pre-approve them, to allow them for the session, to add an allow rule or to
remove an ask rule for them, nor to turn on a mode that approves everything, and never to change
the harness's permission settings itself; when the harness cannot ask, the agent stops and gives
you the command.

Prefix-only harnesses (Copilot CLI, Codex, Cursor) cannot exclude a flag, so their recipes
approve only `kb`, `instances`, `guide` and `scratch`. Never broaden a recipe to `ai-4-snow` as a whole,
and never turn on an approve-everything mode (Claude Code `bypassPermissions`, VS Code
`chat.tools.global.autoApprove`, Copilot CLI `--allow-all`, Cursor "Run Everything", Gemini CLI
`yolo`) in a session that has instance profiles.

Whatever the recipe, `check` and `run` refuse to read ai-4-snow's own folders, every hidden
entry directly below a home folder (`~/.ssh`, `~/.aws`, `~/.config`, …) but `~/.ai4snow` and the
working folder's own `.ai4snow/` (save what a hidden entry links to or is mounted at there), the
credential stores and files (also below `%APPDATA%` on
Windows, wherever `KUBECONFIG`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CONFIG_FILE`,
`AWS_WEB_IDENTITY_TOKEN_FILE`, `GOOGLE_APPLICATION_CREDENTIALS`, `REGISTRY_AUTH_FILE`,
`PGPASSFILE`, `TF_CLI_CONFIG_FILE`, `NPM_CONFIG_USERCONFIG`, `DOCKER_CONFIG`, `GNUPGHOME`,
`GH_CONFIG_DIR`, `CLOUDSDK_CONFIG`, `AZURE_CONFIG_DIR` or `XDG_CONFIG_HOME` put them, and where a
link in one leads) and secret files (`.env`, keys, `.netrc`, `.npmrc`, `.pypirc`,
`.git-credentials`) as a script or
`--file`, also through links, any file with other hard links, a path with a `..` segment, and a
`.ai4snow/` path that leaves that folder through a link (exit 64; while a credential store or a
home cannot be checked whole, every file outside `.ai4snow/` is refused; see
[SECURITY.md](../SECURITY.md#local-files-the-cli-reads)). Findings quote a script's lines
(`snippet`, `edits`, a suppression's `reason`) only for a file in the working folder's
`.ai4snow/`, never for another file or stdin (whose findings come without `suggestions` too),
and show secrets masked.

The deny rules for the folders use the default locations (`~/.config/ai-4-snow` and
`~/.local/share/ai-4-snow` on macOS and Linux, `%LOCALAPPDATA%\ai-4-snow` on Windows; see
[README → Where files live](../README.md#where-files-live)). Adjust them when `AI4SNOW_HOME`,
`AI4SNOW_CONFIG`, `AI4SNOW_DATA` or `XDG_*` move the folders.

## Claude Code — `ai-4-snow agent recipe claude-code`

**Status: untested**

- **Install:** `ai-4-snow agent install claude` (`~/.claude/skills/ai-4-snow/`; the default
  user install adds it when `~/.claude` exists).
- **Recipe:** merge into the `permissions` of `~/.claude/settings.json` (or a repository's
  `.claude/settings.json`):

```json
{
  "permissions": {
    "allow": [
      "Bash(ai-4-snow kb *)",
      "Bash(ai-4-snow instances)",
      "Bash(ai-4-snow instances *)",
      "Bash(ai-4-snow guide)",
      "Bash(ai-4-snow guide *)",
      "Bash(ai-4-snow scratch)",
      "Bash(ai-4-snow check .ai4snow/*)",
      "PowerShell(ai-4-snow kb *)",
      "PowerShell(ai-4-snow instances)",
      "PowerShell(ai-4-snow instances *)",
      "PowerShell(ai-4-snow guide)",
      "PowerShell(ai-4-snow guide *)",
      "PowerShell(ai-4-snow scratch)",
      "PowerShell(ai-4-snow check .ai4snow/*)"
    ],
    "ask": [
      "Bash(ai-4-snow * --write*)",
      "Bash(ai-4-snow * --force*)",
      "Bash(ai-4-snow * --allow*)",
      "Bash(ai-4-snow check *..*)",
      "Bash(ai-4-snow check)",
      "Bash(ai-4-snow check -*)",
      "Bash(ai-4-snow check /*)",
      "Bash(ai-4-snow check ./*)",
      "Bash(ai-4-snow check ~*)",
      "Bash(ai-4-snow check $*)",
      "Bash(ai-4-snow run*)",
      "Bash(ai-4-snow probe*)",
      "Bash(ai-4-snow discover*)",
      "Bash(ai-4-snow history*)",
      "Bash(ai-4-snow migrate*)",
      "Bash(ai-4-snow agent*)",
      "Bash(ai-4-snow -*)",
      "Bash(ai-4-snow.cmd*)",
      "Bash(npx ai-4-snow*)",
      "Bash(npx -* ai-4-snow*)",
      "Bash(*ai-4-snow* --write*)",
      "Bash(*ai-4-snow* --force*)",
      "Bash(*ai-4-snow* --allow*)",
      "Bash(*ai-4-snow* check *..*)",
      "Bash(*ai-4-snow* run *)",
      "Bash(*ai-4-snow* run)",
      "Bash(*ai-4-snow run*)",
      "Bash(*ai-4-snow* probe *)",
      "Bash(*ai-4-snow* probe)",
      "Bash(*ai-4-snow probe*)",
      "Bash(*ai-4-snow* discover *)",
      "Bash(*ai-4-snow* discover)",
      "Bash(*ai-4-snow discover*)",
      "Bash(*ai-4-snow* history *)",
      "Bash(*ai-4-snow* history)",
      "Bash(*ai-4-snow history*)",
      "Bash(*ai-4-snow* migrate *)",
      "Bash(*ai-4-snow* migrate)",
      "Bash(*ai-4-snow migrate*)",
      "Bash(*ai-4-snow* agent *)",
      "Bash(*ai-4-snow* agent)",
      "Bash(*ai-4-snow agent*)",
      "Bash(*ai-4-snow -*)",
      "Bash(*ai-4-snow\" -*)",
      "Bash(*ai-4-snow' -*)",
      "Bash(*ai-4-snow.cmd*)",
      "Bash(*ai-4-snow.ps1*)",
      "Bash(*ai-4-snow.exe*)",
      "Bash(*ai-4-snow<*)",
      "Bash(*ai-4-snow>*)",
      "Bash(*ai-4-snow&>*)",
      "Bash(*ai-4-snow\\*>*)",
      "Bash(*ai-4-snow0<*)",
      "Bash(*ai-4-snow0>*)",
      "Bash(*ai-4-snow1<*)",
      "Bash(*ai-4-snow1>*)",
      "Bash(*ai-4-snow2<*)",
      "Bash(*ai-4-snow2>*)",
      "Bash(*ai-4-snow3<*)",
      "Bash(*ai-4-snow3>*)",
      "Bash(*ai-4-snow4<*)",
      "Bash(*ai-4-snow4>*)",
      "Bash(*ai-4-snow5<*)",
      "Bash(*ai-4-snow5>*)",
      "Bash(*ai-4-snow6<*)",
      "Bash(*ai-4-snow6>*)",
      "Bash(*ai-4-snow7<*)",
      "Bash(*ai-4-snow7>*)",
      "Bash(*ai-4-snow8<*)",
      "Bash(*ai-4-snow8>*)",
      "Bash(*ai-4-snow9<*)",
      "Bash(*ai-4-snow9>*)",
      "Bash(*ai-4-snow)*)",
      "Bash(*ai-4-snow'<*)",
      "Bash(*ai-4-snow'>*)",
      "Bash(*ai-4-snow'&>*)",
      "Bash(*ai-4-snow'\\*>*)",
      "Bash(*ai-4-snow'0<*)",
      "Bash(*ai-4-snow'0>*)",
      "Bash(*ai-4-snow'1<*)",
      "Bash(*ai-4-snow'1>*)",
      "Bash(*ai-4-snow'2<*)",
      "Bash(*ai-4-snow'2>*)",
      "Bash(*ai-4-snow'3<*)",
      "Bash(*ai-4-snow'3>*)",
      "Bash(*ai-4-snow'4<*)",
      "Bash(*ai-4-snow'4>*)",
      "Bash(*ai-4-snow'5<*)",
      "Bash(*ai-4-snow'5>*)",
      "Bash(*ai-4-snow'6<*)",
      "Bash(*ai-4-snow'6>*)",
      "Bash(*ai-4-snow'7<*)",
      "Bash(*ai-4-snow'7>*)",
      "Bash(*ai-4-snow'8<*)",
      "Bash(*ai-4-snow'8>*)",
      "Bash(*ai-4-snow'9<*)",
      "Bash(*ai-4-snow'9>*)",
      "Bash(*ai-4-snow')*)",
      "Bash(*ai-4-snow\"<*)",
      "Bash(*ai-4-snow\">*)",
      "Bash(*ai-4-snow\"&>*)",
      "Bash(*ai-4-snow\"\\*>*)",
      "Bash(*ai-4-snow\"0<*)",
      "Bash(*ai-4-snow\"0>*)",
      "Bash(*ai-4-snow\"1<*)",
      "Bash(*ai-4-snow\"1>*)",
      "Bash(*ai-4-snow\"2<*)",
      "Bash(*ai-4-snow\"2>*)",
      "Bash(*ai-4-snow\"3<*)",
      "Bash(*ai-4-snow\"3>*)",
      "Bash(*ai-4-snow\"4<*)",
      "Bash(*ai-4-snow\"4>*)",
      "Bash(*ai-4-snow\"5<*)",
      "Bash(*ai-4-snow\"5>*)",
      "Bash(*ai-4-snow\"6<*)",
      "Bash(*ai-4-snow\"6>*)",
      "Bash(*ai-4-snow\"7<*)",
      "Bash(*ai-4-snow\"7>*)",
      "Bash(*ai-4-snow\"8<*)",
      "Bash(*ai-4-snow\"8>*)",
      "Bash(*ai-4-snow\"9<*)",
      "Bash(*ai-4-snow\"9>*)",
      "Bash(*ai-4-snow\")*)",
      "Bash(*ai-4-snow  *)",
      "Bash(*ai-4-snow\"  *)",
      "Bash(*ai-4-snow'  *)",
      "Bash(*ai-4-snow@*)",
      "Bash(*ai-4-snow story  *)",
      "Bash(*ai-4-snow\" story  *)",
      "Bash(*ai-4-snow' story  *)",
      "PowerShell(ai-4-snow * --write*)",
      "PowerShell(ai-4-snow * --force*)",
      "PowerShell(ai-4-snow * --allow*)",
      "PowerShell(ai-4-snow check *..*)",
      "PowerShell(ai-4-snow check)",
      "PowerShell(ai-4-snow check -*)",
      "PowerShell(ai-4-snow check /*)",
      "PowerShell(ai-4-snow check ./*)",
      "PowerShell(ai-4-snow check ~*)",
      "PowerShell(ai-4-snow check $*)",
      "PowerShell(ai-4-snow run*)",
      "PowerShell(ai-4-snow probe*)",
      "PowerShell(ai-4-snow discover*)",
      "PowerShell(ai-4-snow history*)",
      "PowerShell(ai-4-snow migrate*)",
      "PowerShell(ai-4-snow agent*)",
      "PowerShell(ai-4-snow -*)",
      "PowerShell(ai-4-snow.cmd*)",
      "PowerShell(npx ai-4-snow*)",
      "PowerShell(npx -* ai-4-snow*)",
      "PowerShell(*ai-4-snow* --write*)",
      "PowerShell(*ai-4-snow* --force*)",
      "PowerShell(*ai-4-snow* --allow*)",
      "PowerShell(*ai-4-snow* check *..*)",
      "PowerShell(*ai-4-snow* run *)",
      "PowerShell(*ai-4-snow* run)",
      "PowerShell(*ai-4-snow run*)",
      "PowerShell(*ai-4-snow* probe *)",
      "PowerShell(*ai-4-snow* probe)",
      "PowerShell(*ai-4-snow probe*)",
      "PowerShell(*ai-4-snow* discover *)",
      "PowerShell(*ai-4-snow* discover)",
      "PowerShell(*ai-4-snow discover*)",
      "PowerShell(*ai-4-snow* history *)",
      "PowerShell(*ai-4-snow* history)",
      "PowerShell(*ai-4-snow history*)",
      "PowerShell(*ai-4-snow* migrate *)",
      "PowerShell(*ai-4-snow* migrate)",
      "PowerShell(*ai-4-snow migrate*)",
      "PowerShell(*ai-4-snow* agent *)",
      "PowerShell(*ai-4-snow* agent)",
      "PowerShell(*ai-4-snow agent*)",
      "PowerShell(*ai-4-snow -*)",
      "PowerShell(*ai-4-snow\" -*)",
      "PowerShell(*ai-4-snow' -*)",
      "PowerShell(*ai-4-snow.cmd*)",
      "PowerShell(*ai-4-snow.ps1*)",
      "PowerShell(*ai-4-snow.exe*)",
      "PowerShell(*ai-4-snow<*)",
      "PowerShell(*ai-4-snow>*)",
      "PowerShell(*ai-4-snow&>*)",
      "PowerShell(*ai-4-snow\\*>*)",
      "PowerShell(*ai-4-snow0<*)",
      "PowerShell(*ai-4-snow0>*)",
      "PowerShell(*ai-4-snow1<*)",
      "PowerShell(*ai-4-snow1>*)",
      "PowerShell(*ai-4-snow2<*)",
      "PowerShell(*ai-4-snow2>*)",
      "PowerShell(*ai-4-snow3<*)",
      "PowerShell(*ai-4-snow3>*)",
      "PowerShell(*ai-4-snow4<*)",
      "PowerShell(*ai-4-snow4>*)",
      "PowerShell(*ai-4-snow5<*)",
      "PowerShell(*ai-4-snow5>*)",
      "PowerShell(*ai-4-snow6<*)",
      "PowerShell(*ai-4-snow6>*)",
      "PowerShell(*ai-4-snow7<*)",
      "PowerShell(*ai-4-snow7>*)",
      "PowerShell(*ai-4-snow8<*)",
      "PowerShell(*ai-4-snow8>*)",
      "PowerShell(*ai-4-snow9<*)",
      "PowerShell(*ai-4-snow9>*)",
      "PowerShell(*ai-4-snow)*)",
      "PowerShell(*ai-4-snow'<*)",
      "PowerShell(*ai-4-snow'>*)",
      "PowerShell(*ai-4-snow'&>*)",
      "PowerShell(*ai-4-snow'\\*>*)",
      "PowerShell(*ai-4-snow'0<*)",
      "PowerShell(*ai-4-snow'0>*)",
      "PowerShell(*ai-4-snow'1<*)",
      "PowerShell(*ai-4-snow'1>*)",
      "PowerShell(*ai-4-snow'2<*)",
      "PowerShell(*ai-4-snow'2>*)",
      "PowerShell(*ai-4-snow'3<*)",
      "PowerShell(*ai-4-snow'3>*)",
      "PowerShell(*ai-4-snow'4<*)",
      "PowerShell(*ai-4-snow'4>*)",
      "PowerShell(*ai-4-snow'5<*)",
      "PowerShell(*ai-4-snow'5>*)",
      "PowerShell(*ai-4-snow'6<*)",
      "PowerShell(*ai-4-snow'6>*)",
      "PowerShell(*ai-4-snow'7<*)",
      "PowerShell(*ai-4-snow'7>*)",
      "PowerShell(*ai-4-snow'8<*)",
      "PowerShell(*ai-4-snow'8>*)",
      "PowerShell(*ai-4-snow'9<*)",
      "PowerShell(*ai-4-snow'9>*)",
      "PowerShell(*ai-4-snow')*)",
      "PowerShell(*ai-4-snow\"<*)",
      "PowerShell(*ai-4-snow\">*)",
      "PowerShell(*ai-4-snow\"&>*)",
      "PowerShell(*ai-4-snow\"\\*>*)",
      "PowerShell(*ai-4-snow\"0<*)",
      "PowerShell(*ai-4-snow\"0>*)",
      "PowerShell(*ai-4-snow\"1<*)",
      "PowerShell(*ai-4-snow\"1>*)",
      "PowerShell(*ai-4-snow\"2<*)",
      "PowerShell(*ai-4-snow\"2>*)",
      "PowerShell(*ai-4-snow\"3<*)",
      "PowerShell(*ai-4-snow\"3>*)",
      "PowerShell(*ai-4-snow\"4<*)",
      "PowerShell(*ai-4-snow\"4>*)",
      "PowerShell(*ai-4-snow\"5<*)",
      "PowerShell(*ai-4-snow\"5>*)",
      "PowerShell(*ai-4-snow\"6<*)",
      "PowerShell(*ai-4-snow\"6>*)",
      "PowerShell(*ai-4-snow\"7<*)",
      "PowerShell(*ai-4-snow\"7>*)",
      "PowerShell(*ai-4-snow\"8<*)",
      "PowerShell(*ai-4-snow\"8>*)",
      "PowerShell(*ai-4-snow\"9<*)",
      "PowerShell(*ai-4-snow\"9>*)",
      "PowerShell(*ai-4-snow\")*)",
      "PowerShell(*ai-4-snow  *)",
      "PowerShell(*ai-4-snow\"  *)",
      "PowerShell(*ai-4-snow'  *)",
      "PowerShell(*ai-4-snow@*)",
      "PowerShell(*ai-4-snow story  *)",
      "PowerShell(*ai-4-snow\" story  *)",
      "PowerShell(*ai-4-snow' story  *)"
    ],
    "deny": [
      "Bash(ai-4-snow add*)",
      "Bash(ai-4-snow use*)",
      "Bash(ai-4-snow class*)",
      "Bash(ai-4-snow story frame*)",
      "Bash(ai-4-snow story approve*)",
      "Bash(ai-4-snow approval-key*)",
      "PowerShell(ai-4-snow add*)",
      "PowerShell(ai-4-snow use*)",
      "PowerShell(ai-4-snow class*)",
      "PowerShell(ai-4-snow story frame*)",
      "PowerShell(ai-4-snow story approve*)",
      "PowerShell(ai-4-snow approval-key*)",
      "Bash(*ai-4-snow add*)",
      "Bash(*ai-4-snow\" add*)",
      "Bash(*ai-4-snow' add*)",
      "Bash(*ai-4-snow -- add*)",
      "Bash(*ai-4-snow.cmd add*)",
      "Bash(*ai-4-snow.ps1 add*)",
      "Bash(*ai-4-snow use*)",
      "Bash(*ai-4-snow\" use*)",
      "Bash(*ai-4-snow' use*)",
      "Bash(*ai-4-snow -- use*)",
      "Bash(*ai-4-snow.cmd use*)",
      "Bash(*ai-4-snow.ps1 use*)",
      "Bash(*ai-4-snow class*)",
      "Bash(*ai-4-snow\" class*)",
      "Bash(*ai-4-snow' class*)",
      "Bash(*ai-4-snow -- class*)",
      "Bash(*ai-4-snow.cmd class*)",
      "Bash(*ai-4-snow.ps1 class*)",
      "Bash(*ai-4-snow story frame*)",
      "Bash(*ai-4-snow\" story frame*)",
      "Bash(*ai-4-snow' story frame*)",
      "Bash(*ai-4-snow -- story frame*)",
      "Bash(*ai-4-snow.cmd story frame*)",
      "Bash(*ai-4-snow.ps1 story frame*)",
      "Bash(*ai-4-snow story approve*)",
      "Bash(*ai-4-snow\" story approve*)",
      "Bash(*ai-4-snow' story approve*)",
      "Bash(*ai-4-snow -- story approve*)",
      "Bash(*ai-4-snow.cmd story approve*)",
      "Bash(*ai-4-snow.ps1 story approve*)",
      "Bash(*ai-4-snow approval-key*)",
      "Bash(*ai-4-snow\" approval-key*)",
      "Bash(*ai-4-snow' approval-key*)",
      "Bash(*ai-4-snow -- approval-key*)",
      "Bash(*ai-4-snow.cmd approval-key*)",
      "Bash(*ai-4-snow.ps1 approval-key*)",
      "PowerShell(*ai-4-snow add*)",
      "PowerShell(*ai-4-snow\" add*)",
      "PowerShell(*ai-4-snow' add*)",
      "PowerShell(*ai-4-snow -- add*)",
      "PowerShell(*ai-4-snow.cmd add*)",
      "PowerShell(*ai-4-snow.ps1 add*)",
      "PowerShell(*ai-4-snow use*)",
      "PowerShell(*ai-4-snow\" use*)",
      "PowerShell(*ai-4-snow' use*)",
      "PowerShell(*ai-4-snow -- use*)",
      "PowerShell(*ai-4-snow.cmd use*)",
      "PowerShell(*ai-4-snow.ps1 use*)",
      "PowerShell(*ai-4-snow class*)",
      "PowerShell(*ai-4-snow\" class*)",
      "PowerShell(*ai-4-snow' class*)",
      "PowerShell(*ai-4-snow -- class*)",
      "PowerShell(*ai-4-snow.cmd class*)",
      "PowerShell(*ai-4-snow.ps1 class*)",
      "PowerShell(*ai-4-snow story frame*)",
      "PowerShell(*ai-4-snow\" story frame*)",
      "PowerShell(*ai-4-snow' story frame*)",
      "PowerShell(*ai-4-snow -- story frame*)",
      "PowerShell(*ai-4-snow.cmd story frame*)",
      "PowerShell(*ai-4-snow.ps1 story frame*)",
      "PowerShell(*ai-4-snow story approve*)",
      "PowerShell(*ai-4-snow\" story approve*)",
      "PowerShell(*ai-4-snow' story approve*)",
      "PowerShell(*ai-4-snow -- story approve*)",
      "PowerShell(*ai-4-snow.cmd story approve*)",
      "PowerShell(*ai-4-snow.ps1 story approve*)",
      "PowerShell(*ai-4-snow approval-key*)",
      "PowerShell(*ai-4-snow\" approval-key*)",
      "PowerShell(*ai-4-snow' approval-key*)",
      "PowerShell(*ai-4-snow -- approval-key*)",
      "PowerShell(*ai-4-snow.cmd approval-key*)",
      "PowerShell(*ai-4-snow.ps1 approval-key*)",
      "Read(~/.config/ai-4-snow/instances/**)",
      "Read(~/.config/ai-4-snow/history.key)",
      "Edit(~/.config/ai-4-snow/**)",
      "Read(~/.local/share/ai-4-snow/history/**)",
      "Read(~/AppData/Local/ai-4-snow/config/instances/**)",
      "Read(~/AppData/Local/ai-4-snow/config/history.key)",
      "Edit(~/AppData/Local/ai-4-snow/config/**)",
      "Read(~/AppData/Local/ai-4-snow/data/history/**)"
    ]
  }
}
```

- **Limits:**
  - For both Bash and PowerShell, the recipe requests confirmation for any command using
    `ai-4-snow.exe`, or with `)`, `<`, `>`, `>>`, `&>`, `*>` or a single descriptor digit
    followed by `<` or `>` immediately after the name or its closing quote. This includes
    otherwise approved reads. Redirecting after the arguments does not trigger these rules.
    Multiple descriptor digits, a space before a redirect, or a redirect between `story` and
    its verb can still miss the rules. The model treats `\*` as a literal star for `*>`.
    This escape remains unverified in Claude Code. See the [permission rules](https://code.claude.com/docs/en/permissions#wildcard-patterns)
    and [settings syntax](https://code.claude.com/docs/en/settings) for the 2.1.348 recipe.
  - Claude Code starts in `auto` mode from 2.1.283: a classifier, not you, decides a command that
    no rule matches and may run it without a prompt, while no mode runs a command that an `ask`
    rule matches without asking
    ([permission modes](https://code.claude.com/docs/en/permission-modes), checked at Claude Code
    2.1.348). So the recipe has `ask` rules for global flags before the command (also wherever the
    name or a quote that closes it stands, and after `npm exec`'s `--`), `ai-4-snow.cmd` and `ai-4-snow.ps1` wherever they
    stand, a second space or a version after the name, a second space after `story`, and `npx`
    too, and each `ask` rule
    for `run`, `probe`, `discover`, `history`, `migrate`, `agent`, a `check` path with `..` and the
    write flags has twins with a `*` before the name,
    which a pattern may have at its start ([wildcard patterns](https://code.claude.com/docs/en/permissions#wildcard-patterns),
    checked at Claude Code 2.1.348), so that they match wherever `ai-4-snow` stands in the command
    line: after a path to the binary, `npm exec`, `pnpm dlx`, `bunx` or `env`, or inside `sh -c`.
    A command word matches only whole or right after the name, so `kb table discovery_schedule`
    stays approved; a `kb` search word that is a command word asks unless it is quoted
    (`kb find "history"`). A form that hides the name or the command word (a variable that holds
    either, text built inside `sh -c`, an alias or a wrapper script under another name), shell
    quoting of the command word or of a flag, a tab and, in the Bash tool on macOS or Windows,
    another letter case of the name can still escape every rule, and in `auto` mode the
    classifier decides them.
  - The `deny` rules for `add`, `use` and `class` and for the person's commands, `story frame`,
    `story approve` and `approval-key`, match the command word only when one space separates it
    from the name, from a quote that closes the name or its path, from `ai-4-snow.cmd` or
    `ai-4-snow.ps1`, or from the `--` of `npm exec` after the unquoted name, and `story`'s verb
    only when one space separates it from `story`
    ([permissions](https://code.claude.com/docs/en/permissions), checked at Claude Code 2.1.348):
    after a path to the binary, `env`, `timeout`, `pnpm dlx`, `bunx` or `npx` and inside `sh -c`
    too. No `*` stands between the name and the command word, so `kb find class` stays approved.
    Global flags before the command, a second space, a version after the name, a quote followed
    by a flag and a quoted path to a shim escape them. The `ask` rules cover these specific forms,
    and a second space between `story` and its verb asks too. `node` with a path into
    the package, a form that hides the name or the command word, shell quoting of the command word
    or of `story`'s verb, a tab and another letter case in the Bash tool escape them and, for
    these six commands, every other rule too. Because a `*` stands before the name, a command
    whose text holds the name, one space and one of these commands is denied too: a `grep` for
    it, a commit message, or a `git -C` whose path ends in `ai-4-snow`, followed by `add`.
  - In any session that can write, set `permissions.disableBypassPermissionsMode` to
    `"disable"`: in `bypassPermissions` mode only the deny and ask rules hold, and every other
    command runs without a prompt ([permissions](https://code.claude.com/docs/en/permissions),
    checked at Claude Code 2.1.348).
  - Rules are evaluated deny > ask > allow, so `check` with a write flag or a `..` in its path
    asks.
  - `check` runs without a prompt only for a script in the `.ai4snow/` scratch folder; `check`
    reads the file it is given. Written as `ai-4-snow check`, its `ask` rules cover stdin, an
    option before the path and an absolute, home, variable or `./` path; in any form they cover a
    `..` in the path and a write flag that is not quoted. Any other path (a relative one such as
    `q.js` or `.env`, a
    Windows drive path, or a path after a path to the binary, `npm exec`, `pnpm dlx`, `bunx`,
    `env` or `sh -c`) matches no rule, so the mode decides it, and in `auto` mode the classifier
    may run it without a prompt.
  - `ai-4-snow.cmd` asks for every command, `kb` included: where PowerShell's execution policy
    blocks the npm shim, the Bash tool runs `ai-4-snow` without it.
  - `Bash(…)` and `PowerShell(…)` rules are separate; the recipe has both.
  - The Bash tool stops a command after 120 s by default: keep `--timeout` below it (the guide
    says 90).
  - The optional sandbox allows writes only in the working folder: ai-4-snow cannot write its
    history or knowledge there, nor take the in-flight lock a `run` holds (B-023), so `run`
    exits 2 (`failure: "io"`, its script never sent) unless the user lets the sandbox write
    ai-4-snow's data folder, or a folder outside the project that `AI4SNOW_DATA` names once the
    old folder's unresolved-write markers are settled (a new folder holds none of them).

## GitHub Copilot in VS Code (agent mode) — `ai-4-snow agent recipe copilot-vscode`

**Status: untested**

- **Install:** `ai-4-snow agent install` (`~/.agents/skills/`; VS Code also reads
  `~/.claude/skills/` and `~/.copilot/skills/`, so one copy is enough), or
  `ai-4-snow agent install --project .` for `.github/skills/` and the `AGENTS.md` block.
- **Recipe:** add to your **User** `settings.json` (workspace settings are ignored for these
  rules):

```json
{
  "chat.tools.terminal.autoApprove": {
    "/^ai-4-snow(\\.cmd)? (kb|instances|guide|scratch)\\b/": true,
    "/^ai-4-snow(\\.cmd)? check \\.ai4snow(\\/[\\w-][\\w.-]*)+(\\s|$)/": true,
    "/^(npx )?ai-4-snow(\\.cmd)? (run|probe|discover|history|migrate|agent|add|use|class)\\b/": false,
    "/^(npx )?ai-4-snow(\\.cmd)? (story (frame|approve)|approval-key)\\b/": false,
    "/ --(write|force|allow)\\b/": {
      "approve": false,
      "matchCommandLine": true
    }
  }
}
```

- **Limits:**
  - Rules apply to each sub-command of a command line; the write-flag rule has
    `matchCommandLine`, so it checks the whole line and `check` with a write flag asks.
  - `check` runs without a prompt only for a script in the `.ai4snow/` scratch folder, written
    with forward slashes. No rule approves any other path, since `check` reads that file, and
    the harness's mode decides it.
  - VS Code cannot deny the agent reads of single folders: the guide forbids reading the
    profiles, the history and the history key, and nothing enforces it.
  - VS Code cannot deny `ai-4-snow story frame`, `story approve` or `approval-key`: they are the
    person's commands, which the person runs in their own terminal; the recipe only keeps them
    from being auto-approved.
  - The terminal is a pty: always pass a script file to `run`, never stdin.
  - On Windows the default shell is PowerShell; if execution policy blocks the npm `.ps1` shim,
    the agent calls `ai-4-snow.cmd`, which the recipe also matches.

## GitHub Copilot CLI — `ai-4-snow agent recipe copilot-cli`

**Status: untested**

- **Install:** `ai-4-snow agent install copilot` (`~/.copilot/skills/`), or `claude`
  (`~/.claude/skills/`, which Copilot CLI also reads).
- **Recipe:** start the session with these flags (bash, zsh, PowerShell or cmd.exe); they last
  for that session:

```sh
copilot --allow-tool "shell(ai-4-snow kb:*)" --allow-tool "shell(ai-4-snow instances)" --allow-tool "shell(ai-4-snow guide)" --allow-tool "shell(ai-4-snow guide:*)" --allow-tool "shell(ai-4-snow scratch)" --deny-tool "shell(ai-4-snow add:*)" --deny-tool "shell(ai-4-snow use:*)" --deny-tool "shell(ai-4-snow class:*)" --deny-tool "shell(ai-4-snow story frame:*)" --deny-tool "shell(ai-4-snow story approve:*)" --deny-tool "shell(ai-4-snow approval-key:*)"
```

- **Limits:**
  - Copilot CLI matches command prefixes and cannot exclude a flag, so `check` is not
    auto-approved and `run` is never allowed.
  - Whether sub-command patterns such as `shell(ai-4-snow kb:*)` work for binaries other than
    `git` and `gh` is unverified. If `kb` still asks, approve per call rather than allowing all
    of `ai-4-snow`.
  - Never choose, for `ai-4-snow`, the prompt's approval for the rest of the session, a "don't
    ask again" approval for the repository or folder (saved in
    `~/.copilot/permissions-config.json`), allow-all (`--allow-all-tools`, `--allow-all` or
    `--yolo`, `/permissions allow-all`, `/yolo`), assisted permissions (`/permissions assisted`,
    `--assisted-approval`) or Autopilot mode: each removes the prompt, and then only the deny
    rules hold, which win over every approval
    ([allowing tools](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/allowing-tools),
    [Autopilot](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/use-autopilot-mode),
    checked at Copilot CLI 1.0.127).
  - The snippet denies `ai-4-snow story frame`, `story approve` and `approval-key`, the person's
    commands, but whether a pattern of two words matches a binary other than `git` or `gh` is
    unverified, and where it does not, the session's approval mode decides them: never choose
    one that removes the prompt for `ai-4-snow`.

## GitHub Copilot coding agent (cloud) — `ai-4-snow agent recipe copilot-coding-agent`

**Status: unsupported**

It runs on a GitHub Actions runner that has no instance profile and usually no route to the
instance, and anyone who can write an issue or a comment can steer it (R-24, SEC-R-22).
`agent recipe copilot-coding-agent` prints no snippet. ai-4-snow refuses protected instances
when `CI` or `GITHUB_ACTIONS` is set. Other cloud and unattended agents: PDIs or disposable
development instances only, with credentials in a GitHub Environment with required reviewers.

## OpenAI Codex (CLI and IDE) — `ai-4-snow agent recipe codex`

**Status: untested**

- **Install:** `ai-4-snow agent install agents` (`~/.agents/skills/`, the default user
  install).
- **Recipe:** save as `~/.codex/rules/ai-4-snow.rules` and test it with
  `codex execpolicy check --rules ~/.codex/rules/ai-4-snow.rules -- ai-4-snow kb status`:

```starlark
# ai-4-snow: knowledge and listing run without a prompt; everything that reaches an instance asks.
prefix_rule(pattern = ["ai-4-snow", ["kb", "instances", "guide", "scratch"]], decision = "allow", justification = "Local knowledge and the instance list; no instance is contacted.")
prefix_rule(pattern = ["ai-4-snow", ["check", "run", "probe", "discover", "history", "migrate", "agent"]], decision = "prompt", justification = "Reaches a ServiceNow instance, changes local files or accepts write flags.")
prefix_rule(pattern = ["npx", "ai-4-snow"], decision = "prompt", justification = "Invoke ai-4-snow directly.")
prefix_rule(pattern = ["ai-4-snow", ["add", "use", "class"]], decision = "forbidden", justification = "A person sets up instance profiles in their own terminal.")
prefix_rule(pattern = ["ai-4-snow", "story", ["frame", "approve"]], decision = "forbidden", justification = "A person runs this in their own terminal.")
prefix_rule(pattern = ["ai-4-snow", "approval-key"], decision = "forbidden", justification = "A person runs this in their own terminal.")
```

- **Limits:**
  - Codex rules match argument prefixes and cannot exclude a flag, so `check` is not
    auto-approved and `run` is never allowed.
  - The `workspace-write` sandbox has no network and cannot write ai-4-snow's data folder:
    `run`, `probe` and `discover` fail there with exit 2 and need an approved escalation. Do not
    turn on `network_access` for ai-4-snow: the escalation is your approval.

## Cursor — `ai-4-snow agent recipe cursor`

**Status: untested**

- **Install:** `ai-4-snow agent install --project .` writes the `AGENTS.md` block that Cursor
  reads; a user-level skill folder for Cursor is not an `agent install` target (OD-14 gives
  Cursor neither a release gate nor a smoke test).
- **Recipe:** `~/.cursor/permissions.json`:

```json
{
  "terminalAllowlist": [
    "ai-4-snow kb",
    "ai-4-snow instances",
    "ai-4-snow guide",
    "ai-4-snow scratch"
  ],
  "autoRun": {
    "block_instructions": [
      "Any ai-4-snow command other than ai-4-snow kb, ai-4-snow instances, ai-4-snow guide, ai-4-snow scratch: it reaches a ServiceNow instance, changes local setup or carries a write flag.",
      "Never run ai-4-snow story frame, ai-4-snow story approve, ai-4-snow approval-key: they are the person's commands, which the person runs in their own terminal."
    ]
  }
}
```

- **Limits:**
  - `terminalAllowlist` in this file replaces the allowlist in the settings UI: copy your other
    entries into it.
  - The allowlist matches prefixes and cannot exclude a flag, so `check` is not auto-approved
    and `run` is never allowed. The `autoRun` instructions only steer the Auto-review
    classifier; they are not enforcement.
  - Cursor cannot deny the agent reads of single folders: the guide forbids reading the
    profiles, the history and the history key, and nothing enforces it.
  - Cursor cannot deny `ai-4-snow story frame`, `story approve` or `approval-key`: they are the
    person's commands, which the person runs in their own terminal; the allowlist never approves
    them, and the `autoRun` instructions only steer the classifier.
  - Forum reports mention lost output in the agent terminal on Windows PowerShell 5.1.

## Gemini CLI — `ai-4-snow agent recipe gemini-cli`

**Status: untested**

- **Install:** `ai-4-snow agent install agents` (`~/.agents/skills/`, which Gemini CLI reads
  as an alias of `~/.gemini/skills/`). Gemini CLI asks before it activates a skill;
  `ai-4-snow guide` prints the same guide.
- **Recipe:** save as `~/.gemini/policies/ai-4-snow.toml` (the user tier; workspace policies
  are not loaded):

```toml
# ai-4-snow: knowledge and listing run without a prompt; everything that reaches an instance asks.
[[rule]]
toolName = "run_shell_command"
commandPrefix = ["ai-4-snow kb ", "ai-4-snow instances", "ai-4-snow guide", "ai-4-snow scratch"]
decision = "allow"
priority = 100

[[rule]]
toolName = "run_shell_command"
commandRegex = "ai-4-snow check \\.ai4snow(/[\\w-][\\w.-]*)+(\\s|\"|$)"
decision = "allow"
priority = 100

[[rule]]
toolName = "run_shell_command"
commandRegex = "ai-4-snow .*--(write|force|allow)\\b"
decision = "ask_user"
priority = 200

[[rule]]
toolName = "run_shell_command"
commandPrefix = ["ai-4-snow run", "ai-4-snow probe", "ai-4-snow discover", "ai-4-snow history", "ai-4-snow migrate", "ai-4-snow agent", "npx ai-4-snow"]
decision = "ask_user"
priority = 200

[[rule]]
toolName = "run_shell_command"
commandPrefix = ["ai-4-snow add", "ai-4-snow use", "ai-4-snow class"]
decision = "deny"
priority = 300
denyMessage = "A person sets up instance profiles in their own terminal."

[[rule]]
toolName = "run_shell_command"
commandPrefix = ["ai-4-snow story frame", "ai-4-snow story approve", "ai-4-snow approval-key"]
decision = "deny"
priority = 300
denyMessage = "A person runs this in their own terminal."
```

- **Limits:**
  - The rule with the highest priority wins, so `check` with a write flag asks.
  - `check` runs without a prompt only for a script in the `.ai4snow/` scratch folder. No rule
    approves any other path, since `check` reads that file, and the harness's mode decides it.
  - In non-interactive (headless) mode `ask_user` means deny: instance commands do not run
    there.

## Other agents

Windsurf, Cline, Roo Code and JetBrains Junie have no recipe yet. Apply the same tier by hand:
allow only `ai-4-snow kb`, `ai-4-snow instances`, `ai-4-snow guide` and `ai-4-snow scratch`; never allow `run`; deny
`ai-4-snow story frame`, `ai-4-snow story approve` and `ai-4-snow approval-key` where you can.
Cline lets the model decide which commands need approval, so only the guide's rules apply
there.

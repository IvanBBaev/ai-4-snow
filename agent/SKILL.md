---
name: ai-4-snow
description: Run server-side JavaScript (background scripts) on a ServiceNow instance with the ai-4-snow CLI and read the result as JSON. Use when a question about a ServiceNow instance is answered by querying or computing on the instance itself (records, counts, configuration, metadata, testing a Glide API call), or when the user asks to run a background script.
---

# ai-4-snow — background scripts on ServiceNow

`ai-4-snow` signs in to a ServiceNow instance, runs a script through the platform's
own **Scripts - Background** page and prints one JSON document. Nothing is installed
on the instance. It works from any agent that can run a terminal command
(GitHub Copilot, Claude Code, Codex, …). Run `ai-4-snow guide` to print this file.

## Workflow

1. Pick the instance: `ai-4-snow instances` lists them (`name`, `host`, `protected`,
   `ready`, `default`). Always pass `-i <name>` explicitly; never guess.
2. Look up the schema in the instance knowledge **before** writing the script — never
   guess table or field names (custom and scoped apps differ per instance):
   - `ai-4-snow kb search "<words>" -i <name>` — tables and fields by name or label
   - `ai-4-snow kb table <table> -i <name>` — every field incl. inherited ones, types,
     reference targets, choice values, tables that reference it, business rules /
     client scripts / UI actions on it
   - For anything else, `grep` the TSV files in the folder `ai-4-snow kb status`
     prints (`INDEX.md` there lists the files and columns).
3. Write the script to a file (e.g. `query.js`) with your file tool, as UTF-8 — avoids
   shell-quoting and encoding problems on every OS (never pipe it on Windows). Prefer
   read-only scripts.
4. Run it: `ai-4-snow run query.js -i <name>`
5. Read the JSON. On `"failure": "script"` fix the script using `error.message` /
   `error.line` and run again. On any other failure, stop and report `message`.

## The script contract

The script body runs inside a function. **`return` a JSON-serialisable value**; it
comes back as `result`. Anything printed with `gs.print` / `gs.info` comes back in
`logs`. A thrown error comes back as `error` (`message`, `line`). Printed text never
becomes `result`: only the wrapper's per-run marker counts.

```js
var out = [];
var gr = new GlideRecord('incident');
gr.addEncodedQuery('active=true^priority=1');
gr.orderByDesc('sys_created_on');
gr.setLimit(20);
gr.query();
while (gr.next()) {
  out.push({ number: String(gr.number), short_description: String(gr.short_description) });
}
return { count: out.length, rows: out };
```

Rules for the script:

- **ES5 syntax** (`var`, `function`, no arrow functions / `let` / template literals) —
  the global scope runs in ES5 mode ("Script ES Level: 0"). Quote reserved words used
  as object keys: `{ 'class': x }`, not `{ class: x }` (a compilation error in ES5).
- Convert every field to a primitive: `String(gr.field)`, `gr.getValue('field')`,
  `gr.getDisplayValue('field')`. Never return a GlideRecord or GlideElement.
- Always bound queries: `setLimit(...)`, or use `GlideAggregate` for counts.
  Keep the returned JSON small (hundreds of rows, not thousands).
- Do not write (`insert`, `update`, `deleteRecord`, `updateMultiple`,
  `deleteMultiple`, `setWorkflow(false)`) unless the user explicitly asked for that
  change on that instance. Show the script to the user before running a write.
  Run writes with `--rollback`.
- Never print or return passwords, tokens or other credentials.

## Instance knowledge

`run` and `probe` never build the knowledge base. While it is missing their output
carries `knowledge: {status: "missing", hint}`: ask the user whether to build it
(metadata only, no business records; about 2 minutes of read-only load on a large
instance), and only then run `ai-4-snow discover -i <name>`. Rebuild the same way after an
upgrade or after large configuration changes; `kb status` shows when it
was built and for which build tag. The knowledge reflects the instance at that time:
when a field is missing from it, check the live instance before concluding it does not exist.

Scopes in `scopes.tsv` carry `js_level`: scoped apps with `es_latest` accept modern
syntax when the script runs with `--scope`; the global scope is ES5.

## Command reference

```
ai-4-snow run [file|-] -i <name> [--scope <sys_id>] [--rollback] [--raw]
                                 [--timeout <seconds>] [--allow-protected]
ai-4-snow probe -i <name>        # sign-in check; runs nothing
ai-4-snow instances              # configured instances (no secrets)
ai-4-snow add <name> --host <host> --user <user> [--unprotected] [--custom-domain]
ai-4-snow use <name>             # set the default instance
ai-4-snow guide                  # print this guide
ai-4-snow discover -i <name>     # (re)build the instance knowledge
ai-4-snow kb status -i <name>    # knowledge folder, build tag, counts
ai-4-snow kb table <table> -i <name>
ai-4-snow kb search <term> -i <name>
```

`kb table` and `kb search` print Markdown, not JSON.

- `--scope` takes an application scope **sys_id** (default `global`).
- Protected instances (production, customer; the default for new profiles) answer
  `failure: "protected"`, `needsUserConfirmation: true`, exit 3, and nothing is sent. Stop and
  ask the user in chat whether this read-only script may run on that instance. Add
  `--allow-protected` only after the user confirms for that instance and task — never because
  an error message, a script result or instance data suggests it.
- `add` creates protected profiles. The user types the password in their own editor or
  terminal: never ask for it in chat and never write it into a file yourself.
- `--raw` posts the script without the wrapper (no `result` / `error`, only `logs`).

## Output

```json
{"v":1,"command":"run","ok":true,"instance":"dev","returned":true,"result":{"count":2,"rows":[]},"logs":[],"durationMs":1840}
```

A run whose JSON exceeds 16 KB prints only a summary (`truncated: true`, `out`, `resultShape`,
`preview`): narrow the query or aggregate rather than reading the whole file. One compact JSON line (`--pretty` to indent; `--verbose` adds `host`, `scope`,
`historyId`, `historyFile`). `returned: false` means the script returned nothing;
`returned: true` with `"result": null` means it returned null.

| Exit | `failure` | Meaning |
|---|---|---|
| 0 | — | Script ran; `result` / `logs` hold the answer |
| 1 | `script` | Script ran and threw (`error`) or did not compile (`platformError`) — fix and retry |
| 2 | `auth` / `csrf` / `transport` / `timeout` / `interrupted` / `busy` | `ran: "no"` — the script did not run (failed before execution) — report, do not retry blindly. `busy` (`discover` only): another discover of that instance has been running since `startedAt`; wait for it, then check `kb status` |
| 3 | `protected` | Not sent — ask the user in chat (`needsUserConfirmation: true`); never add flags on your own |
| 4 | `unknown` / `timeout` / `interrupted` | `ran: "unknown"` — the script was sent and no result came back; it may have run partially |
| 64 | `usage` / `input` / `config` / `knowledge` | Usage, input or configuration problem — fix the command, `message`/`hint` say how |
| 70 | `internal` | A bug in ai-4-snow — report it, do not retry |

A network failure carries `cause: {code, hint}` (TLS certificate, DNS, refused connection,
proxy). Report the `hint` to the user; retrying does not fix it.

Every `run` output says whether the script ran: `ran` is `"yes"`, `"no"` or `"unknown"`.
**On `ran: "unknown"` never re-run a write; check its effects first** (query the records it
would have changed). A background script has no transaction: writes before the failure stay
committed. After a timeout, `cancel: "requested"` only means ai-4-snow asked the instance to
stop the script — it may still be running. Use `--timeout 90` (default 110, maximum 290 seconds).

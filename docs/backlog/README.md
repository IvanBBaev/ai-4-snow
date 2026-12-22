# Backlog status files

One file per backlog item and owner decision, named `<ID>.md`. It is the source of truth for the
item's status and planning fields (OD-26). The specification of an item stays in
[BACKLOG.md](../BACKLOG.md); the table in [ROADMAP.md](../ROADMAP.md#work-items-claimable) is
generated from these files.

## Fields

A front matter of `key: value` lines, every field present but `jobs`, lists comma-separated; `—`
or an empty value means none.

| Field | Values |
|---|---|
| `id` | `B-123`, `OD-12`, `FIX-001`, `CHORE-001`; the file name |
| `title` | the item's title, as in its spec heading; it ends in `(WORKING-NAME)` when the item has one, which is how a decision's Affects line may name it |
| `status` | `todo`, `blocked-owner`, `parked (<reason>)`, `done <sha>` (the short sha of the `<ID>: …` implementation commit), `decided <date>` (decisions only) |
| `wave` | `W0`…`W9` (W9: the story epic, OD-49), `I2`, `OD`, `FIX`, `CHORE` |
| `lane` | `PLAN`, `INFRA`, `CORE`, `DATA`, `KNOWLEDGE`, `ANALYZER`, `WRAPPER`, `AGENT`, `DOCS`, `PDI`, `STORY` (the story epic, OD-49); WIP limits in [lanes.json](lanes.json) |
| `milestone` | in delivery order: `0.9-internal` (no input from the owner), `story-v1` (the first story: rung-0 offline, then rung-1 on the owner's PDI; OD-68), `0.9-preview` (the testers' preview), `1.0`, `1.1` (Gate B, company instances), `1.x` (OD-27, OD-39, OD-51, OD-59); merged items count as `0.9-internal` |
| `priority` | `1` (first) to `3` |
| `depends` | IDs that must be `done` (a decision: `decided`); `milestone:<m>` means every other item of that milestone is done or parked (OD-75 E15-Q11) |
| `protection` | the protective counterparts of an item that keeps, stores or shows more data, or grants more permission; they are in `depends` too, and the table says `waits for protection` until they are done |
| `decisions` | the owner decisions the item implements |
| `jobs` | optional: the migration jobs of the MCP landscape the item delivers, `J1`…`J11` (OD-48: J1 live data, J2 schema, J3 code and automation, J4 compare and promote, J5 safe changes, J6 service desk, J7 inner loop, J8 operate, J9 persist knowledge, J10 several instances, J11 enterprise sign-in); each job once, never on a decision; written after `decisions`, and only when not empty (OD-60, B-158) |
| `touches` | the files the item changes, for planning parallel work |
| `review` | `security` or `contract`: an independent review before merge (OD-26); `global`: runs alone, nothing else in flight; `standard` |
| `stability` | `stable`; `volatile` when its decision may change in the next review iteration |
| `spec` | the link target of the specification, relative to `docs/` |

Change a field by hand, then run `node scripts/backlog.mjs table --write` and commit both:
`npm test` fails when the table and the files disagree, or when a field, a dependency or a
protection is wrong.

## Outcome

An item writes its outcome here, after the specification line, in the commit that does the
work, and never in DECISIONS.md (OD-57): a section `## Outcome` with **Status**, **Decision**,
**Reason** and **Source**, the shape the outcomes in DECISIONS.md have. `done` and
`table --write` rewrite only the front matter and keep everything after that line (FIX-031);
B-133 later builds the index of outcomes.

## Names in a decision's Affects line

Every name in a decision's `Affects:` line leads to a status file or says why not (OD-57, I4-Q25;
B-143). `check` reads the R and OD entries of the log with `readLog` in
[`scripts/decisions.mjs`](../../scripts/decisions.mjs) (from `docs/decisions/` once B-155 splits
the log) and collects from each Affects line, wrapped lines included; each sub-bullet of the
field is read on its own:

- item IDs: `B-`, `FIX-` or `CHORE-` and digits;
- working names: capitals and digits with at least one hyphen and an optional lower-case suffix
  (`CI-TIER`, `B-409a`);
- every entry of a "Not filed (…):" or "Not filed on `main` yet …:" list, which ends with its
  sentence, at a semicolon or with its sub-bullet, and splits on commas and "and"; a head with
  nothing after its colon takes the sub-bullets nested below it, each an entry read on its own (none: the phrase
  "an empty Not filed list"). An entry is its name without its
  gloss, the parenthetical groups (`FOO-BAR (the frame part)` is FOO-BAR); a name with a version
  keeps it (`FAKE-D8 v1`); a description whose only gloss is one working name is that name (`the
  frame gate (FRAME-GATE-2)` is FRAME-GATE-2), which a title or an alias may resolve but never a
  rule id. An item ID in a gloss, or an old one with a letter suffix (`B-409b`), names an item
  that already exists, never the entry. Otherwise, or when the name is a label the gloss
  explains, or a bare label, the whole entry is a phrase ("the table-access check"), which only an
  alias or an entry of affects.json resolves. An entry's own name is work to file, so an analyzer
  rule of that name never resolves it (OD-54 lists CORR-UPDATE-UNLOADED, which is also a rule id).

Labels (`OD-`, `R-`, `I3-U…`, `I4-Q…`, `I4-PLAT-…`, the epochs' `E1-…`…`E17-…`, the registers'
`KG-nn` and `PF-nn`, [OPEN-QUESTIONS.md](../OPEN-QUESTIONS.md)'s `Q-nnn` and `A-nnn`, and the senior
review's findings `ARCH-`, `ENG-`, `AGT-`, `QA-`, `PRD-`, `SAN-` and `KNW-` with digits), the analyzer's
rule ids (`WRITE-SECURITY-TABLE`), code spans, `[amended by …]` markers and the owner's clause
("The owner: …", owner actions to the end of its sub-bullet, or of the field when it has none)
hold no names. A name resolves through:

1. a status file with that ID;
2. a title ending in `(WORKING-NAME)`;
3. an alias in [affects.json](affects.json): `"aliases": { "<name>": ["<ID>", …] }`, any name, prose
   included, to the IDs that carry it;
4. a `notItems` entry, `{ "name", "decision", "why" }`: a document, a register or a field of that
   decision, with why it is no item;
5. a `deferred` entry, `{ "name", "decision", "reason" }`, whose reason quotes the decision's
   deferring words in double quotes.

A versioned name, `NAME vN`, leads only to its version: through an alias, a title ending in
`(NAME-VN)` (`FAKE-D8 v1` and `(FAKE-D8-V1)`), or a title ending in `(NAME)` that names `vN`
(`` `ai4snow.policy` v0: … (POLICY-KEYS) `` carries POLICY-KEYS v0); an earlier version's item
does not carry it.

A name nothing resolves fails `check` at once, unless its decision lists it as not filed; then it
fails from the seventh day after the decision's `decided <date>` (a decision of 2026-12-13 fails
on 2026-12-20). The clock is the checked commit's committer date, so a commit's verdict never
changes, and `--date` sets another. Each failure names the decision, the name and the dates.
Stale entries fail too: an alias whose item is missing, or whose IDs a status file or a title
already gives; a `notItems` or `deferred` name that a status file or a title now carries; a
`deferred` reason whose quote is not in its decision; and an entry that no Affects line names. A
decision's own commit files its names, gives the titles their working names, or adds the entries.

## Migration jobs

The `jobs:` fields are the data behind the migration guide's table of jobs (OD-48 Q11, OD-60
I4-U22). `node scripts/backlog.mjs jobs --json` prints, for each job `J1`…`J11` in that order,
the items that name it with their status, milestone and priority:
`{ "jobs": [{ "id": "J3", "items": [{ "id": "B-615", "status": "todo", "milestone": "0.9-preview", "priority": "2" }] }] }`;
B-440's `scripts/jobs-table.mjs` reads it. When `eval/jobs.json` exists, `check` reads its
`"jobs"` list of objects, each with an `"id"` and, where it lists them, the job's `"items"` (IDs);
for each job with `items`, that list and the `jobs:` fields must agree both ways, and each
difference fails with the job and the item. A job without `items` is not compared; an unknown or
repeated job, an item without a status file, or a file of another shape fails.

## Commands

| Command | What it does |
|---|---|
| `node scripts/backlog.mjs ready [--lane <lane>]` | the claimable items, in the order to take them |
| `node scripts/backlog.mjs claim <ID> [--dir <folder>]` | pushes `wp/<id>` at `origin/main` (rejected when the branch exists), then adds the worktree `~/Development/_branches/ai-4-snow-<id>` |
| `node scripts/backlog.mjs release <ID>` | deletes a claim branch that has no commits |
| `node scripts/backlog.mjs status [ID]` | open items, or one item, with dependencies and live claims |
| `node scripts/backlog.mjs done <ID>` | on the item's branch: `status: done <sha>`, the table, and the commit `<ID>: mark done` (amended when it is already the tip) |
| `node scripts/backlog.mjs table [--write]` | prints or writes the ROADMAP table |
| `node scripts/backlog.mjs jobs [--json]` | per migration job, the items whose `jobs:` field names it, with status, milestone and priority |
| `node scripts/backlog.mjs check [--date <YYYY-MM-DD>]` | validates the files, the table, the names in decisions' Affects lines and the jobs of `eval/jobs.json`, as the test does; the clock is HEAD's committer date, and `--date` sets another (a date, or `today`, in the local zone) |

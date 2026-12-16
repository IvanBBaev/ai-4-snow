# Backlog status files

One file per backlog item and owner decision, named `<ID>.md`. It is the source of truth for the
item's status and planning fields (OD-26). The specification of an item stays in
[BACKLOG.md](../BACKLOG.md); the table in [ROADMAP.md](../ROADMAP.md#work-items-claimable) is
generated from these files.

## Fields

A front matter of `key: value` lines, every field present, lists comma-separated; `—` or an empty
value means none.

| Field | Values |
|---|---|
| `id` | `B-123`, `OD-12`, `FIX-001`, `CHORE-001`; the file name |
| `title` | the item's title, as in its spec heading |
| `status` | `todo`, `blocked-owner`, `parked (<reason>)`, `done <sha>` (the short sha of the `<ID>: …` implementation commit), `decided <date>` (decisions only) |
| `wave` | `W0`…`W9` (W9: the story epic, OD-49), `I2`, `OD`, `FIX`, `CHORE` |
| `lane` | `PLAN`, `INFRA`, `CORE`, `DATA`, `KNOWLEDGE`, `ANALYZER`, `WRAPPER`, `AGENT`, `DOCS`, `PDI`, `STORY` (the story epic, OD-49); WIP limits in [lanes.json](lanes.json) |
| `milestone` | in delivery order: `0.9-internal` (no input from the owner), `story-v1` (the first story: rung-0 offline, then rung-1 on the owner's PDI; OD-68), `0.9-preview` (the testers' preview), `1.0`, `1.1` (Gate B, company instances), `1.x` (OD-27, OD-39, OD-51, OD-59); merged items count as `0.9-internal` |
| `priority` | `1` (first) to `3` |
| `depends` | IDs that must be `done` (a decision: `decided`); `milestone:<m>` means every other item of that milestone is done or parked (OD-75 E15-Q11) |
| `protection` | the protective counterparts of an item that keeps, stores or shows more data, or grants more permission; they are in `depends` too, and the table says `waits for protection` until they are done |
| `decisions` | the owner decisions the item implements |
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

## Commands

| Command | What it does |
|---|---|
| `node scripts/backlog.mjs ready [--lane <lane>]` | the claimable items, in the order to take them |
| `node scripts/backlog.mjs claim <ID> [--dir <folder>]` | pushes `wp/<id>` at `origin/main` (rejected when the branch exists), then adds the worktree `~/Development/_branches/ai-4-snow-<id>` |
| `node scripts/backlog.mjs release <ID>` | deletes a claim branch that has no commits |
| `node scripts/backlog.mjs status [ID]` | open items, or one item, with dependencies and live claims |
| `node scripts/backlog.mjs done <ID>` | on the item's branch: `status: done <sha>`, the table, and the commit `<ID>: mark done` (amended when it is already the tip) |
| `node scripts/backlog.mjs table [--write]` | prints or writes the ROADMAP table |
| `node scripts/backlog.mjs check` | validates the files and the table, as the test does |

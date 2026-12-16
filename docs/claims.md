# Claims register

What ai-4-snow says about itself, and where each statement stands (OD-29 Q11, OD-60 I4-Q34 and
I4-U14). B-512 starts the register with its `never` rows, the retired words (C-24 in the
iteration-4 panel's list), and its `required` rows; B-521 completes it with every claim, its
status and its evidence. `test/retired-claims.test.js` checks the rows below in their places.

The places: README, the npm description (`package.json`'s `description`), `--help` (the CLI's
and every command's), the SKILL (`skills/ai-4-snow/SKILL.md`), SECURITY.md, `docs/agents.md`,
`docs/threat-model.md`, the recipes (`ai-4-snow agent recipe <agent>`) and the schemas
(`schemas/*.json`).

## Never: the retired words (C-24)

A phrase matches whole words in any case, across line breaks, emphasis and code spans. It may
stand inside one of its exceptions. A row with items under "Until" holds until every one of them
has a status file in `docs/backlog/` that says done: an open, parked or missing item keeps the
row. Each phrase is replaced by what the code does.

| Row | Phrases | Except in | Until | Instead: what the code does |
|---|---|---|---|---|
| C-24a | `audited` | | | "attributed and journaled": every script the CLI posts ends with a trailer that names the command, its run id, reason and ticket; the instance keeps the script and its result in its execution history (L-04), and the CLI keeps a local journal (OD-15) |
| C-24b | `audit trail` | | | "journal": the local history keeps every entry until a person changes or purges it, and people may edit it (OD-15) |
| C-24c | `audit log` | `not an audit log` | | "journal"; neither the journal nor a report built from it is an audit log |
| C-24d | `explicit consent for every change` | | | "explicit write flags in a command the harness shows": a write needs `--write --reason`, a tier-X effect `--allow <rule>`, and a person sees them where the harness asks before it runs a command (B-435) |
| C-24e | `sanitised`, `sanitized` | | | what is masked: secret values in output become `[REDACTED:secret]` (B-216, B-250); `--reason` and `--ticket` are flattened to one line of at most 120 characters, and their secrets are masked by name and shape in the trailer and the journal, as those of the journal's kept script are (B-276); on `confidential` a person's values in the knowledge's conditions (`[REDACTED:person]`) and the e-mail addresses in the kept script (`<email>`), nothing else of a person (B-292); a bare secret in free text, under no secret-named key and in no credential's shape, stays |
| C-24f | `story audit`, `ai-4-snow audit`, `audit export` | | | the checks by their names: `story verify`, whose CHECK read reconciles a story with the instance, coming (B-918); hash chains and an export are not built (OD-15) |
| C-24g | `governance` | `Scripting Governance` | | never the name of a feature; ServiceNow's Scripting Governance keeps its name, and ai-4-snow's controls are named by what they do |
| C-24h | `governed` | | B-913, B-914 | "human-controlled" (OD-29); once the signed approvals are on `main`, B-521 allows "governed" only with "a person approves; the CLI enforces", and never next to Scripting Governance |

## Required

| Row | Text | Places |
|---|---|---|
| C-22 | Not affiliated with or endorsed by ServiceNow, Inc.; ServiceNow is a trademark of ServiceNow, Inc. | README's first screen (its text before the first `## ` heading), the npm description, SECURITY.md |

The descriptions follow OD-29 and OD-60 (I4-Q34):

- The npm description, README's opening line and the SKILL's description start with
  "ServiceNow" or "For ServiceNow".
- The npm description and README's opening line say "human-controlled" until the owner records
  the headline under OD-03 (B-521).
- "Successor" stands only in a sentence about the predecessor or about development work: the
  sentence names the predecessor or a backlog item.

## Status texts

In README, SECURITY.md, `docs/**/*.md` (the threat model included; not `docs/reviews/`,
`docs/archive/` or `docs/DECISIONS.md`, whose entries are final and record the status of their
date), the SKILL and `--help`, every "planned (…)", "not implemented yet (…)" or
"coming (…)" that names backlog items names open ones, and every "OD-nn is open" (also with a
parenthetical after the ID, or "stays" or "remains" open) or "an open owner decision (OD-nn)"
names an open decision, by the status files in `docs/backlog/` (a parked item is not open). A
phrase in quotation marks is a mention, and "OD-nn is open" after "while", "until", "unless",
"if" or "as long as" is a condition: neither is a status, and neither is checked.

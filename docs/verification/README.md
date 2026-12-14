# Verification

## The platform-facts register

[platform-facts.md](platform-facts.md) holds, one row per fact, what the code, the guide and the
fake Glide runtime may assume about the platform (OD-28 Q7, F1). It comes before the archive, and
the facts seen on the validation instance are rewritten into it by hand (OD-39 C17); every fact
seen on an employer instance is recorded there as `provisional` (OD-63 E3-Q1; B-990).
[`test/platform-facts.test.js`](../../test/platform-facts.test.js) checks its format.

### Rules

1. Rows are written by hand, never copied from result files: the fact and its result are restated
   in the writer's own words (OD-28 F1; OD-39 C17).
2. Every row is in register form: its result opens with
   `observed on one instance of family <family>` (OD-28; OD-58 I4-Q29), the family written plain.
   No row names an instance, a host, an employer or a user, or narrates a use: who ran what, when
   or why. An assumption, a fact that a stricter check rests on before anyone has observed it
   (FIX-096), has a form of its own: its result is `not observed: assumed by <item>` and nothing
   else, every field of a probe, the family, the patch and the source included, reads `none`, and
   its date is the day it was written. It is always `provisional`. A fact that any instance has
   shown is no assumption: its first observation replaces the row's result and fields.
3. A result holds counts, booleans and formats only, never a value of the instance's records, such
   as a sys_id or a name. The platform's own names (tables, fields, properties, methods, codes)
   are not identifiers.
4. A field the probe lacks reads `none`: a generated script, its hash, an oracle or a control
   probe, and so does a value no record of the probe holds (the CLI commit, the domain separation,
   the session's zone). Only a `provisional` row may hold `none`.
5. A `provisional` row gates nothing: no switch, criterion or conformance case rests on it, and
   its `gates` cell reads `nothing`. A check that rests on an assumption may only refuse more.
6. A fact seen on an employer instance is `provisional` until a PDI observes it (OD-58 I4-Q30,
   OD-61 E1-SF-4, OD-63 E3-Q1): a row whose sources are only `validation` or `employer` reads
   `provisional` until a `pdi` observation lifts it, and RO-2, RO-5 and RO-6, which no PDI can
   repeat, stay `provisional`. Each row records its `source`, and whether that is `validation` or
   `employer` only the analysis session knows (B-990).
7. An id is never reused or renumbered: markers in the code cite it (B-137).

### The window

One line above the fact table reads `Employer instances are no longer used: D6 ended 2026-12-13;
their facts stay provisional until a PDI observes them` (OD-63 E3-Q1; OD-58 I4-Q30), written once
with B-990's rows and before B-125's cleanup. It counts no instance and names no family, and says
nothing else: no reason, instance, host, employer, user, account of use or of the cleanup.

The window ended: no employer instance is used any more, the lead's probes RO-1…RO-6 and R1…R6
included, and facts come from PDIs only. Reopening any employer instance needs the instance
owner's written authorisation and a decision epoch, which would re-specify the line. There is no
paused or resumed state and no date check, as nothing expires any more.

### Columns

| Column | What it holds |
|---|---|
| `id` | `PF-<area>-<n>`, with `n` counted from 1 in each of OD-28's areas (Q7): `a` operational facts and the footprint, `b` the parser and the markers, `c` Glide semantics by area and family, `d` what only a PDI may show (writes, capture, scoped runs, cancel, MFA, the compile texts, XML-import times, a live "partial = full") |
| `fact` | what was observed, or is assumed |
| `generator` | the id of the script generated from the shipped code (B-137's `fact-script`), or `none` for a hand-written probe |
| `script sha256` | the sha256 of each script the row rests on, comma-separated, or `none` |
| `CLI commit` | the commit of the CLI the probe ran with (with several scripts, that of the first one listed), or `none` |
| `oracle` | the expected outcome, written before the run, or `none` |
| `control` | the control probe that tells the outcomes apart, or `none` |
| `result` | `observed on one instance of family <family>: …`, or `not observed: assumed by <item>` for an assumption, without identifiers |
| `family`, `patch` | the release family and its patch, or `none` for an assumption |
| `domain separation` | the instance's configuration as `glide.sys.domain.partitioning` read on the row's date (`property true` or `property false`), or `none` |
| `session zone` | the time zone of the session the probe ran in, or `none` |
| `date` | the day of the observation, or the day an assumption was written, `YYYY-MM-DD` |
| `status` | `provisional`, `observed`, `verified-family` or `contradicted` |
| `source` | `validation` (the validation instance), `employer` (another employer instance) or `pdi`; a comma-separated list when several observed the fact; `none` for an assumption |
| `gates` | what the fact gates (a switch, a marker, a conformance case), or `nothing` |

### Statuses

- `provisional`: seen without a generated script, an oracle and a control, or only on an employer
  instance, or an assumption nobody has observed (rule 2). It gates nothing until a PDI observes the fact again (B-138, B-139, B-140, B-145).
- `observed`: a script generated from the shipped code, with its oracle and a control probe that
  told the outcomes apart, saw it on one instance (OD-28 Q7: a hand-written probe alone never
  makes a finding). Each observed fact gets its conformance case in the fake runtime, and its
  switches are raised for that family only.
- `verified-family`: confirmed for the family on a PDI, in agreement with every earlier
  observation (B-138, B-139, B-141).
- `contradicted`: observations of the family disagree; both rows stay, and what the fact would
  gate stays off for the family that disagrees (B-139).

### A check

What a check may be (OD-28 Q7, F1), on a PDI of a supported family, Yokohama and later with the
UI in English (OD-06, E5-Q3):

- Its script is generated from the shipped code by `scripts/fact-script.mjs`: today `pageScript`
  and `INSTANCE_SCRIPT`, which `run` wraps in the wrapper and the prelude's slots
  (`src/prelude/`, B-279), so every run observes those too. A hand-written probe alone never
  makes a finding.
- Its oracle, the expected outcome, and its control, the probe that tells the outcomes apart, are
  fixed in its entry before the run, and the role that owns the area reviews them.
- The script passes `check` (a read: `mode: read`, `decision: pass`; a control the analyzer
  blocks is sent with `--force`, on a PDI only), then `run --dry-run`, and is read line by line
  before it is sent. A write runs only on scratch records created and deleted in the run (B-140,
  B-145).
- A run leaves its script, its trailer and its result in the instance's execution history, so a
  script returns counts, booleans and metadata only, a `--reason` or `--ticket` is neutral, and
  only the CLI's own rows of execution history are read.

```sh
npm run build
node scripts/fact-script.mjs --list         # the entries and the rows each observes
node scripts/fact-script.mjs page-first     # its script, sha256, oracle and control
mkdir -p .ai4snow && node scripts/fact-script.mjs page-first --script > .ai4snow/fact.js
```

The last line writes the script alone into the git-ignored `.ai4snow/` folder, where `check`
reads it (OD-37).

### The generator columns

- `generator` names one or more `fact` entries of `fact-script` whose rows include the row's id.
  A `control` entry is never a row's generator, and a hand-written probe has no entry, so a row
  without a generated script stays `provisional` (rule 4).
- `script sha256` holds the sha256 `fact-script` printed for each script the row rests on, its
  generators' first: `check` reports the same value as `scriptHash` for that file. A change to
  the shipped code changes the hash; the row keeps the one it ran with, of its `CLI commit`.
- `oracle` and `control` restate the entry's in the writer's own words (rule 1).
- An item adds the entry of its fact with the shipped code that runs it, before the run, and the
  row's id to the entry's rows when it writes the row (B-138, B-139, B-140, B-145, B-146). A fact
  checked inside the wrapper runs with a slot of `src/prelude/`, and the item that fills the slot
  adds its entry.

### Markers and conformance cases

A comment in `src/` that says `provisional`, `unverified` or `verified: false` names the rows it
rests on: `verify: PF-c-37`, or `verify: PF-a-10, PF-b-3`. A fact no row holds yet is
`unobserved` and names the item that observes it, `unobserved: B-138`, and no comment points to
a parked item. The analyzer's `verified` flags in `src/analyzer/data/` are switches, which B-139
and B-140 raise per family (OD-61 E1-B-281). `test/platform-facts.test.js` checks the markers,
the generator columns and `fact-script`'s output.
[`test/fake-glide-conformance.test.js`](../../test/fake-glide-conformance.test.js) holds one case
per fact the fake runtime follows, first implicit grouping, `getValue` in UTC, the content of
execution history and the print prefix (OD-28); a case gates once its row is `observed` or
`verified-family`, and runs as a todo before (rule 5).

## The cut checklists

[cut-0.9-internal.md](cut-0.9-internal.md) is the checklist of milestone 0.9-internal (OD-39 C18;
OD-68 E8-Q1, E8-Q3): one line per kept C18 line, each linked at the cut to its artifact on the cut
SHA, and the mark. `node scripts/backlog.mjs cut 0.9-internal --final` checks it and prints the
cut SHA (FIX-215).

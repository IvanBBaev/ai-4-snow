# The 0.9-internal cut

The checklist of milestone 0.9-internal (OD-39 C18; OD-68 E8-Q1, E8-Q3; B-513). It has one line per
C18 line that OD-68 keeps, one per place of the never list's four, CI's line, where the cut runs and
the `story` verbs' refusal, and the lines that OD-68 (E8-Q8) and OD-75 (E15-Q5) add. Each line
starts `open`; at the cut, B-513 replaces `open` with the line's artifacts on the cut SHA: a done
item's status file or commit, a test, a report, a CI run. A C18 line whose item left the milestone is
a known issue with its new milestone, never a line here (OD-68 E8-Q1). B-513 also records the history
files' markers and the owner's step after the cut (its steps 9 and 11).

`node scripts/backlog.mjs cut 0.9-internal [--final]` checks the checklist (FIX-215):

- Every item of the milestone is done or parked. It lists the parked items with their reasons, and a
  parked item merged into others passes only once each of them is done (OD-75 E15-Q11). B-513
  closes the milestone and runs the check, so it is the one item left out.
- Every line links at least one artifact, and each is present: a file the repository tracks, the
  status file of a done item, a commit of the cut SHA's history, or a run of this repository's CI,
  which is checked by its address only. A results file under `eval/baselines/` must also have passed
  in full.
- With `--final`, every done SHA is also its item's work commit inside the cut SHA's history: its
  own `<ID>: …` commit, or a dependency's work commit whose closing parenthesis names it, where its
  code landed; never a `mark done`, review record or Outcome commit. A done SHA from before a later
  rebase fails, naming the commit of its subject that landed.

It prints the cut SHA, the commit of `main` that the branch stands on, which the mark records. It
reads the committed files and the whole history, so it refuses a working tree that is not clean and
a shallow clone. A symbolic link is no artifact.

## Lines

| Line | What holds | Artifacts |
|---|---|---|
| U1–U19 | Iteration 2's U1–U19 closed: U1, U2 B-250; U3 B-251; U4 B-275; U5 B-252, B-239, B-276; U6 B-253; U7 B-255; U8 B-232; U9 B-257, B-277; U10 B-254, B-238; U11 B-256; U12, U16 B-227; U13, U18 B-512; U14 the filed items; U15 B-278; U17 B-415; U19 B-126 | open |
| B-227 | Protected profiles are read-only, with a ticket (OD-30) | open |
| B-229 | The data class: the pure policy and its configuration (OD-31); B-230 and B-271 are known issues | open |
| B-279 | CONTRACT-V2: one precondition mechanism proven by the run's nonce, and the outcome invariants at every exit (OD-32) | open |
| CI | B-128's full matrix, through the nightly dispatched on the cut SHA (OD-38; OD-68 E8-Q1); B-159 left with rung-0, and MERGE-SCRIPT (B-119) is a known issue | open |
| Developer corpus | 0 blocks on the developer negative corpus, scoped `global.` idioms included (B-234) | open |
| `--out` | `--out` never overwrites or follows a link (B-238) | open |
| FIX-032 | A replaced build under an older masking is deleted, and recorded, by the first asking command once the pointer is an hour old (OD-62 E2-Q1, E2-Q2) | open |
| Known issues and exit criteria | `known-issues.md` lists each known issue with its item, its effect and a workaround, and B-513's exit criteria hold | open |
| Never list: `before()` | B-034: `before()` loads the never list; its golden test, "golden: the copy in the committed write-mode wrapper agrees with never-v1.json", in `test/prelude/never.test.js` | open |
| Never list: TableUtils | B-035: `TableUtils.drop()`, `dropAndClean()` and `dropTableAndExtensions()` are WRITE-SCHEMA (X), refused on protected profiles and never in a frame; `test/cli/never-list-drop.test.js` | open |
| Never list: a table named at run time | B-036: a write to a table named at run time is X outside a frame and refused in one (WRITE-UNRESOLVED-TABLE); `test/analyzer/unresolved-table.test.js` | open |
| Never list: an unloaded record | B-037: `update()` or `deleteRecord()` on a record nothing loaded blocks a write (CORR-UPDATE-UNLOADED); `test/analyzer/update-unloaded.test.js` | open |
| Where the cut runs | PDIs only (OD-63 E3-Q1) | open |
| The `story` verbs | Every `story` verb refuses as not built: "without deps.story every story entry refuses not-built B-930 with zero requests" in `test/cli/story.test.js` | open |
| Review records | The approving records of the reviewed items merged before B-120 (OD-68 E8-Q8) | open |
| Cold start | FIX-138's reference figures measured again on the cut SHA, with the full tier and the nightly (SAN-25; OD-75 E15-Q5) | open |

## The mark

B-513 fills the mark at the cut (OD-68 E8-Q3): no tag, no release and no version change.

- Cut SHA: open
- Full tier on the cut SHA: open
- Nightly on the cut SHA: open
- `npm pack` integrity at the cut SHA: open

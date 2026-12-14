# Review records

OD-26 (Q31, as amended): an item that changes a safety or contract path (analyzer, wrapper,
parser, output, cancel, transport, masking, data class, isolation, formats, and since iteration 2
also agent install, recipes, script input and doctor) merges only after an independent review, not
by its implementer. B-120 makes that a CI check (OD-38 C16).

## When a record is needed

The `review` job of CI (`node scripts/review-gate.mjs check`) runs on every `wp/**` branch and pull
request. The branch's items are the one its name gives (`wp/<id>` or `wp/<id>-<suffix>`) and every
item whose status file its commits mark `done`, so a misnamed branch or a pull request from a
fork's `main` is checked once it marks its item done. Only a status that was not `done …` at the
merge base marks its item: a `done <sha>` corrected to another sha marks nothing. The job needs an
item's `<ID>.md` here when either holds:

- the item's `review` class, in its status file, is `security` or `contract`;
- the branch's diff touches a path in [review-paths.txt](review-paths.txt), whatever the item's
  class (FIX and CHORE items too); then every item of the branch needs its record, and a branch
  with no item fails.

The class and the list count as they are on the branch and at its merge base with `main`, so a
branch cannot lower either for itself. A docs-only change, or one outside the listed paths by an
item of another class, needs none. A branch that names no item and marks none done is checked for
listed paths only, so a Dependabot pull request for npm stays green, while one for GitHub Actions
changes `.github/workflows/**`, a listed path, and fails until a CHORE item carries it. Work that
lands without an item meets its item's class only when the item is marked done, and B-119's merge
script, running `main`'s gate, closes that gap.

On `main` itself (a push, or a dispatch), whose HEAD is in `main`, the job only lints the records.
On any other ref, a HEAD already in `main` fails: it has landed, and its review was due on its
branch before. A claim push runs no job at all, as CI's plan skips it.

The list holds the enforcement chain too: itself, the gate, the workflows, `scripts/ci-tier.mjs`,
`scripts/ci-audit.mjs` and `test/repo-hygiene.test.js`. CI runs the branch's own copy of the gate
and the workflows, so a branch that changes them answers only through its record: that is the
limit until B-119's merge script runs `main`'s gate.

## The record

Copy [TEMPLATE.md](TEMPLATE.md) to `<ID>.md` on the item's branch and commit it before the last CI
run. The job fails, saying what is missing, unless the record:

- has the template's fields: item, class, paths, reviewer, reviewed commit, reviewed patch-id,
  verdict, and a table of rounds with each round's patch-id, findings and resolutions;
- has the Reviewer field `independent review (not the implementer)`, exactly, and no field beyond
  the template's eight, none that names an author or a reviewer (Implementer, Author, Co-author,
  Reviewers, "… by", "…-by") least of all: a record names no tool, model, session or person,
  neither as the author nor as the reviewer (the owner's rule:
  [Authorship](../../CONTRIBUTING.md#authorship-no-trace-of-who-or-what-wrote-the-work));
- ends in `approve`;
- carries the branch's current patch-id, which `node scripts/review-gate.mjs patch-id` prints: the
  diff from the merge base with `main`, without the items' status files, their records and the
  generated `docs/ROADMAP.md`, through `git patch-id --verbatim`. Every byte of the changed lines,
  their context and the file names counts, whitespace included; only line numbers do not. The
  diff's options are pinned, so the reviewer's git configuration and CI's give the same one.
  `patch-id` refuses a branch with no item (exit 64): pass `--branch wp/<id>`.

Committing the record and `backlog.mjs done` keep the patch-id, and so does a clean rebase unless
`main` changed a line next to a change (shifted line numbers do not count). A resolved conflict or
a later fix, whitespace alone included, changes it: the job then fails until a delta round reviews
the change, its row and the reviewed fields carrying the new patch-id. An unfixed bypass is named,
never reproduced.

The lint (`node scripts/review-gate.mjs lint`, run by `npm test`, so on every branch and nightly on
`main`) checks every file here: a record on the template's fields, and `review-paths.txt`'s
syntax. A record's Class is the item's review class (`security`, `contract`, `standard` or
`global`), or the class of the listed paths that need it. The records on `main` before B-120
(`LEGACY_RECORDS` in the script) keep their older form: an item record its item and paths,
reviewer, verdict and a table of rounds, a RETRO record its reviewer, verdict and patch-id; that
list only shrinks. A later branch of such an item rewrites its record on the template, whose
Template field holds it to the template.

`RETRO-<sha>.md` records the retroactive review of a commit that reached `main` without one
(OD-38 C16): the commit, its reviewed patch-id, the findings, and for each finding whether it is
still live on `main` and which item or `FIX-nnn` handles it. A new one has the same Reviewer field,
`independent review (not the implementer)`, and no field that names an author or a reviewer
(Implementer, Author, Co-author, Reviewers, "… by", "…-by").

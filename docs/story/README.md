# The story epic

The epic page for Story v1 (OD-45, OD-49). [story-v1.md](story-v1.md) is the normative specification;
[DECISIONS.md](../DECISIONS.md) wins where they differ. B-901 completes this page: the goal, the ladder,
the items in order, the integrator and the gate list.

## Direction D8's four rules

Worded once for README, SECURITY.md and `guide story` (story-v1 §16; OD-29; OD-52 I4-F2). Each is an
invariant test over every run of the walking skeleton ([invariants.test.js](../../test/story/invariants.test.js)):

1. The person approves the story's plan and frame with a signature; without it nothing is written.
2. Before every phase with changes the CLI shows exactly what will change and the person signs it; the person
   chooses how often (per step in v1), never zero.
3. The person can stop at any time, and only the person resumes; everything is in the journal and, where
   possible, reversible.
4. Nothing outside the signed frame without a new signature; protected and production instances never.

I4-F1's core joins them: one engine applies every card, the never list holds in code, the journal holds no
value, and frames open on `synthetic` instances only.

## A step's name

A step's name is its change set's file name without `.json` (FIX-236). The agent writes the change set as
`changes/<step>.json` in the story's folder (`.ai4snow/stories/<id>/`), and the name matches card.v1's pattern,
`^[a-z0-9][a-z0-9_-]{0,63}$`. `story preview <id> --changes <file>` refuses any other file (exit 64, before any
request). It gives the name in its answer (`step`, story-preview.v1) and on the card.

A step exists from its first `card` line, so a preview whose card was refused names none. Its name carries its cards
one after another. `story preview` takes the name again while none of its cards posted: a posting that the nonce
proves refused unspent (`outcome` `refused`, `spent: false`), or that history resolved `ran: "no"`, did not. New work
after a posting is a new file.

The new card voids the name's earlier live cards: a `void` line (`why: "plan"`) for each comes before the new `card`
line, and `story approve` and `story apply` refuse a void card (exit 3, `precondition`), so the person signs and applies
only the newest. A card is void while a `void` line follows its latest `card` line: a fresh preview of the same card,
as after a stop voided the signed one (OD-66 E6-Q6), is a new `card` line, which the person signs afresh. A `void`
line also voids for good the card's signatures made before it: the fresh `card` line brings back the card but not
them, so only a signature made after that line is checked and spent.

The step's state and `--decide <step>` follow its latest card, and its place among the story's steps is that of its
latest `card` line. B-906's fold keys the step by the name, and every journal line that names a step carries it
(`resolved` names its posting's `runId`). `story approve <id> --decide <step>` refuses a name that no step of the story
has; a row decision (`--as mine|not-mine`) names a row instead.

## The walking skeleton

B-903, the offline Story v0 (OD-51 I4-Q4): S0, then S1, end to end on the fake runtime through
`main(argv, io, deps)`, never through an environment switch.

- **The flow.** [`src/story/flow.ts`](../../src/story/flow.ts) holds both stories and their steps in order. Each
  step is one CLI invocation, one file the agent writes into the story's folder (the draft `plan.md`, OD-41 D2, and
  the change sets), or the person's own action in the instance's UI. S0 is five operations in three cards on
  `x_acme_story_item`: three inserts, then an update, then a remove. It runs per step with "observe, then sign", a
  stop rehearsal (a stop, the agent's refused preview, the person's signed resume) and a rollback rehearsal
  (OD-66 E6-Q2). S1 is `config` (three choice values, the field's label and hint, a UI policy without script and
  its two actions, an application property), then `data` (three rows).
- **The seam.** B-919's `CliDeps.story` (`transport`, `signer`, `person`, `clock`) is set only by tests and the eval
  harness. Without it, every `story` entry refuses `not-built` with zero requests. The harness,
  [`test/support/story-deps.mjs`](../../test/support/story-deps.mjs), gives it a transport over the fake runtime, a
  test key that signs only there, a simulator of the person, and a fake clock.
- **The ports.** In the skeleton's test process, a story module that is not built yet runs as its typed fake
  ([`test/support/story-ports.mjs`](../../test/support/story-ports.mjs), loaded by
  [`story-hooks.mjs`](../../test/support/story-hooks.mjs)), for every importer. The CLI outside that process keeps
  refusing the module's stub. Each fake names the item that fills its module and writes the spine's journal
  events. The CLI's own records (frame revisions, cards, approvals) go through `story/store` into the data folder
  (B-907), outside `.ai4snow/`.
- **The stop.** After a stop, the agent's preview and apply refuse with zero requests. The CLI's reconciliation
  read (the CHECK of an applied step) and the person's resume and close still run (B-906's matrix).
- **The rule for every story item.** The item that fills a module deletes that module's row in the port table and
  keeps [skeleton.test.js](../../test/story/skeleton.test.js) and the invariant tests green. A row whose module is
  built fails the skeleton test, and so does a stub the skeleton reaches without a row. In the same change, the
  item adds a row for each unbuilt module its real module now reaches (B-915 needs `kinds` and `environments`).
  It also gives the harness what its module reads: B-913 its test key's record in the harness's key folder, which
  is the `approvalKeyDir` the harness passes to `main`.

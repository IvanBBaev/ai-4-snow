// The amendment lint (B-154; OD-57 I4-Q24): `node scripts/decisions.mjs lint` fails on an amendment
// without its pointer, both ways, and on a missing or wrong inline marker for OD-51 and later.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./support/tmp.mjs";
import { amendmentTargets, inlineMarkers, lint, lintLog, main, parseLog, sectionOf, statusPointers } from "../scripts/decisions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// A log that passes: an older amendment without markers (OD-38), a marked one (OD-52), a supersession
// (OD-53) and the section, which OD-52 amends with its marker.
const LOG = `# A decisions log

## How to use this log

- **Changing an entry.** A new entry adds a pointer and markers. [amended by OD-52 (I4-Q5)]

## Lead resolutions

### R-01 — The exit codes
- **Status:** accepted (lead); amended by OD-38 (Q1: the review paths)
- **Decision:** the codes are fixed.

### R-02 — The old widget plan
- **Status:** superseded by OD-53 (I4-Q9: the plan goes)
- **Decision:** the widget waits.

## Owner decisions

### OD-38 — Delivery
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 2), 2026-12-13
- **Decision:** merges are exact.
- **Amends:** R-01 (Q1: the review paths).

### OD-41 — Story control
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 3), 2026-12-13; amended
  by OD-52 (I4-Q5: the frame's life; I4-Q6: the cadence)
- **Decision:** a frame lives a day. [amended by OD-52
  (I4-Q5)] The cadence is per sitting. [amended by OD-52 (I4-Q6)]

### OD-52 — Story cuts
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13: binding
- **Decision:**
  - The frame (I4-Q5): 8 hours.
  - The cadence (I4-Q6): per step.
- **Amends:** "How to use this log" (the markers), OD-41 (the frame's life; the cadence). It
  confirms OD-38 (C15: trains), which stands.

### OD-53 — The plan
- **Status:** decided (owner-delegated decision panel of 12 roles, iteration 4), 2026-12-13: binding
- **Decision:**
  - The plan (I4-Q9): it goes.
- **Supersedes:** R-02 (the old widget plan).
`;

const lintOf = (log, options = {}) => lintLog(parseLog(log), { section: sectionOf(log), ...options });
/** The log with one replacement, which must apply once. */
function changed(from, to) {
  assert.equal(LOG.split(from).length, 2, `once: ${from}`);
  return LOG.replace(from, to);
}

test("the lint passes on the repository's log (after the first run's pointers and markers)", () => {
  const { failures, unmarked } = lint(root);
  assert.deepEqual(failures, []);
  // The older amendments without markers wait for B-155's current text; OD-38's amendment of OD-26 is one.
  assert.ok(unmarked.some((line) => line.startsWith("OD-26: OD-38: ")));
  assert.equal(unmarked.length, 31);
  for (const line of unmarked) {
    const match = /^(.+?): OD-(\d+): amends it without an inline marker/.exec(line);
    assert.ok(match && Number(match[2]) < 51, line);
  }
});

test("a log whose every amendment has its pointer both ways passes; an OD-38 amendment without markers passes, listed as unmarked", () => {
  assert.deepEqual(lintOf(LOG), { failures: [], unmarked: ["R-01: OD-38: amends it without an inline marker (B-155 writes its current text)"] });
});

test("the lint fails, one line naming the entry and the amender, on each missing pointer, marker or label", () => {
  const cases = [
    // An Amends target without its Status pointer.
    [changed("; amended by OD-38 (Q1: the review paths)", ""), /^R-01: OD-38: its Amends: line names R-01, whose Status line has no "amended by OD-38"$/],
    // A Supersedes target without its Status pointer.
    [
      changed("superseded by OD-53 (I4-Q9: the plan goes)", "accepted (lead)"),
      /^R-02: OD-53: its Supersedes: line names R-02, whose Status line has no "superseded by OD-53"$/,
    ],
    // A pointer without the reverse Amends.
    [
      changed("- **Amends:** R-01 (Q1: the review paths).\n", ""),
      /^R-01: OD-38: the Status line says "amended by OD-38", but OD-38's Amends: or Supersedes: line does not name R-01$/,
    ],
    // A pointer that names no entry.
    [changed("amended by OD-38 (Q1", "amended by OD-39 (Q1"), /^R-01: OD-39: the Status pointer "amended by OD-39" names no entry$/],
    // An OD-51-or-later pointer label without a marker.
    [
      changed(" The cadence is per sitting. [amended by OD-52 (I4-Q6)]", " The cadence is per sitting."),
      /^OD-41: OD-52: no inline marker \[amended by OD-52 \(I4-Q6\)\] in its text$/,
    ],
    // An amendment by OD-51 or later with no marker at all.
    [
      changed(
        "a frame lives a day. [amended by OD-52\n  (I4-Q5)] The cadence is per sitting. [amended by OD-52 (I4-Q6)]",
        "a frame lives a day. The cadence is per sitting.",
      ),
      /^OD-41: OD-52: no inline marker \[amended by OD-52 \(…\)\] in its text$/,
    ],
    // A marker whose label is not in its amender's Decision (and not in the pointer).
    [changed("[amended by OD-52 (I4-Q6)]", "[amended by OD-52 (I4-Q6, I4-Q7)]"), /^OD-41: OD-52: the marker's label I4-Q7 is not in OD-52's Decision$/],
    [changed("[amended by OD-52 (I4-Q6)]", "[amended by OD-52 (I4-Q6, I4-Q7)]"), /^OD-41: OD-52: the marker's label I4-Q7 is not in the Status pointer$/],
    // A marker that names an entry that does not amend this one.
    [
      changed("[amended by OD-52 (I4-Q6)]", "[amended by OD-53 (I4-Q9)]"),
      /^OD-41: OD-53: the marker \[amended by OD-53 \(I4-Q9\)\] names an entry that its Status line does not name as an amender$/,
    ],
    // The section: a marker by an entry that does not amend it, and an amender without a marker.
    [
      changed("entry adds a pointer and markers. [amended by OD-52 (I4-Q5)]", "entry adds a pointer and markers. [amended by OD-53 (I4-Q9)]"),
      /^How to use this log: OD-53: the marker .* names an entry that does not amend it$/,
    ],
    [
      changed("entry adds a pointer and markers. [amended by OD-52 (I4-Q5)]", "entry adds a pointer and markers."),
      /^How to use this log: OD-52: no inline marker \[amended by OD-52 \(…\)\] in the section$/,
    ],
    // "may be revised".
    [changed("iteration 2), 2026-12-13\n", "iteration 2), 2026-12-13; may be revised by iterations 2-4\n"), /^OD-38: its Status line says "may be revised"/],
  ];
  for (const [log, expected] of cases) {
    const { failures } = lintOf(log);
    assert.ok(
      failures.some((line) => expected.test(line)),
      `${expected}\n${failures.join("\n")}`,
    );
    for (const line of failures) assert.ok(!line.includes("\n"), line);
  }
});

test("Status pointers: lists joined by commas, 'and' and 'and by', capitals, shared groups, and the list's end", () => {
  assert.deepEqual(statusPointers("decided; amended by OD-42 and OD-44 (a journal) and by OD-56 (I4-Q23: hashes). Which values are kept follows."), [
    { kind: "amended", key: "OD-42", labels: [] },
    { kind: "amended", key: "OD-44", labels: [] },
    { kind: "amended", key: "OD-56", labels: ["I4-Q23"] },
  ]);
  assert.deepEqual(statusPointers("temporary. Amended by OD-73 (E13-Q1: it stays; E13-Q10: a re-run), OD-54 and OD-59 (E1-B-237, E1-SF-1: 1.x)"), [
    { kind: "amended", key: "OD-73", labels: ["E13-Q1", "E13-Q10"] },
    { kind: "amended", key: "OD-54", labels: ["E1-B-237", "E1-SF-1"] },
    { kind: "amended", key: "OD-59", labels: ["E1-B-237", "E1-SF-1"] },
  ]);
  // A date in the group and the words after the list name no amender; a marker in the line is no pointer.
  assert.deepEqual(statusPointers("closed and amended by OD-43 (2026-12-13), after OD-29 reopened it [corrected by OD-58 (recording correction)]"), [
    { kind: "amended", key: "OD-43", labels: [] },
  ]);
  assert.deepEqual(statusPointers("accepted; KB-STALE at 30 days superseded by OD-16; its `url` rule superseded by OD-21"), [
    { kind: "superseded", key: "OD-16", labels: [] },
    { kind: "superseded", key: "OD-21", labels: [] },
  ]);
  // "amended by" inside a pointer's parentheses is that pointer's text, not a pointer of its own.
  assert.deepEqual(statusPointers("amended by OD-30 (the frame, as amended by OD-52 later)"), [{ kind: "amended", key: "OD-30", labels: [] }]);
  // Prose before a colon gives no label; a label inside the prose after it is none either.
  assert.deepEqual(statusPointers("amended by OD-75 (a correction of its Reason: I4-Q9 stays)")[0].labels, []);
});

test("inline markers: wrapped across lines, several amenders, not in code spans", () => {
  assert.deepEqual(
    inlineMarkers("A rule. [amended by OD-51\n    (I4-Q1, I4-Q4), OD-57 (I4-Q26)] More. `[amended by OD-xx (I4-Qn)]` and `[amended by OD-60 (I4-Q34)]`"),
    [
      { key: "OD-51", labels: ["I4-Q1", "I4-Q4"], marker: "[amended by OD-51 (I4-Q1, I4-Q4), OD-57 (I4-Q26)]" },
      { key: "OD-57", labels: ["I4-Q26"], marker: "[amended by OD-51 (I4-Q1, I4-Q4), OD-57 (I4-Q26)]" },
    ],
  );
  assert.deepEqual(inlineMarkers("[corrected by OD-58 (recording correction)]"), []);
});

test("an Amends: or Supersedes: line's targets: its first sentence, outside parentheses, quotes and markers, and what follows 'amends'", () => {
  const entry = (fields) => parseLog(`### OD-70 — An entry\n- **Status:** decided\n${fields}`)[0];
  const keys = (fields) => amendmentTargets(entry(fields)).map(({ kind, key }) => `${kind} ${key}`);
  assert.deepEqual(
    keys(
      '- **Amends:** OD-27 (Q21: OD-28\'s rule): "OD-29 stays" becomes "…" (C18). [amended by OD-63 (E3-Q1)] Its premise\n  that OD-31 holds goes. It confirms OD-25 for ATF. E2-Q2 lands B-250 under OD-36 and changes no entry.\n',
    ),
    ["amends OD-27"],
  );
  assert.deepEqual(keys("- **Supersedes:** R-16 (one preflight) and the clause of B-613. Amends R-11 (one call), OD-22 (Q11) and B-212.\n"), [
    "supersedes R-16",
    "amends R-11",
    "amends OD-22",
  ]);
  assert.deepEqual(keys("- **Supersedes:** KB-STALE in R-23, and the `OD-99` reason. An occasional check amends R-11.\n"), ["supersedes R-23", "amends R-11"]);
  assert.deepEqual(keys("- **Supersedes:** OD-03's licence part (MIT). **Amends:** OD-49 (Q10) and OD-65 (E5-Q2).\n"), [
    "supersedes OD-03",
    "amends OD-49",
    "amends OD-65",
  ]);
  assert.deepEqual(keys('- **Amends:** "How to use this log" (the labels), the OD-17 follow-up (masking) and OD-70 (itself).\n'), [
    "amends OD-17 follow-up",
    "amends How to use this log",
  ]);
  assert.deepEqual(keys('- **Amends:** R-09 and the "Appending" rule of this log (in BACKLOG-V2).\n'), ["amends R-09", "amends How to use this log"]);
});

test("after the split (B-155): the lint reads docs/decisions/, and an unmarked older amendment needs its current text", () => {
  const dir = tempDir("ai4snow-decisions-lint-");
  const decisions = path.join(dir, "docs", "decisions");
  mkdirSync(path.join(decisions, "current"), { recursive: true });
  for (const entry of parseLog(LOG)) writeFileSync(path.join(decisions, `${entry.id}.md`), `${entry.text}\n`);
  writeFileSync(path.join(decisions, "how-to-use.md"), `${sectionOf(LOG)}\n`);
  assert.deepEqual(lint(dir), { failures: ["R-01: OD-38: no inline marker, and docs/decisions/current/R-01.md does not apply the amendment"], unmarked: [] });
  writeFileSync(path.join(decisions, "current", "R-01.md"), "Amendments in force: OD-38 (Q1).\n");
  assert.deepEqual(lint(dir), { failures: [], unmarked: [] });
  // The section is read from how-to-use.md: a missing marker there fails.
  writeFileSync(path.join(decisions, "how-to-use.md"), "## How to use this log\n");
  assert.deepEqual(lint(dir).failures, ["How to use this log: OD-52: no inline marker [amended by OD-52 (…)] in the section"]);
});

test("the command line: `lint` exits 0 with a summary, 1 with a line per failure, 2 on another command", () => {
  const run = (argv, dir) => {
    let out = "";
    const code = main(argv, { out: { write: (text) => (out += text) }, root: dir });
    return { code, out };
  };
  const dir = tempDir("ai4snow-decisions-cli-");
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  writeFileSync(path.join(dir, "docs", "DECISIONS.md"), LOG);
  const ok = run(["lint"], dir);
  assert.equal(ok.code, 0);
  assert.match(
    ok.out,
    /^unmarked R-01: OD-38: .*\ndecisions lint ok: every amendment has its pointer both ways; 1 older amendments without inline markers wait for B-155\n$/,
  );
  writeFileSync(path.join(dir, "docs", "DECISIONS.md"), changed("; amended by OD-38 (Q1: the review paths)", ""));
  const failed = run(["lint"], dir);
  assert.equal(failed.code, 1);
  assert.equal(failed.out, 'R-01: OD-38: its Amends: line names R-01, whose Status line has no "amended by OD-38"\n');
  assert.equal(run(["index"], dir).code, 2);
  // A root without a log fails rather than pass in silence.
  const empty = run(["lint"], tempDir("ai4snow-decisions-none-"));
  assert.equal(empty.code, 1);
  assert.match(empty.out, /no decisions log/);
});

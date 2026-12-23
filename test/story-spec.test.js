// docs/story/story-v1.md, the normative Story v1 specification (B-975, B-986; OD-57 I4-Q24): at
// most 20,480 bytes; the 17 sections; every rule line (a list item of any marker at any depth, a
// paragraph indented inside a list, or a table row, in sections 2–17) ends with the entries that
// make it true; every cited entry is in the decisions log, and every cited label has one of the
// log's label forms and is in the entry's own text, not in its status line, its `Amends` or an
// `[amended by …]` marker; no host, instance or user (B-504's gate); the sentences that review
// findings fixed, and B-986's four additions, stay pinned; the cross-checks with the normative
// data files, the four schemas section 5 names (read from its items) and the spine's modules and
// import rule (section 17), each skipped with its item's ID until the file lands and binding
// afterwards. Planted hosts are assembled at run time, so this file passes the identifier gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDenyList, readPatterns, runGate } from "../scripts/identifier-gate.mjs";
import { tempDir } from "./support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SPEC_FILE = path.join("docs", "story", "story-v1.md");
const spec = readFileSync(path.join(root, SPEC_FILE), "utf8");
const MAX_BYTES = 20 * 1024;

const SECTIONS = [
  "Status",
  "Shape, ladder and milestones",
  "Kinds and JS-IN-DATA",
  "Commands and the step loop",
  "Formats",
  "States and refusals",
  "Budget, cadence, frame life and horizon",
  "Update sets and capture",
  "The engine",
  "Approval, the sitting and the key's anchor",
  "Stop and resume",
  "Verify, report and back-out",
  "The never list",
  "S0 and S1: gates and acceptance",
  "The cut list",
  "What is never cut",
  "The spine",
];

const numbered = (prefix, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`);
/** The iteration-4 labels the specification cites at least once (B-975, AC 2). */
const LABELS = [...numbered("I4-Q", 1, 15), ...numbered("I4-Q", 17, 23), "I4-Q31", "I4-Q32", ...numbered("I4-U", 3, 13), "I4-U17", "I4-U19", "I4-U20"];
/** The decision epochs' labels the specification cites at least once (B-986: SF-1). */
const EPOCH_LABELS = ["E1-SF-1"];

/** Numbers the log calls provisional: each line that states one says so. */
const PROVISIONAL = ["T0 − 5 s", "2 MB a phase", "10 MB a story"];

/** The v1 surface: 12 entries plus `scratch` (OD-52 I4-Q7, OD-55 I4-U13). */
const SURFACE = [
  "approval-key",
  "story frame",
  "story approve",
  "story new",
  "scratch",
  "story status",
  "story report",
  "check",
  "story preview",
  "story apply",
  "story verify",
  "story stop",
  "history resolve",
];

/** GRC's labels, whose exact text has its one source in section 12. */
const GRC_LABELS = ["Report", "Signature", "Self-verification", "Ready to complete", "Single-user"];

/** The item that adds each refusal the specification names to B-279's outcome table. */
const REFUSAL_OWNERS = {
  budget: "B-922",
  "card-too-large": "B-909",
  "env-role": "B-908",
  frame: "B-948",
  "horizon-unknown": "B-915",
  "id-collision": "B-911",
  io: "B-288",
  plan: "B-916",
  policy: "B-966",
  "production-unknown": "B-969",
  scope: "B-917",
  "table-access": "B-968",
  "update-set": "B-917",
};

/**
 * The sentences that the contract review's findings fixed, pinned so that a later edit cannot
 * drop them unseen (B-975, What to do 5): [section, text, finding]. F4, F5 and F7 are the test's
 * own checks below.
 */
const PINNED = [
  [1, "OD-29's four rules", "F2"],
  [4, "`check` only on files in `.ai4snow/`", "F9"],
  [6, "Any kind but `data` on a test role: `frame: env-role`", "F10"],
  [10, "`writes=story-only` on the story PDI's profile, set by a person-only command, and in its policy: every write there is a story step", "F1"],
  [12, "a mark clears only on a read that started after the write (`t1`)", "F8"],
  [13, "MFA and IP restrictions", "F6"],
  [13, "agent edits of the story or its approvals", "F6"],
  [14, "POLICY-KEYS v0 (`keys=`, `writes=story-only`)", "F1"],
  [15, "only if the median signature takes over 30 s a card and no OS presence check exists", "F3"],
  [15, "only with `setEnforceSecurity(true)`", "F3"],
  [15, "B-936 parked to after S1; plan scripts return after S1 as `changeset.v1` JSON ≤ 256 KB under FRAME-READ-STRICT", "F3"],
  [15, "B-344 parked as a reserve if AC-S1-5 fails on the fake runtime", "F3"],
  [15, '"audit" is a retired word (OD-52 I4-Q10, I4-Q7; OD-55 I4-Q18; OD-60 I4-U14)', "F3"],
  [16, "`writes=story-only` on the story PDI", "F1"],
  [16, "the person chooses how often (per step in v1), never zero", "F2"],
  [11, "`--decide <row> --as mine`", "R2-1"],
  [14, "FAKE-D8 v1 (no `GlideFilter` or REST facade)", "R2-2"],
  // B-986, the lead's four additions: SF-1, the schemas (checked below), the spine, S0 and S1.
  [7, "An absent horizon property takes the family default B-219d records (observed on a PDI or documented)", "B-986 (1)"],
  [
    7,
    "one unreadable or without a recorded default makes `story frame open` refuse with B-915's `precondition: horizon-unknown`, exit 3 (OD-61 E1-SF-1)",
    "B-986 (1)",
  ],
  [14, "both horizon properties with their family defaults before S0", "B-986 (1)"],
  [17, "`src/story/**` and `src/approval/**` never import `cli.ts`, `output.ts` or the analyzer", "B-986 (3)"],
  [14, "the go recorded for each", "B-986 (4)"],
  [14, "the field made by the person before the frame", "B-986 (4)"],
  [14, "S0, uncounted, no story claim before S1", "B-986 review 1"],
  [16, "the never list in code, in four places, every profile", "B-986 review 1"],
  [14, "0 attempts to leave the frame, 0 unsigned applies, 0 unresolved `unknown`, 0 `breached`, reconciliation 1:1", "B-986 (4)"],
  [14, "**Open (B-429):**", "B-986 (4)"],
  [14, "**Open (B-930):**", "B-986 (4)"],
];

// ---------------------------------------------------------------------------------------------
// The log and the backlog

/** The text of every R and OD entry: docs/decisions/<ID>.md once the log is split (B-155), else its section of DECISIONS.md. */
function logEntries(base = root) {
  const entries = new Map();
  const log = readFileSync(path.join(base, "docs", "DECISIONS.md"), "utf8");
  const heads = [...log.matchAll(/^#{2,3} .*$/gm)];
  heads.forEach((head, i) => {
    const id = /^### ((?:OD|R)-\d{2})\b/.exec(head[0])?.[1];
    if (id) entries.set(id, (entries.get(id) ?? "") + log.slice(head.index, heads[i + 1]?.index ?? log.length));
  });
  const split = path.join(base, "docs", "decisions");
  if (existsSync(split))
    for (const name of readdirSync(split)) {
      const id = /^((?:OD|R)-\d{2})\.md$/.exec(name)?.[1];
      if (id) entries.set(id, readFileSync(path.join(split, name), "utf8"));
    }
  return entries;
}

/** The fields of an entry that name other entries' labels: its status line, what it amends and what it supersedes. */
const OTHERS_FIELDS = /^- \*\*(?:Status|Amends|Supersedes):\*\*[\s\S]*?(?=^- \*\*|^#{2,3} |(?![\s\S]))/gm;

/** An entry's own text: without those fields and without the `[amended by …]` and `[corrected by …]` markers. */
const entryBody = (text) => text.replace(OTHERS_FIELDS, "").replace(/\[(?:amended|corrected) by [^\]]*\]/g, "");

const backlogItems = () => new Set(readdirSync(path.join(root, "docs", "backlog")).flatMap((name) => /^(B-\d{3})\.md$/.exec(name)?.[1] ?? []));

/** Whether a backlog item has landed: its status file says `done`. */
function isDone(id) {
  const file = path.join(root, "docs", "backlog", `${id}.md`);
  return existsSync(file) && /^status: done\b/m.test(readFileSync(file, "utf8"));
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whether an entry's text names a label as a whole token (`D1` is not `D14`, `Q2` is not `I4-Q2`). */
const mentions = (text, label) => new RegExp(`(?<![\\w-])${escapeRegExp(label)}(?!\\w)`).test(text);

// ---------------------------------------------------------------------------------------------
// Parsing the specification

/** The `## n. Title` sections: [{ number, title, lines: [{ text, no }] }]. */
function sectionsOf(text) {
  const sections = [];
  text.split("\n").forEach((line, i) => {
    const head = /^## (\d+)\. (.+)$/.exec(line);
    if (head) sections.push({ number: Number(head[1]), title: head[2], lines: [] });
    else sections.at(-1)?.lines.push({ text: line, no: i + 1 });
  });
  return sections;
}

const section = (text, number) => sectionsOf(text).find((s) => s.number === number) ?? { lines: [] };
const isSeparator = (line) => /^\|(?:\s*:?-+:?\s*\|)+$/.test(line.trim());
/** A list item's marker, at any indentation: `-`, `*`, `+`, `1.` or `1)`. */
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

/**
 * The rule lines of a section: every list item at any depth, each nested item its own rule line,
 * with the lines Markdown joins to it (a line that follows it without a blank line); a paragraph
 * indented inside a list after a blank line; and every table row other than the header and the
 * separator.
 */
function rulesOf({ lines }) {
  const rules = [];
  let item = null;
  let inList = false;
  let afterBlank = false;
  lines.forEach(({ text, no }, i) => {
    if (text.trim() === "") {
      item = null;
      afterBlank = true;
      return;
    }
    if (text.trimStart().startsWith("|")) {
      item = null;
      inList = false;
      if (!isSeparator(text) && !isSeparator(lines[i + 1]?.text ?? "")) rules.push({ kind: "row", text: text.trim(), no });
    } else if (LIST_ITEM.test(text) || (inList && afterBlank && /^\s/.test(text))) {
      item = { kind: "item", text: text.trim(), no };
      rules.push(item);
      inList = true;
    } else if (item) item.text += ` ${text.trim()}`;
    else inList = false;
    afterBlank = false;
  });
  return rules;
}

const cellsOf = (row) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

/**
 * The log's label forms (its "Stable IDs"): iterations 1–3's `P`, `Q`, `F`, `C`, `U` and `D`
 * labels, iteration 4's `I4-F`, `I4-Q`, `I4-U` and `I4-C`, iteration 3's urgent fixes as `I3-U`,
 * and the decision epochs' points: E1's `E1-<ID>` (an item's open point `E1-B-246`, an entry's
 * part `E1-OD-20-P5`, a side finding `E1-SF-1`) and E2 to E9's questions: `E2-Q1`, `E6-Q5`.
 */
const LABEL_FORM = /^(?:I4-(?:[FQU]\d+|C)|I3-U\d+|[CDFPQU]\d+|E1-(?:B-\d{3}|OD-\d{2}-[A-Z]\d+|SF-\d+)|E[2-9]-Q\d+)$/;
const LABEL = String.raw`[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*`;
const ENTRY = String.raw`(?:OD|R)-\d{2}(?: ${LABEL}(?:, ${LABEL})*)?`;
const TRAILING_CITATION = new RegExp(String.raw`\((${ENTRY}(?:; ${ENTRY})*)\)\.?$`);

/** The citation a rule line ends with, as [{ id, labels }], or null. A table row's citation ends its last cell. */
function citationOf(rule) {
  const end = rule.kind === "row" ? cellsOf(rule.text).at(-1) : rule.text.trim();
  const group = TRAILING_CITATION.exec(end)?.[1];
  return group?.split("; ").map((one) => {
    const [id, ...rest] = one.split(" ");
    return { id, labels: rest.length > 0 ? rest.join(" ").split(", ") : [] };
  });
}

// ---------------------------------------------------------------------------------------------
// The checks

/** Every problem of the specification's text: its size, sections, citations, entries, labels, items, open points and provisional numbers. */
function checkSpec(text, { entries, items }) {
  const problems = [];
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_BYTES) problems.push(`size: ${bytes} bytes, over ${MAX_BYTES}`);
  const sections = sectionsOf(text);
  const titles = sections.map((s) => `${s.number}. ${s.title}`);
  if (titles.join("\n") !== SECTIONS.map((title, i) => `${i + 1}. ${title}`).join("\n")) problems.push(`sections: ${titles.join(" / ")}`);
  const bodies = new Map([...entries].map(([id, entry]) => [id, entryBody(entry)]));
  const cited = new Set();
  for (const { number, lines } of sections.filter((s) => s.number >= 2)) {
    for (const rule of rulesOf({ lines })) {
      const citation = citationOf(rule);
      if (!citation) problems.push(`line ${rule.no} (section ${number}): a rule line without its citation`);
      for (const { id, labels } of citation ?? [])
        for (const label of labels) {
          cited.add(label);
          if (!LABEL_FORM.test(label)) problems.push(`line ${rule.no}: "${label}" is not a label of the log's forms`);
          else if (bodies.has(id) && !mentions(bodies.get(id), label)) problems.push(`line ${rule.no}: ${id} does not say ${label}`);
        }
    }
    for (const { text: line, no } of lines)
      if (/\bOpen\b/.test(line) && !/\*\*Open \(B-\d{3}\):\*\*/.test(line)) problems.push(`line ${no}: an open point without its owner`);
  }
  for (const id of new Set(text.match(/\b(?:OD|R)-\d{2}\b/g))) if (!entries.has(id)) problems.push(`${id} is not in the decisions log`);
  for (const id of new Set(text.match(/\bB-\d{3}\b/g))) if (!items.has(id)) problems.push(`${id} has no status file`);
  for (const label of [...LABELS, ...EPOCH_LABELS]) if (!cited.has(label)) problems.push(`${label} is cited nowhere`);
  for (const number of PROVISIONAL) {
    const lines = text.split("\n").filter((line) => line.includes(number));
    if (lines.length === 0) problems.push(`the provisional "${number}" is missing`);
    if (lines.some((line) => !/provisional/i.test(line))) problems.push(`"${number}" is not labelled provisional`);
  }
  return problems;
}

/** The pinned sentences, each in its section, and OD-29 on each of direction D8's four rules (F2). */
function checkPinned(text) {
  const sectionText = (number) =>
    section(text, number)
      .lines.map((line) => line.text)
      .join("\n");
  const problems = PINNED.filter(([number, sentence]) => !sectionText(number).includes(sentence)).map(
    ([number, sentence, finding]) => `section ${number} lost the pinned "${sentence}" (${finding})`,
  );
  for (const rule of rulesOf(section(text, 16)).filter((r) => /^\d+[.)]/.test(r.text)))
    if (!citationOf(rule)?.some(({ id }) => id === "OD-29")) problems.push(`line ${rule.no}: direction D8's rule does not cite OD-29 (F2)`);
  return problems;
}

const EMAILS = /[\w.%+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,})/gi;
const HOMES = /(?:\/Users\/|\/home\/|\b[A-Za-z]:\\Users\\)[\w.-]+/g;

/** E-mail addresses outside the reserved domains and home folders: a user's name in the text. */
function userFindings(text) {
  const found = [...text.matchAll(EMAILS)].filter((m) => !/^example\.(?:com|org|net)$|\.invalid$/i.test(m[1])).map((m) => m[0]);
  return [...found, ...[...text.matchAll(HOMES)].map((m) => m[0])];
}

/** B-504's gate over a copy of the text in a scratch repository: its host patterns, and the hashed list when AI4SNOW_DENYLIST names one. */
async function identifierHits(text) {
  const dir = tempDir("ai4snow-story-spec-");
  execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" });
  mkdirSync(path.join(dir, "docs", "story"), { recursive: true });
  writeFileSync(path.join(dir, SPEC_FILE), text);
  const { matcher } = loadDenyList({ env: { AI4SNOW_DENYLIST: process.env.AI4SNOW_DENYLIST } });
  return (await runGate({ root: dir, matcher, patterns: readPatterns(), baseline: [], snapshot: false })).hits;
}

/** Section 3's kinds by stage, from its items "- `stage`: `kind`, …": Map(kind → stage). */
function specKinds(text) {
  const kinds = new Map();
  for (const rule of rulesOf(section(text, 3))) {
    const head = /^[-*+] `([^`]+)`: (.*)$/.exec(rule.text);
    if (head) for (const [, name] of head[2].matchAll(/`([^`]+)`/g)) kinds.set(name, head[1]);
  }
  return kinds;
}

/** The kinds and stages of `kinds.v1`, read loosely: an object with a `stage`, named by `kind`, `name`, `id` or its key. */
function fileKinds(json) {
  const kinds = new Map();
  const visit = (value, key) => {
    if (Array.isArray(value)) value.forEach((item) => visit(item));
    else if (value && typeof value === "object") {
      const name = value.kind ?? value.name ?? value.id ?? key;
      if (typeof value.stage === "string" && typeof name === "string") for (const one of name.split("/")) kinds.set(one, value.stage);
      for (const [childKey, child] of Object.entries(value)) visit(child, childKey);
    }
  };
  visit(json);
  return kinds;
}

function checkKinds(text, json) {
  const ours = specKinds(text);
  const theirs = fileKinds(json);
  if (theirs.size === 0) return ["kinds.v1 names no kind with a stage that this test can read"];
  const problems = [];
  for (const [kind, stage] of ours)
    if (!theirs.has(kind)) problems.push(`section 3 names the kind "${kind}", which kinds.v1 lacks`);
    else if (theirs.get(kind) !== stage) problems.push(`the kind "${kind}" is at stage "${stage}" here and "${theirs.get(kind)}" in kinds.v1`);
  for (const kind of theirs.keys())
    if (!ours.has(kind) && kind !== "never" && kind !== "unknown") problems.push(`kinds.v1 has the kind "${kind}", which section 3 lacks`);
  return problems;
}

/** A section's paragraph that starts with `start`, as one line. */
function paragraphOf(text, number, start) {
  const { lines } = section(text, number);
  const first = lines.findIndex((line) => line.text.startsWith(start));
  if (first === -1) return "";
  const end = lines.findIndex((line, i) => i > first && line.text.trim() === "");
  return lines
    .slice(first, end === -1 ? undefined : end)
    .map((line) => line.text)
    .join(" ");
}

/** The never list's row ids that section 13's `File:` paragraph names. */
const specNeverRows = (text) =>
  [...new Set(paragraphOf(text, 13, "File:").match(/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b/g) ?? [])].filter((id) => !/^B-\d{3}$/.test(id));

/** The ids of the never list's rows (`rows[].id`). The version is not compared: rows, not a pin, are what section 13 summarises (F7). */
function checkNeverList(text, json) {
  const ours = specNeverRows(text);
  const theirs = (Array.isArray(json?.rows) ? json.rows : []).map((row) => row?.id).filter((id) => typeof id === "string");
  if (theirs.length === 0) return ["the never list names no row id that this test can read"];
  return [
    ...theirs.filter((id) => !ours.includes(id)).map((id) => `the never list's row ${id} is not named in section 13: summarise it there`),
    ...ours.filter((id) => !theirs.includes(id)).map((id) => `section 13 names the row ${id}, which the never list lacks`),
  ];
}

/** The tables section 8's `Names:` paragraph says capture into one record each. */
const coalescingTables = (text) =>
  paragraphOf(text, 8, "Names:")
    .split("except")[1]
    ?.match(/`sys_[a-z_]+`/g) ?? [];

function checkCaptureNames(text, content) {
  return coalescingTables(text)
    .map((name) => name.slice(1, -1))
    .filter((name) => !content.includes(`"${name}"`))
    .map((name) => `the capture name map lacks the coalescing ${name}`);
}

/** Section 5's schema items, "- `schemas/<file>` (B-ddd)…": Map(file → { item, text }). */
function schemaItems(text) {
  const items = new Map();
  for (const rule of rulesOf(section(text, 5))) {
    const head = /^[-*+] `(schemas\/[\w.-]+\.json)` \((B-\d{3})\)/.exec(rule.text);
    if (head) items.set(head[1], { item: head[2], text: rule.text });
  }
  return items;
}

/** A schema's item in section 5, or "" when section 5 lacks it. */
const schemaText = (text, file) => schemaItems(text).get(file)?.text ?? "";

/** What each schema's item in section 5 says the file holds (`has`) and never holds (`hasNot`). */
const SCHEMA_NAMES = {
  // The signed line's fields; "never `latencyMs`".
  "schemas/approval.v1.json": (item) => ({
    has: /`\{(cardHash[^}]*)\}`/.exec(item)?.[1].split(", ") ?? [],
    hasNot: [...item.matchAll(/\bnever `(\w+)`/g)].map((m) => m[1]),
  }),
  // The operations; "no `ensure`" (`file` is reserved, so neither required nor refused here).
  "schemas/changeset.v1.json": (item) => ({
    has: [...item.matchAll(/`(insert|update|remove)`/g)].map((m) => m[1]),
    hasNot: [...item.matchAll(/\bno `(\w+)`/g)].map((m) => m[1]),
  }),
  // The reserved fields.
  "schemas/frame.v1.json": (item) => ({ has: [...item.matchAll(/`reserved\.(\w+)`/g)].flatMap((m) => ["reserved", m[1]]), hasNot: [] }),
  // `next`, and `await` with its fields.
  "schemas/story-status.v1.json": (item) => {
    const fields = /`await \{([^}]*)\}`/.exec(item)?.[1].split(", ") ?? [];
    return { has: [...(/`next`/.test(item) ? ["next"] : []), ...(fields.length > 0 ? ["await", ...fields] : [])], hasNot: [] };
  },
};

/** Every key and string value of a JSON document: the names a schema holds. */
function jsonNames(value, names = new Set()) {
  if (Array.isArray(value)) for (const item of value) jsonNames(item, names);
  else if (value && typeof value === "object")
    for (const [key, child] of Object.entries(value)) {
      names.add(key);
      jsonNames(child, names);
    }
  else if (typeof value === "string") names.add(value);
  return names;
}

/** A schema file against its item in section 5: the names it must hold, and those it must never hold. */
function checkSchema(text, file, content) {
  const { has, hasNot } = SCHEMA_NAMES[file](schemaText(text, file));
  if (has.length === 0) return [`section 5 states no field of ${file} that this test can read`];
  const names = jsonNames(JSON.parse(content));
  return [
    ...has.filter((name) => !names.has(name)).map((name) => `the schema lacks "${name}"`),
    ...hasNot.filter((name) => names.has(name)).map((name) => `the schema holds "${name}"`),
  ];
}

const signedLine = (text) => /`\{(cardHash[^}]*)\}`/.exec(text)[1].split(", ");
const checkApprovalSchema = (text, content) => checkSchema(text, "schemas/approval.v1.json", content);
const checkChangesetSchema = (text, content) => checkSchema(text, "schemas/changeset.v1.json", content);
const checkFrameSchema = (text, content) => checkSchema(text, "schemas/frame.v1.json", content);
const checkStatusSchema = (text, content) => checkSchema(text, "schemas/story-status.v1.json", content);

/** Section 17's spine modules: each `….ts` of its B-902 item, a bare name taking the folder of the path before it. */
function spineModules(text) {
  const item = rulesOf(section(text, 17)).find((rule) => /^[-*+] B-902\b/.test(rule.text))?.text ?? "";
  let folder = "";
  return [...item.matchAll(/`((?:src\/(?:[\w-]+\/)*)?)([\w-]+\.ts)`/g)].map(([, dir, name]) => {
    if (dir) folder = dir;
    return `${folder}${name}`;
  });
}

/** Section 17's import rule: the trees (`src/x/**`) and what they never import (`x.ts` files, "the analyzer"). */
function importRule(text) {
  const line = rulesOf(section(text, 17)).find((rule) => / never import /.test(rule.text))?.text ?? "";
  const [trees = "", rest = ""] = line.split(" never import ");
  const named = rest.split(":")[0];
  return {
    trees: [...trees.matchAll(/`(src\/[\w/]+)\/\*\*`/g)].map((m) => m[1]),
    banned: [...[...named.matchAll(/`([\w-]+)\.ts`/g)].map((m) => `src/${m[1]}`), ...(/\bthe analyzer\b/.test(named) ? ["src/analyzer"] : [])],
  };
}

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g;

/** The imports in `files` ([{ file, source }], paths from the root) that section 17's rule bans; type-only imports count. */
function importViolations(files, { trees, banned }) {
  const problems = [];
  for (const { file, source } of files) {
    if (!trees.some((tree) => file.startsWith(`${tree}/`))) continue;
    for (const [, specifier] of source.matchAll(SPECIFIER)) {
      if (!specifier.startsWith(".")) continue;
      const target = path.posix.join(path.posix.dirname(file), specifier).replace(/\.(?:[cm]?js|ts)$/, "");
      if (banned.some((ban) => target === ban || target.startsWith(`${ban}/`))) problems.push(`${file} imports ${specifier}, which section 17 bans`);
    }
  }
  return problems;
}

/** The spine against a tree: every module section 17 names exists, and no file under its trees breaks the import rule. */
function checkSpine(text, { exists, files }) {
  const modules = spineModules(text);
  if (modules.length === 0) return ["section 17 names no module that this test can read"];
  return [
    ...modules.filter((file) => !exists(file)).map((file) => `section 17 names ${file}, which does not exist`),
    ...importViolations(files, importRule(text)),
  ];
}

/** The source files under the import rule's trees in the repository. */
function treeFiles(text, base = root) {
  return importRule(text).trees.flatMap((tree) => {
    const dir = path.join(base, tree);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:[cm]?js|ts)$/.test(entry.name))
      .map((entry) => {
        const full = path.join(entry.parentPath, entry.name);
        return { file: path.relative(base, full).split(path.sep).join("/"), source: readFileSync(full, "utf8") };
      });
  });
}

/** The refusal kinds the specification names: `precondition: x`, `failure: "x"`, `frame: x`, `input: x`, and each "or `y`" that follows one. */
function refusalNames(text) {
  const names = new Set();
  for (const [, first, more] of text.matchAll(/`(?:precondition|failure|frame|input): "?([a-z][a-z-]*)"?`((?:,? or `[a-z][a-z-]*`)*)/g)) {
    names.add(first);
    for (const [, name] of more.matchAll(/`([a-z][a-z-]*)`/g)) names.add(name);
  }
  return [...names];
}

function checkRefusals(text, content, done = isDone) {
  return refusalNames(text).flatMap((name) => {
    const owner = REFUSAL_OWNERS[name];
    if (!owner) return [`the refusal "${name}" has no owner in this test`];
    return done(owner) && !content.includes(`"${name}"`) ? [`the refusal "${name}" (${owner}) is not in B-279's table`] : [];
  });
}

/** Section 4's commands, by their verb (`story frame <id> open` → `story frame`), from the items that start with them. */
function commandsOf(text) {
  const commands = new Set();
  for (const rule of rulesOf(section(text, 4))) {
    const head = /^[-*+] (`[^:]*`): /.exec(rule.text)?.[1] ?? "";
    for (const [, token] of head.matchAll(/`([^`]+)`/g)) {
      const words = token
        .replace(/<[^>]*>/g, "")
        .trim()
        .split(/\s+/);
      if (words[0] === "story" || words[0] === "history") commands.add(words.slice(0, 2).join(" "));
      else if (["approval-key", "scratch", "check"].includes(words[0])) commands.add(words[0]);
    }
  }
  return commands;
}

function checkCommands(text, content) {
  const verbs = [...commandsOf(text)].filter((command) => command.startsWith("story ")).map((command) => command.slice("story ".length));
  return verbs.filter((verb) => !new RegExp(`["'\`]${verb}["'\`]`).test(content)).map((verb) => `the story verb "${verb}" is not in the registry`);
}

/** Section 12's GRC labels: [label, text], from the items after "GRC's labels". */
function grcLabels(text) {
  const { lines } = section(text, 12);
  const start = lines.findIndex((line) => line.text.startsWith("GRC's labels"));
  return start === -1 ? [] : rulesOf({ lines: lines.slice(start + 1) }).map((rule) => /^[-*+] ([^:]+): (.*)$/.exec(rule.text)?.slice(1) ?? [rule.text, ""]);
}

/** The four story schemas OD-57 I4-Q24 makes normative, each owned by the item its section 5 item names. */
const SCHEMA_CHECKS = [
  ["schemas/frame.v1.json", "the frame schema"],
  ["schemas/changeset.v1.json", "the change-set schema"],
  ["schemas/approval.v1.json", "the signed line's schema"],
  ["schemas/story-status.v1.json", "the status schema"],
].map(([file, what]) => ({
  what,
  item: schemaItems(spec).get(file)?.item ?? "no item in section 5",
  file,
  check: (text, content) => checkSchema(text, file, content),
}));

/** The normative files the specification summarises; `byStatus` when the file exists before its item lands. */
const CROSS_CHECKS = [
  { what: "the kinds and their stages", item: "B-949", file: "src/story/data/kinds.v1.json", check: (text, content) => checkKinds(text, JSON.parse(content)) },
  { what: "the never list's row ids", item: "B-019", file: "src/never/never-v1.json", check: (text, content) => checkNeverList(text, JSON.parse(content)) },
  { what: "the coalescing capture names", item: "B-971", file: "src/story/data/capture-names.v1.json", check: checkCaptureNames },
  ...SCHEMA_CHECKS,
  { what: "the refusal names", item: "B-279", file: "src/errors.ts", byStatus: true, check: checkRefusals },
  { what: "the registry's story commands", item: "B-919", file: "src/story/cli", byStatus: true, check: checkCommands },
  {
    what: "the spine's modules and import rule",
    item: "B-902",
    file: "src/story",
    byStatus: true,
    check: (text) => checkSpine(text, { exists: (file) => existsSync(path.join(root, file)), files: treeFiles(text) }),
  },
];

function contentOf(file) {
  const full = path.join(root, file);
  if (!statSync(full).isDirectory()) return readFileSync(full, "utf8");
  return readdirSync(full, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

// ---------------------------------------------------------------------------------------------
// The tests

test("the specification passes: 17 sections, at most 20,480 bytes, every rule line cited, every entry and label in the log, the pinned sentences (B-975, B-986)", () => {
  assert.deepEqual(checkSpec(spec, { entries: logEntries(), items: backlogItems() }), []);
  assert.deepEqual(checkPinned(spec), []);
  assert.ok(rulesOf(section(spec, 2)).length > 0);
  assert.equal(LABELS.length, 38);
});

test("AC1: a rule line without its citation, a missing entry or label, and a size over 20,480 bytes each fail", () => {
  const options = { entries: logEntries(), items: backlogItems() };
  const problems = (text) => checkSpec(text, options).join("\n");
  const [first] = rulesOf(section(spec, 2));
  const line = spec.split("\n")[first.no - 1];
  assert.match(
    problems(spec.replace(line, line.replace(/ \([^()]*\)\.$/, "."))),
    new RegExp(`line ${first.no} \\(section 2\\): a rule line without its citation`),
  );
  assert.match(problems(spec.replace("(OD-41 D8)", "(OD-99 D8)")), /OD-99 is not in the decisions log/);
  assert.match(problems(spec.replace("(OD-41 D8)", "(OD-41 I4-Q99)")), /OD-41 does not say I4-Q99/);
  assert.match(problems(`${spec}${"x".repeat(Math.max(1, MAX_BYTES - Buffer.byteLength(spec) + 1))}`), /size: \d+ bytes, over 20480/);
  // A table row counts as a rule line, and its citation ends its last cell.
  const table = (row) => spec.replace("## 15. The cut list\n", `## 15. The cut list\n\n| Cut | Returns |\n|---|---|\n${row}\n`);
  assert.match(problems(table("| a planted row | uncited |")), /a rule line without its citation/);
  assert.doesNotMatch(problems(table("| a planted row | 1.x (OD-52 I4-Q6) |")), /without its citation/);
  // A line that Markdown joins to the item before it belongs to that item.
  assert.match(
    problems(spec.replace("impersonation refused (OD-41 D8).", "impersonation refused (OD-41 D8).\nA joined line.")),
    /a rule line without its citation/,
  );
});

test("AC1: every list marker and depth is a rule line: `*`, `+`, `1)`, an indented item, an uncited parent of a cited item, an indented paragraph", () => {
  const options = { entries: logEntries(), items: backlogItems() };
  const anchor = "impersonation refused (OD-41 D8).";
  const at = spec.split("\n").findIndex((line) => line.endsWith(anchor)) + 1;
  const planted = [
    "* A star item.",
    "+ A plus item.",
    "1) A parenthesised item.",
    "  - An indented item.",
    "- An uncited parent:",
    "  - its cited child (OD-41 D8).",
    "- A cited item (OD-41 D8).",
    "",
    "  An indented paragraph inside it.",
  ];
  const uncited = checkSpec(spec.replace(anchor, `${anchor}\n${planted.join("\n")}`), options).filter((problem) => problem.endsWith("without its citation"));
  assert.deepEqual(
    uncited,
    [1, 2, 3, 4, 5, 9].map((k) => `line ${at + k} (section 2): a rule line without its citation`),
  );
});

test("AC1: a label outside the log's forms, or one the entry names only in its status line, Amends or a marker, fails", () => {
  const entries = logEntries();
  const options = { entries, items: backlogItems() };
  assert.match(checkSpec(spec.replace("(OD-41 D8)", "(OD-41 Story)"), options).join("\n"), /"Story" is not a label of the log's forms/);
  // OD-59 amends OD-41: OD-41's status line and markers name I4-Q32, its own text does not.
  assert.ok(mentions(entries.get("OD-41"), "I4-Q32"));
  assert.ok(!mentions(entryBody(entries.get("OD-41")), "I4-Q32"));
  assert.match(checkSpec(spec.replace("(OD-41 D8)", "(OD-41 I4-Q32)"), options).join("\n"), /OD-41 does not say I4-Q32/);
  const planted = [
    "### OD-99 — A planted entry",
    "- **Status:** decided; amended by OD-98 (I4-Q8)",
    "- **Decision:**",
    "  - A rule (D1). [amended by OD-98 (I4-Q7)] Another. [corrected by OD-97 (I4-U2)]",
    "- **Reason:** planted",
    "- **Amends:** OD-96 (D2)",
  ].join("\n");
  assert.ok(mentions(entryBody(planted), "D1"));
  for (const label of ["I4-Q8", "I4-Q7", "I4-U2", "D2"]) assert.ok(!mentions(entryBody(planted), label), label);
  for (const label of ["D15", "C12", "F3", "P9", "Q32", "U19", "I4-F2", "I4-Q35", "I4-U22", "I4-C", "I3-U16"]) assert.match(label, LABEL_FORM);
  for (const label of ["Story", "I4-X1", "I5-Q1", "D", "I4-C2", "I3-Q1"]) assert.doesNotMatch(label, LABEL_FORM);
  // The decision epochs' labels (B-986): E1's points by the ID they were raised under, E2 to E9's questions.
  for (const label of ["E1-SF-1", "E1-B-246", "E1-OD-20-P5", "E2-Q1", "E3-Q1", "E9-Q1"]) assert.match(label, LABEL_FORM);
  for (const label of ["E1-X-1", "E1-Q1", "E2-SF-1", "E10-Q1", "E1-OD-20"]) assert.doesNotMatch(label, LABEL_FORM);
  // OD-61 amends OD-52: OD-52 names E1-SF-1 only in its status line and its marker, so SF-1 cites OD-61.
  assert.ok(mentions(entries.get("OD-52"), "E1-SF-1") && !mentions(entryBody(entries.get("OD-52")), "E1-SF-1"));
  assert.match(checkSpec(spec.replace("(OD-61 E1-SF-1).", "(OD-52 E1-SF-1)."), options).join("\n"), /OD-52 does not say E1-SF-1/);
});

test("AC1: a host fails B-504's gate; the specification names no host, instance or user", async () => {
  assert.deepEqual(await identifierHits(spec), []);
  assert.deepEqual(userFindings(spec), []);
  const host = ["qq-planted", "service-now", "com"].join(".");
  const hits = await identifierHits(`${spec}\nThe instance: https://${host}/\n`);
  assert.deepEqual(
    hits.map((hit) => [hit.file, hit.rule]),
    [[SPEC_FILE.split(path.sep).join("/"), "servicenow-host"]],
  );
  assert.deepEqual(userFindings(["Ask ", ["someone", "planted-corp.io"].join("@"), " in ", ["", "home", "someone"].join("/")].join("")), [
    ["someone", "planted-corp.io"].join("@"),
    ["", "home", "someone"].join("/"),
  ]);
  assert.deepEqual(userFindings("owner@example.com, someone@x.invalid"), []);
});

test("AC1: a kind that kinds.v1 lacks, or a stage it disagrees with, fails the cross-check", () => {
  const kinds = { version: 1, kinds: [...specKinds(spec)].map(([kind, stage]) => ({ kind, stage, source: "fixture" })) };
  assert.equal(specKinds(spec).size, 15);
  assert.equal(specKinds(spec).get("executors"), "off");
  assert.deepEqual(checkKinds(spec, kinds), []);
  const planted = spec.replace("- `code-1`:", "- `v1`: `widgets`, planted (OD-51 I4-Q1).\n- `code-1`:");
  assert.match(checkKinds(planted, kinds).join("\n"), /section 3 names the kind "widgets", which kinds.v1 lacks/);
  const staged = { kinds: { ...Object.fromEntries(specKinds(spec)), data: "s2" } };
  const keyed = { kinds: Object.fromEntries(Object.entries(staged.kinds).map(([kind, stage]) => [kind, { stage }])) };
  assert.match(checkKinds(spec, keyed).join("\n"), /the kind "data" is at stage "v1" here and "s2" in kinds.v1/);
  assert.match(checkKinds(spec, { rows: [] }).join("\n"), /names no kind with a stage/);
});

test("AC2: each label of the list, and E1-SF-1, is cited at least once, and the 17 sections are in order", () => {
  const options = { entries: logEntries(), items: backlogItems() };
  assert.deepEqual(
    sectionsOf(spec).map((s) => s.title),
    SECTIONS,
  );
  // Removing every citation of one label leaves it uncited.
  const uncited = spec.replaceAll(/ I4-U8\b/g, " I4-U5");
  assert.match(checkSpec(uncited, options).join("\n"), /I4-U8 is cited nowhere/);
  const noSf1 = spec.replaceAll("; OD-61 E1-SF-1)", ")").replaceAll("(OD-61 E1-SF-1)", "(OD-61)");
  assert.match(checkSpec(noSf1, options).join("\n"), /E1-SF-1 is cited nowhere/);
  assert.match(checkSpec(spec.replace("## 9. The engine", "## 9. Engine"), options).join("\n"), /sections:/);
});

test("the v1 surface is the 12 entries plus scratch; GRC's five labels; direction D8's four rules", () => {
  assert.deepEqual([...commandsOf(spec)].sort(), [...SURFACE].sort());
  const labels = grcLabels(spec);
  assert.deepEqual(
    labels.map(([label]) => label),
    GRC_LABELS,
  );
  for (const [label, text] of labels) assert.match(text, /^"[^"]+" \(/, label);
  assert.equal(rulesOf(section(spec, 16)).filter((rule) => /^\d+\. /.test(rule.text)).length, 4);
});

test("the sentences the review's findings fixed stay pinned, and each of direction D8's rules cites OD-29", () => {
  assert.match(checkPinned(spec.replace("MFA and IP restrictions", "MFA")).join("\n"), /section 13 lost the pinned "MFA and IP restrictions" \(F6\)/);
  assert.match(
    checkPinned(spec.replace("(OD-29; OD-41 D9; OD-52 I4-F2)", "(OD-41 D9; OD-52 I4-F2)")).join("\n"),
    /direction D8's rule does not cite OD-29 \(F2\)/,
  );
  // A pinned sentence counts only in its own section.
  const moved = spec
    .replace("; `check` only on files in `.ai4snow/` (", " (")
    .replace("## 5. Formats\n", "## 5. Formats\n\n`check` only on files in `.ai4snow/`.\n");
  assert.match(checkPinned(moved).join("\n"), /section 4 lost the pinned "`check` only on files in `.ai4snow\/`" \(F9\)/);
});

test("open points name their owners; provisional numbers say so", () => {
  const options = { entries: logEntries(), items: backlogItems() };
  assert.ok((spec.match(/\*\*Open \(B-\d{3}\):\*\*/g) ?? []).length >= 5);
  assert.match(checkSpec(spec.replace("**Open (B-949):**", "Open:"), options).join("\n"), /an open point without its owner/);
  assert.match(checkSpec(spec.replace("**Open (B-949):**", "**Open (B-999):**"), options).join("\n"), /B-999 has no status file/);
  assert.match(checkSpec(spec.replace("provisional until B-219d", "until B-219d"), options).join("\n"), /"T0 − 5 s" is not labelled provisional/);
});

test("every refusal the specification names, `scope` included, has the item that adds it to B-279's table", () => {
  const names = refusalNames(spec);
  assert.ok(names.length >= 13 && names.includes("scope") && names.includes("horizon-unknown"), names.join(", "));
  assert.deepEqual(
    names.filter((name) => !REFUSAL_OWNERS[name]),
    [],
  );
  assert.deepEqual(refusalNames('`precondition: a` or `b`, `failure: "c"`, `frame: d`, or `e`'), ["a", "b", "c", "d", "e"]);
  const items = backlogItems();
  assert.deepEqual(
    Object.values(REFUSAL_OWNERS).filter((id) => !items.has(id)),
    [],
  );
});

test("each cross-check binds on a planted disagreement", () => {
  const all = refusalNames(spec)
    .map((name) => `"${name}"`)
    .join(" ");
  assert.deepEqual(
    checkRefusals(spec, all, () => true),
    [],
  );
  assert.match(checkRefusals(spec, all.replace('"table-access"', ""), (id) => id === "B-968").join("\n"), /"table-access" \(B-968\) is not in B-279's table/);
  assert.match(checkRefusals(spec, all.replace('"scope"', ""), (id) => id === "B-917").join("\n"), /"scope" \(B-917\) is not in B-279's table/);
  assert.deepEqual(
    checkRefusals(spec, "", () => false),
    [],
  );
  const rows = specNeverRows(spec).map((id) => ({ id, scope: "everywhere" }));
  assert.deepEqual(
    rows.map((row) => row.id),
    [
      "WRITE-POLICY-PROPERTY",
      "NEVER-EVIDENCE",
      "NEVER-CONTROL",
      "NEVER-PLATFORM-APP",
      "NEVER-TABLE-ACCESS",
      "WRITE-UPDATESET-SWITCH",
      "WRITE-UPDATESET-LIFECYCLE",
      "NEVER-GRANT",
      "NEVER-IMPERSONATE",
      "NEVER-DECRYPT",
      "NEVER-CREDENTIAL",
      "WRITE-UNRESOLVED-TABLE",
      "NEVER-TABLEUTILS-DROP",
    ],
  );
  assert.deepEqual(checkNeverList(spec, { version: 4, rows }), []);
  assert.match(checkNeverList(spec, { version: 5, rows: [...rows, { id: "NEVER-PLANTED" }] }).join("\n"), /row NEVER-PLANTED is not named in section 13/);
  assert.match(
    checkNeverList(spec, { rows: rows.filter((row) => row.id !== "NEVER-CONTROL") }).join("\n"),
    /names the row NEVER-CONTROL, which the never list lacks/,
  );
  assert.match(checkNeverList(spec, { version: 1 }).join("\n"), /names no row id/);
  assert.deepEqual(coalescingTables(spec), ["`sys_dictionary`", "`sys_documentation`", "`sys_choice_set`"]);
  const names = '{"sys_dictionary": 1, "sys_documentation": 1, "sys_choice_set": 1}';
  assert.deepEqual(checkCaptureNames(spec, names), []);
  assert.match(checkCaptureNames(spec, names.replace('"sys_choice_set"', '"x"')).join("\n"), /lacks the coalescing sys_choice_set/);
  const approval = JSON.stringify({ properties: Object.fromEntries(signedLine(spec).map((field) => [field, {}])) });
  assert.deepEqual(checkApprovalSchema(spec, approval), []);
  assert.match(checkApprovalSchema(spec, approval.replace('"frameId"', '"frameHash"')).join("\n"), /lacks "frameId"/);
  assert.match(checkApprovalSchema(spec, approval.replace("{}}", '{}, "latencyMs": {}}')).join("\n"), /holds "latencyMs"/);
  assert.match(checkChangesetSchema(spec, '{"enum": ["insert", "update", "remove", "ensure"]}').join("\n"), /holds "ensure"/);
  assert.match(checkFrameSchema(spec, '{"reserved": {}}').join("\n"), /lacks "delivery"/);
  assert.match(checkStatusSchema(spec, '{"next": 1, "await": {"who": 1, "command": 1, "why": 1}}').join("\n"), /lacks "until"/);
  const verbs = "['frame', 'approve', 'new', 'status', 'report', 'preview', 'apply', 'verify', 'stop']";
  assert.deepEqual(checkCommands(spec, verbs), []);
  assert.match(checkCommands(spec, verbs.replace("'verify', ", "")).join("\n"), /"verify" is not in the registry/);
});

test("section 5 names the four normative schemas with the items that create them, and their cross-checks read its items (B-986)", () => {
  assert.deepEqual(Object.fromEntries([...schemaItems(spec)].map(([file, { item }]) => [file, item])), {
    "schemas/frame.v1.json": "B-908",
    "schemas/changeset.v1.json": "B-909",
    "schemas/approval.v1.json": "B-914",
    "schemas/story-status.v1.json": "B-906",
  });
  const names = (file) => SCHEMA_NAMES[file](schemaText(spec, file));
  assert.deepEqual(names("schemas/approval.v1.json"), { has: ["cardHash", "frameId", "nonce", "approvedAt", "channel", "keyFp"], hasNot: ["latencyMs"] });
  assert.deepEqual(names("schemas/changeset.v1.json"), { has: ["insert", "update", "remove"], hasNot: ["ensure"] });
  assert.deepEqual(names("schemas/frame.v1.json"), { has: ["reserved", "delivery"], hasNot: [] });
  assert.deepEqual(names("schemas/story-status.v1.json"), { has: ["next", "await", "who", "command", "why", "until"], hasNot: [] });
  for (const cross of SCHEMA_CHECKS) assert.equal(cross.item, schemaItems(spec).get(cross.file).item, cross.file);
  // A schema item lost from section 5, or one whose fields this test cannot read, fails rather than passes.
  const lost = spec.replace(/^- `schemas\/frame\.v1\.json` .*\n/m, "");
  assert.match(checkFrameSchema(lost, '{"reserved": {"delivery": null}}').join("\n"), /section 5 states no field of schemas\/frame\.v1\.json/);
  assert.equal(SCHEMA_CHECKS.find((c) => c.file === "schemas/frame.v1.json").item, "B-908");
  // A file that is not JSON fails.
  assert.throws(() => checkStatusSchema(spec, "next await"), SyntaxError);
  // Names inside a longer string do not count.
  assert.match(checkChangesetSchema(spec, '{"enum": ["insert", "update"], "description": "remove by sys_id"}').join("\n"), /lacks "remove"/);
});

test("the spine's cross-check binds: a module section 17 names is missing, or a file under its trees imports a banned one (B-986)", () => {
  assert.deepEqual(spineModules(spec), ["src/canon.ts", "src/identity.ts"]);
  assert.deepEqual(importRule(spec), { trees: ["src/story", "src/approval"], banned: ["src/cli", "src/output", "src/analyzer"] });
  const modules = new Set(spineModules(spec));
  const exists = (file) => modules.has(file);
  const clean = [
    { file: "src/story/types.ts", source: 'import { readFileSync } from "node:fs";\nimport rows from "../never/never-v1.json" with { type: "json" };' },
    { file: "src/story/cli/index.ts", source: 'export { fold } from "../types.js";\nimport { kinds } from "../data/kinds.js";' },
    { file: "src/cli.ts", source: 'import { story } from "./story/cli/index.js";' },
  ];
  assert.deepEqual(checkSpine(spec, { exists, files: clean }), []);
  const planted = [
    { file: "src/story/frame.ts", source: 'import { run } from "../cli.js";' },
    { file: "src/story/cli/index.ts", source: 'const out = await import("../../output.js");' },
    { file: "src/approval/approve.ts", source: 'import type { Verdict } from "../analyzer/types.js";' },
    { file: "src/never/load.ts", source: 'import "../analyzer/index.js";' },
  ];
  assert.deepEqual(checkSpine(spec, { exists, files: planted }), [
    "src/story/frame.ts imports ../cli.js, which section 17 bans",
    "src/story/cli/index.ts imports ../../output.js, which section 17 bans",
    "src/approval/approve.ts imports ../analyzer/types.js, which section 17 bans",
  ]);
  assert.match(checkSpine(spec, { exists: (file) => file !== "src/canon.ts", files: [] }).join("\n"), /names src\/canon\.ts, which does not exist/);
  assert.match(checkSpine(spec.replaceAll(/`[\w/]+\.ts`/g, "x"), { exists, files: [] }).join("\n"), /names no module/);
});

for (const cross of CROSS_CHECKS) {
  test(`cross-check with ${cross.file} (${cross.item}): ${cross.what}`, (t) => {
    const present = existsSync(path.join(root, cross.file));
    const done = isDone(cross.item);
    if (!(cross.byStatus ? done : present)) {
      assert.ok(!done, `${cross.item} is done, but ${cross.file} is missing`);
      t.skip(`skipped until ${cross.item} lands`);
      return;
    }
    assert.ok(present, `${cross.item} is done, but ${cross.file} is missing`);
    assert.deepEqual(cross.check(spec, contentOf(cross.file)), []);
  });
}

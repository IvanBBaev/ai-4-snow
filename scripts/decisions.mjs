// The decisions log, read (B-143; OD-57 I4-Q25). `readLog` returns every R and OD entry of
// docs/DECISIONS.md, or of docs/decisions/ once B-155 splits the log, with its heading, its fields
// (Status, Amends, Supersedes, Affects…, wrapped lines joined) and its text verbatim; B-154's lint
// and B-155's split read the log through it. `affectsNames` lists the names an Affects line holds,
// which `node scripts/backlog.mjs check` resolves to status files (docs/backlog/README.md).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LOG_FILE = "docs/DECISIONS.md";
/** The split log (B-155): one file per entry, `R-01.md`, `OD-57.md`; once it exists, the only source. */
export const LOG_DIR = "docs/decisions";

/**
 * @typedef {object} Entry
 * @property {string} id                     `OD-57`, `R-01`
 * @property {string} heading                the heading's text: `OD-57 — The record and delivery: …`
 * @property {string} qualifier              what stands between the ID and ` — `: `follow-up`, `(licence part)` or ""
 * @property {string} title                  the heading's text after ` — `
 * @property {string} file                   the file that holds the entry, relative to the repository
 * @property {number} line                   the 1-based line of the heading in that file
 * @property {string} text                   the entry verbatim, heading included, without trailing blank lines
 * @property {Record<string, string>} fields every `- **Name:**` field, its wrapped lines joined with single spaces; each
 *                                          indented sub-bullet (`  - …`) starts a new line, a nested one indented two
 *                                          spaces a level
 * @property {string} status                 `fields.Status`, or ""
 * @property {string | undefined} date       the first YYYY-MM-DD of the Status line
 * @property {string} amends                 `fields.Amends`, or ""
 * @property {string} supersedes             `fields.Supersedes`, or ""
 * @property {string} affects                `fields.Affects`, or ""
 */

const HEADING = /^#{1,6} ((?:R|OD)-\d+)(.*?) — (.+)$/;
const FIELD = /^- \*\*([^*]+?):\*\*(?:\s+(.*))?$/;
const ENTRY_FILE = /^(R|OD)-(\d+)\.md$/;

const joined = (...parts) => parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
/**
 * A field's text with one more line: a sub-bullet goes on a line of its own, indented by two spaces
 * for each level below the first (`  - ` is `- `, `    - ` is `  - `); a wrapped line joins the last one.
 */
const appended = (text, line) => {
  const part = joined(line);
  const bullet = /^(\s+)- /.exec(line);
  if (!text) return part;
  return bullet ? `${text}\n${" ".repeat(Math.max(0, bullet[1].length - 2))}${part}` : `${text} ${part}`;
};

/** The R and OD entries of one log file, in order. An entry ends at the next heading or `---`. */
export function parseLog(text, file = LOG_FILE) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const entries = [];
  let entry;
  let field;
  const close = (end) => {
    if (!entry) return;
    const { fields } = entry;
    const text = lines.slice(entry.line - 1, end).join("\n");
    entries.push({
      ...entry,
      text: text.trimEnd(),
      status: fields.Status ?? "",
      date: /\b\d{4}-\d{2}-\d{2}\b/.exec(fields.Status ?? "")?.[0],
      amends: fields.Amends ?? "",
      supersedes: fields.Supersedes ?? "",
      affects: fields.Affects ?? "",
    });
    entry = undefined;
  };
  lines.forEach((line, index) => {
    if (/^#{1,6} /.test(line) || /^---\s*$/.test(line)) {
      close(index);
      field = undefined;
      const heading = HEADING.exec(line);
      if (heading) {
        const [, id, qualifier, title] = heading;
        entry = { id, heading: line.replace(/^#+ /, ""), qualifier: qualifier.trim(), title: title.trim(), file, line: index + 1, fields: {} };
      }
      return;
    }
    if (!entry) return;
    const start = FIELD.exec(line);
    if (start) {
      field = start[1];
      entry.fields[field] = joined(entry.fields[field], start[2]);
    } else if (field && /^\s+\S/.test(line)) {
      entry.fields[field] = appended(entry.fields[field], line);
    } else {
      field = undefined;
    }
  });
  close(lines.length);
  return entries;
}

const KINDS = ["R", "OD"];
const logOrder = (a, b) => {
  const [, kindA, numberA] = ENTRY_FILE.exec(a);
  const [, kindB, numberB] = ENTRY_FILE.exec(b);
  return KINDS.indexOf(kindA) - KINDS.indexOf(kindB) || Number(numberA) - Number(numberB);
};

/**
 * Every R and OD entry of the log (an OD's follow-up is an entry of its own, with its qualifier).
 * Once `docs/decisions/` exists (B-155), its `R-nn.md` and `OD-nn.md` files are the log, R before
 * OD, and `docs/DECISIONS.md` is a generated pointer that is not read; before that, the one file.
 * @returns {Entry[]}
 */
export function readLog(root) {
  const dir = path.join(root, ...LOG_DIR.split("/"));
  if (existsSync(dir) && statSync(dir).isDirectory()) {
    return readdirSync(dir)
      .filter((name) => ENTRY_FILE.test(name))
      .sort(logOrder)
      .flatMap((name) => parseLog(readFileSync(path.join(dir, name), "utf8"), `${LOG_DIR}/${name}`));
  }
  const file = path.join(root, ...LOG_FILE.split("/"));
  return existsSync(file) ? parseLog(readFileSync(file, "utf8")) : [];
}

// ---------------------------------------------------------------------------------------------
// The names of an Affects line (OD-57, I4-Q25: each leads to a status file or says why not)

/**
 * Labels are not names ("How to use this log"): decisions (`OD-57`, `R-14`, Phase 0's `P0-D1`),
 * iteration and epoch labels (`I3-U16`, `I4-Q25`, `I4-PLAT-02`, `E1-B-628`, `E6-Q1`), the
 * registers' rows (`KG-…`, `PF-…`; docs/OPEN-QUESTIONS.md's questions `Q-015` and owner actions
 * `A-008`) and the findings of the 2026-12-12 senior review (`ARCH-24`, `SAN-25`: docs/reviews/).
 */
const LABELS = [/^(?:OD|R)-\d+$/, /^P0-D\d+$/, /^I\d+-/, /^E\d+-/, /^(?:KG|PF)-\d+$/, /^[QA]-\d{3}$/, /^(?:AGT|ARCH|ENG|KNW|PRD|QA|SAN)-\d+$/];
export const isLabel = (token) => LABELS.some((label) => label.test(token));

/**
 * A candidate name: capitals and digits joined by hyphens or dots, an optional lower-case suffix
 * (`B-409a`, `CUT-0.9-INTERNAL`), never part of a file name (`DESIGN-NOTES.md`) or of a longer
 * dotted word (`GPL-3.0-or-later`). A name has a hyphen and a capital, which leaves out dates and
 * numbers.
 */
const TOKEN = /(?<![\w.-])[A-Z0-9]+(?:[-.][A-Z0-9]+)*[a-z]?(?![\w-])(?!\.\w)/g;
const WHOLE_TOKEN = new RegExp(`^${TOKEN.source}$`);
const ITEM_ID = /^(?:B|FIX|CHORE)-\d+$/;
/** An old ID with a letter suffix (`B-409b`), the name of a split that an existing item carries. */
const SPLIT_ID = /^(?:B|FIX|CHORE)-\d+[a-z]$/;
const isToken = (text) => text.includes("-") && /[A-Z]/.test(text) && WHOLE_TOKEN.test(text);
const tokensOf = (text) => (text.match(TOKEN) ?? []).filter((token) => isToken(token) && !isLabel(token));

const CODE = /`[^`]*`/g;
const MARKER = /\[(?:amended|corrected) by [^\]]*\]/g;
/** The head of a "Not filed …:" clause; its list follows the colon. */
const NOT_FILED = /\bNot filed\b[^:.]*:/g;
const PARENS = /\([^()]*\)/;
/** A name and its version (`FAKE-D8 v1`), which counts as a name of its own. */
const VERSIONED = /^(\S+) (v\d+(?:\.\d+)*)$/;

/** A versioned name, `FAKE-D8 v1`, as `{ base: "FAKE-D8", version: "v1" }`; undefined for any other. */
export function versionedName(name) {
  const match = VERSIONED.exec(name);
  return match && isToken(match[1]) && !isLabel(match[1]) ? { base: match[1], version: match[2] } : undefined;
}

/** Replaces each match of `pattern` with a placeholder; `restore` puts the text back. */
function masker(text, pattern) {
  const saved = [];
  const masked = text.replace(new RegExp(pattern.source, "g"), (match) => `\u0000${saved.push(match) - 1}\u0000`);
  const restore = (part) => part.replace(/\u0000(\d+)\u0000/g, (_, index) => saved[Number(index)]);
  return { masked, restore };
}

/**
 * The "Not filed …:" lists of an Affects text whose code spans are masked. A list ends with its
 * sentence (a period before white space) or at a semicolon, outside parentheses, and splits on
 * commas and "and"; a "which …" clause is no entry. Each entry comes with its bare text, without
 * its parenthetical groups, and with those groups' contents, its glosses.
 */
function notFiledLists(text) {
  return [...text.matchAll(NOT_FILED)].map((head) => {
    const groups = [];
    let masked = text.slice(head.index + head[0].length);
    while (PARENS.test(masked)) masked = masked.replace(PARENS, (group) => `\u0001${groups.push(group) - 1}\u0001`);
    const unmask = (part) => {
      let unmasked = part;
      while (/\u0001\d+\u0001/.test(unmasked)) unmasked = unmasked.replace(/\u0001(\d+)\u0001/g, (_, index) => groups[Number(index)]);
      return unmasked;
    };
    const end = masked.search(/;|\.(?=\s|$)/);
    const list = end < 0 ? masked : masked.slice(0, end);
    const entries = list
      .split(/,|\band\b/)
      .map((part) => part.trim())
      .filter((part) => part && !/^(?:which|that|who)\b/.test(part))
      .map((part) => ({
        entry: unmask(part),
        bare: part
          .replace(/\u0001\d+\u0001/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
        glosses: (part.match(/\u0001\d+\u0001/g) ?? []).map((group) => unmask(group).slice(1, -1).trim()),
      }));
    return { text: unmask(list), entries };
  });
}

/**
 * The name of a "Not filed" entry, or undefined: its bare text when that is a name, versioned or
 * not (`FOO-BAR (the frame part)` is FOO-BAR, `FAKE-D8 v1` stays FAKE-D8 v1); otherwise the one
 * working name that is its only gloss (`the frame gate (FRAME-GATE-2)` is FRAME-GATE-2), marked
 * `gloss`. An item ID in a gloss, or an old one with a letter suffix (`B-409b`), names another
 * item, one that already exists, so it is never the entry's name: `the register-form rewrite
 * (B-509)` stays a phrase.
 */
function entryName(bare, glosses) {
  if ((isToken(bare) && !isLabel(bare)) || versionedName(bare)) return { name: bare, gloss: false };
  const [gloss] = glosses;
  if (glosses.length === 1 && isToken(gloss) && !isLabel(gloss) && !ITEM_ID.test(gloss) && !SPLIT_ID.test(gloss)) return { name: gloss, gloss: true };
  return undefined;
}

/**
 * @typedef {object} AffectsName
 * @property {string} name     `B-143`, `CI-TIER`, `B-409a`, a versioned name (`FAKE-D8 v1`), or a phrase of a "Not filed" list
 * @property {"id" | "name" | "phrase"} kind  an item ID, a working name, or a phrase
 * @property {boolean} listed  whether the decision lists it as not filed ("Not filed …:")
 * @property {true} [gloss]    the name is a "Not filed" entry's only gloss: a title or an alias may resolve it, a rule id never
 * @property {true} [entry]    the name is a "Not filed" entry's own name, work to file: a rule id of that name never resolves it
 */

/**
 * The lines of an Affects field, each read on its own; a "Not filed …:" head with nothing after its
 * colon takes the more deeply nested lines below it as its entries (`- Not filed (…):` over
 * `  - the alpha check;` and `  - FOO-BAR.`): each becomes a line of its own behind the head, so
 * a period, a semicolon or an owner's clause in one entry never ends the others. A head with none
 * holds the phrase "an empty Not filed list". The field's first line, when it is no bullet, is
 * above its sub-bullets.
 */
function bulletsOf(affects) {
  const lines = affects.split("\n");
  const depth = (line, index) => (index === 0 && !line.startsWith("- ") ? -1 : /^ */.exec(line)[0].length);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/\bNot filed\b[^:.]*:\s*$/.test(line)) {
      out.push(line);
      continue;
    }
    const entries = [];
    const level = depth(line, i);
    while (i + 1 < lines.length && depth(lines[i + 1], i + 1) > level) {
      i++;
      entries.push(
        lines[i]
          .replace(/^\s*- /, "")
          .replace(/^and /, "")
          .replace(/[;,.]\s*$/, "")
          .trim(),
      );
    }
    // A head with no entries at all is a phrase of its own, so it fails rather than pass in silence.
    for (const entry of entries.length ? entries : ["an empty Not filed list"]) out.push(`${line} ${entry}.`);
  }
  return out;
}

/**
 * The names an Affects line holds, in order of appearance: item IDs (`B-`, `FIX-`, `CHORE-` and
 * digits), working names (capitals, digits, at least one hyphen, an optional lower-case suffix:
 * `CI-TIER`, `B-409a`), and every entry of a "Not filed (…):" or "Not filed on `main` yet …:"
 * list: its name (see `entryName`), or the whole entry as a phrase when it has none or is a label
 * its gloss explains (`I4-PLAT-07 (one's own account)`). Labels, code spans, `[amended by …]`
 * markers and the owner's clause ("The owner: …" to the end of its sub-bullet, or of the field when
 * it has none: owner actions, not names) hold none. Each sub-bullet is read on its own, so a "Not
 * filed" list ends with its sub-bullet too.
 * @returns {AffectsName[]}
 */
export function affectsNames(affects) {
  const names = new Map();
  const add = (name, kind, isListed, gloss = false, entry = false) => {
    if (!names.has(name)) names.set(name, { name, kind, listed: false });
    const known = names.get(name);
    known.listed ||= isListed;
    if (gloss) known.gloss = true;
    if (entry) known.entry = true;
  };
  const kindOf = (token) => (ITEM_ID.test(token) ? "id" : "name");
  for (const bullet of bulletsOf(affects)) {
    const code = masker(bullet.replace(MARKER, " ").replace(/\s+/g, " "), CODE);
    const owner = code.masked.search(/\bThe owner:/);
    const text = owner < 0 ? code.masked : code.masked.slice(0, owner);
    const lists = notFiledLists(text);
    const listed = new Set(lists.flatMap((list) => tokensOf(list.text)));
    for (const token of tokensOf(text)) add(token, kindOf(token), listed.has(token));
    // A bare label in a "Not filed" list stays a phrase, so it fails until an alias or an entry explains it.
    for (const { entry, bare, glosses } of lists.flatMap((list) => list.entries)) {
      const found = entryName(bare, glosses);
      add(found ? found.name : code.restore(entry), found ? kindOf(found.name) : "phrase", true, found?.gloss, true);
    }
  }
  return [...names.values()];
}

// ---------------------------------------------------------------------------------------------
// The amendment lint (B-154; OD-57 I4-Q24): every amendment carries its pointer both ways

/** The log's own section that entries amend by name; in the split layout it is `how-to-use.md` (B-155). */
export const SECTION = "How to use this log";
const SECTION_FILE = `${LOG_DIR}/how-to-use.md`;
/** The generated current texts (B-155, B-156): once the log is split, an unmarked amendment needs one. */
const CURRENT_DIR = `${LOG_DIR}/current`;
/** Amendments by this entry and later ones carry inline markers; earlier ones need only the Status pointers (OD-57 I4-Q24). */
const FIRST_MARKED = 51;
/** The current text B-155's split writes for an entry (`OD-17 follow-up` is `OD-17-follow-up.md`, the section `how-to-use.md`). */
export const currentFile = (key) => `${CURRENT_DIR}/${key === SECTION ? "how-to-use" : key.replace(/ /g, "-")}.md`;

const ENTRY_REF = /^(?:the )?((?:R|OD)-\d+)(?:'s)?( follow-up)?/;
const REF = /(?<![\w-])((?:R|OD)-\d+)(?:'s)?( follow-up)?(?![\w-])/g;
/** An iteration's or an epoch's label: `I4-Q24`, `I4-C`, `I3-U14`, `E1-B-801`, `E1-OD-20-P5`, `E13-Q2`. */
const AMEND_LABEL = /(?<![\w-])[IE]\d+-[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*(?![\w-])/g;
const POINTER = /\b(amended|superseded) by\s+/gi;
const AMEND_MARKER = /\[amended by ([^\]]*)\]/gi;
const collapse = (text) => text.replace(/\s+/g, " ").trim();

/** The key of an entry: its ID, or `OD-17 follow-up` for an OD's follow-up entry. */
export const entryKey = (entry) => (entry.qualifier === "follow-up" ? `${entry.id} follow-up` : entry.id);
const keyOf = (id, followUp) => (followUp ? `${id} follow-up` : id);
/** The number of an OD entry, or 0 for any other key: markers are checked for amenders from OD-51 on. */
const odNumber = (key) => Number(/^OD-(\d+)$/.exec(key)?.[1] ?? 0);

/** The balanced parenthetical group that starts at `text[start]` ("(" there), or undefined when it does not close. */
function groupAt(text, start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(start, i + 1);
  }
  return undefined;
}

/** `text` with every character inside a parenthetical group (the parentheses included) turned into `mask`, so positions stay. */
function maskGroups(text, mask = "\u0001") {
  let depth = 0;
  let out = "";
  for (const char of text) {
    if (char === "(") depth++;
    out += depth > 0 ? mask : char;
    if (char === ")" && depth > 0) depth--;
  }
  return out;
}

/**
 * The labels a pointer's or a marker's group gives: its parts split on semicolons, each part's
 * head before its colon (`I4-Q29: register form; I4-U2: the list` gives I4-Q29 and I4-U2), or
 * the whole part when it has no colon (`I4-Q1, I4-Q4`). Prose without a label gives none.
 */
export function groupLabels(group) {
  if (!group) return [];
  const inner = group.slice(1, -1);
  const masked = maskGroups(inner);
  const labels = [];
  let start = 0;
  for (const end of [...[...masked].keys()].filter((i) => masked[i] === ";").concat(masked.length)) {
    const part = inner.slice(start, end);
    const colon = maskGroups(part).indexOf(":");
    labels.push(...((colon < 0 ? part : part.slice(0, colon)).match(AMEND_LABEL) ?? []));
    start = end + 1;
  }
  return [...new Set(labels)];
}

/**
 * The entries a list names, from `text`'s start: `OD-42 and OD-44 (…) and by OD-56 (…)`,
 * `OD-41 (…), OD-42 (…) and OD-48 (…)`. Each comes with its group's labels; an ID without a group
 * of its own shares the next one's (`OD-54 and OD-59 (E1-B-237: …)`). The list ends where no ID
 * follows a separator (`OD-43 (2026-12-13), after OD-29 reopened it` names OD-43 alone).
 * @returns {{ key: string, labels: string[] }[]}
 */
export function parseRefList(text) {
  const refs = [];
  let rest = text;
  for (;;) {
    const ref = ENTRY_REF.exec(rest);
    if (!ref) break;
    rest = rest.slice(ref[0].length);
    const space = /^\s*/.exec(rest)[0].length;
    const group = rest[space] === "(" ? groupAt(rest, space) : undefined;
    if (group) rest = rest.slice(space + group.length);
    refs.push({ key: keyOf(ref[1], ref[2]), group });
    const sep = /^(?:\s*,\s*(?:and\s+)?|\s+and\s+)(?:by\s+)?(?=(?:the )?(?:R|OD)-\d+)/.exec(rest);
    if (!sep) break;
    rest = rest.slice(sep[0].length);
  }
  let shared;
  for (const ref of refs.toReversed()) {
    ref.group ??= shared;
    shared = ref.group;
  }
  return refs.map(({ key, group }) => ({ key, labels: groupLabels(group) }));
}

/**
 * The pointers of a Status line: each "amended by …" and "superseded by …" list, case ignored
 * (`Amended by OD-73 (E13-Q1: …)`), with each amender's labels. Markers in the line, and the words
 * "amended by" inside a pointer's parentheses, are no pointers.
 * @returns {{ kind: "amended" | "superseded", key: string, labels: string[] }[]}
 */
export function statusPointers(status) {
  const text = collapse(status.replace(/\[(?:amended|corrected) by [^\]]*\]/gi, " "));
  // Only a pointer outside parentheses counts: "(…, as amended by OD-52 later)" is another pointer's text.
  return [...maskGroups(text).matchAll(POINTER)].flatMap((match) =>
    parseRefList(text.slice(match.index + match[0].length)).map((ref) => ({ kind: match[1].toLowerCase(), ...ref })),
  );
}

/**
 * The `[amended by …]` markers of a text, matched with its white space collapsed, so a marker
 * wrapped across lines counts; `[corrected by …]` markers are recording corrections, not amendments,
 * and a marker in a code span (`` `[amended by OD-xx (I4-Qn)]` ``) is an example, not a marker.
 * @returns {{ key: string, labels: string[], marker: string }[]}
 */
export function inlineMarkers(text) {
  return [...collapse(text.replace(CODE, " ")).matchAll(AMEND_MARKER)].flatMap((match) => parseRefList(match[1]).map((ref) => ({ ...ref, marker: match[0] })));
}

/**
 * What an entry's Amends: and Supersedes: lines name. The first sentence of each line lists its
 * targets; a later sentence names more only after "Amends" or "amends" (`Amends R-11 (…)`, `An
 * occasional freshness check amends R-11`), and those are amendments whatever the line. Names
 * inside parentheses, quotes and code spans, and the markers of a line, are none of its targets
 * (`OD-57 (I4-U16)` in "lands B-250 under …"); `"How to use this log"` or "… of this log" names
 * the log's own section, {@link SECTION}.
 * @returns {{ kind: "amends" | "supersedes", key: string }[]}
 */
export function amendmentTargets(entry) {
  const targets = [];
  for (const [field, kind] of [
    ["amends", "amends"],
    ["supersedes", "supersedes"],
  ]) {
    const raw = collapse(entry[field].replace(/\[(?:amended|corrected) by [^\]]*\]/gi, " ").replace(/\*\*/g, ""));
    const masked = maskGroups(raw.replace(/`[^`]*`/g, (code) => "\u0002".repeat(code.length)));
    const sentences = [];
    let start = 0;
    for (const end of [...masked.matchAll(/\.(?=\s+["[A-Z])/g)].map((m) => m.index).concat(masked.length)) {
      sentences.push(masked.slice(start, end));
      start = end + 1;
    }
    sentences.forEach((sentence, index) => {
      const section = /"How to use this log"|\bthis log\b/.test(sentence);
      const unquoted = sentence.replace(/"[^"]*"/g, (quoted) => "\u0002".repeat(quoted.length));
      const amendsAt = unquoted.search(/\bamends\b:?/i);
      for (const ref of unquoted.matchAll(REF)) {
        const after = amendsAt >= 0 && ref.index > amendsAt;
        if (after) targets.push({ kind: "amends", key: keyOf(ref[1], ref[2]) });
        else if (index === 0) targets.push({ kind, key: keyOf(ref[1], ref[2]) });
      }
      if (section && index === 0) targets.push({ kind, key: SECTION });
    });
  }
  const seen = new Set();
  return targets.filter(({ kind, key }) => key !== entryKey(entry) && !seen.has(`${kind} ${key}`) && seen.add(`${kind} ${key}`));
}

/**
 * The log's own section "How to use this log": from `docs/DECISIONS.md`, or `how-to-use.md` once
 * the log is split (B-155); "" when there is none.
 */
export function readSection(root) {
  const split = path.join(root, ...SECTION_FILE.split("/"));
  if (existsSync(split)) return readFileSync(split, "utf8");
  const file = path.join(root, ...LOG_FILE.split("/"));
  if (!existsSync(file)) return "";
  return sectionOf(readFileSync(file, "utf8"));
}

/** The text of the `## How to use this log` section of a log file, to the next `##` heading. */
export function sectionOf(log) {
  const lines = log.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => line === `## ${SECTION}`);
  if (start < 0) return "";
  const end = lines.findIndex((line, index) => index > start && /^#{1,2} /.test(line));
  return lines.slice(start, end < 0 ? lines.length : end).join("\n");
}

/**
 * An entry's Decision: from its `- **Decision:**` line to its next field, blank lines and numbered
 * lists included (`fields.Decision` ends at the first blank line); "" when it has none.
 */
export function decisionText(entry) {
  if (!entry) return "";
  const lines = entry.text.split("\n");
  const start = lines.findIndex((line) => /^- \*\*Decision:\*\*/.test(line));
  if (start < 0) return "";
  const end = lines.findIndex((line, index) => index > start && FIELD.test(line));
  return collapse(lines.slice(start, end < 0 ? lines.length : end).join("\n"));
}

/**
 * The lint (B-154; OD-57 I4-Q24). It fails, one line each naming the entry, the amender and what
 * is missing, on:
 * 1. an entry an Amends: line names without "amended by <amender>" in its Status line, or one a
 *    Supersedes: line names without "superseded by <amender>";
 * 2. a Status pointer whose entry's Amends: or Supersedes: line does not name it back, or that
 *    names no entry;
 * 3. for amenders from OD-51 on: a pointer label that no `[amended by <amender> (…)]` marker in
 *    the entry's text gives, or an amendment with no marker at all; a marker label the Status
 *    pointer does not give, or that the amender's Decision does not hold;
 * 4. a marker whose amender the Status line does not name (in the section: that does not amend it);
 * 5. a Status line that says "may be revised".
 * The section {@link SECTION} has no Status line and is checked for markers only. An amendment by
 * an entry before OD-51 whose target holds no marker for it is listed as `unmarked`, not failed:
 * B-155's split writes its current text from the amending entry; once the log is split
 * (`split: true`), one without `current/<entry>.md` naming its amender fails.
 * @param {Entry[]} entries
 * @param {{ section?: string, split?: boolean, current?: (key: string) => string | undefined }} [options]
 * @returns {{ failures: string[], unmarked: string[] }}
 */
export function lintLog(entries, { section = "", split = false, current = () => undefined } = {}) {
  const failures = [];
  const unmarked = [];
  const byKey = new Map(entries.map((entry) => [entryKey(entry), entry]));
  const targetsOf = new Map(entries.map((entry) => [entryKey(entry), amendmentTargets(entry)]));
  // An older amendment without a marker: listed before the split, a failure after it unless its current text names the amender.
  const markerless = (amender, key) => {
    if (!split) unmarked.push(`${key}: ${amender}: amends it without an inline marker (B-155 writes its current text)`);
    else if (!new RegExp(`(?<![\\w-])${amender}(?![\\w-])`).test(current(key) ?? "")) {
      failures.push(`${key}: ${amender}: no inline marker, and ${currentFile(key)} does not apply the amendment`);
    }
  };
  const checkMarkers = (key, text, pointerLabels, amends) => {
    const markers = inlineMarkers(text);
    for (const { key: amender, labels, marker } of markers) {
      // Earlier amendments need only their Status pointers: their markers, which name several amenders with their own labels, are not checked.
      if (odNumber(amender) < FIRST_MARKED) continue;
      if (!amends(amender)) {
        failures.push(
          `${key}: ${amender}: the marker ${marker} names an entry that ${key === SECTION ? "does not amend it" : "its Status line does not name as an amender"}`,
        );
        continue;
      }
      const given = pointerLabels(amender);
      const decision = decisionText(byKey.get(amender));
      for (const label of labels) {
        if (given && !given.includes(label)) failures.push(`${key}: ${amender}: the marker's label ${label} is not in the Status pointer`);
        if (!new RegExp(`(?<![\\w-])${label}(?![\\w-])`).test(decision))
          failures.push(`${key}: ${amender}: the marker's label ${label} is not in ${amender}'s Decision`);
      }
    }
    return markers;
  };

  for (const entry of entries) {
    const key = entryKey(entry);
    if (/\bmay be revised\b/i.test(entry.status))
      failures.push(`${key}: its Status line says "may be revised"; every entry is final and changes only by a new entry`);
    const pointers = statusPointers(entry.status);
    // 2. Each pointer names an entry whose Amends: or Supersedes: line names this one back.
    for (const { kind, key: amender } of pointers) {
      if (!byKey.has(amender)) failures.push(`${key}: ${amender}: the Status pointer "${kind} by ${amender}" names no entry`);
      else if (!targetsOf.get(amender).some((target) => target.key === key)) {
        failures.push(`${key}: ${amender}: the Status line says "${kind} by ${amender}", but ${amender}'s Amends: or Supersedes: line does not name ${key}`);
      }
    }
    const amenders = new Set(pointers.filter((p) => p.kind === "amended").map((p) => p.key));
    const labelsOf = (amender) => [...new Set(pointers.filter((p) => p.kind === "amended" && p.key === amender).flatMap((p) => p.labels))];
    // 3 and 4. The markers in the entry's text, and a marker for each label of an amender from OD-51 on.
    const markers = checkMarkers(key, entry.text, labelsOf, (amender) => amenders.has(amender));
    for (const amender of amenders) {
      if (odNumber(amender) < FIRST_MARKED) continue;
      const marked = new Set(markers.filter((m) => m.key === amender).flatMap((m) => m.labels));
      if (!markers.some((m) => m.key === amender)) failures.push(`${key}: ${amender}: no inline marker [amended by ${amender} (…)] in its text`);
      for (const label of labelsOf(amender)) {
        if (markers.some((m) => m.key === amender) && !marked.has(label))
          failures.push(`${key}: ${amender}: no inline marker [amended by ${amender} (${label})] in its text`);
      }
    }
  }

  // 1. Each target of an Amends: or Supersedes: line has the pointer back.
  for (const entry of entries) {
    const amender = entryKey(entry);
    for (const { kind, key } of targetsOf.get(amender)) {
      if (key === SECTION) continue;
      const target = byKey.get(key);
      if (!target) continue;
      const wanted = kind === "amends" ? "amended" : "superseded";
      if (!statusPointers(target.status).some((p) => p.kind === wanted && p.key === amender)) {
        failures.push(
          `${key}: ${amender}: its ${kind === "amends" ? "Amends:" : "Supersedes:"} line names ${key}, whose Status line has no "${wanted} by ${amender}"`,
        );
      } else if (kind === "amends" && odNumber(amender) < FIRST_MARKED && !inlineMarkers(target.text).some((m) => m.key === amender)) {
        markerless(amender, key);
      }
    }
  }

  // The section: markers only.
  const sectionAmenders = new Set(entries.filter((entry) => targetsOf.get(entryKey(entry)).some((t) => t.key === SECTION)).map(entryKey));
  const markers = checkMarkers(
    SECTION,
    section,
    () => undefined,
    (amender) => sectionAmenders.has(amender),
  );
  for (const amender of sectionAmenders) {
    if (markers.some((m) => m.key === amender)) continue;
    if (odNumber(amender) >= FIRST_MARKED) failures.push(`${SECTION}: ${amender}: no inline marker [amended by ${amender} (…)] in the section`);
    else markerless(amender, SECTION);
  }
  return { failures, unmarked };
}

/** The lint on the repository's log: `docs/decisions/` once it exists (B-155), else `docs/DECISIONS.md`. */
export function lint(root) {
  const dir = path.join(root, ...LOG_DIR.split("/"));
  const split = existsSync(dir) && statSync(dir).isDirectory();
  const current = (key) => {
    const file = path.join(root, ...currentFile(key).split("/"));
    return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  };
  const entries = readLog(root);
  if (!entries.length) return { failures: [`${LOG_FILE}: no decisions log (and no ${LOG_DIR}/)`], unmarked: [] };
  return lintLog(entries, { section: readSection(root), split, current });
}

const usage = "usage: node scripts/decisions.mjs lint";

/** The command line: `lint` prints each failure on a line of its own and exits 1 when there is one. */
export function main(argv, { out = process.stdout, root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") } = {}) {
  const print = (text) => out.write(`${text}\n`);
  if (argv[0] !== "lint" || argv.length > 1) {
    print(usage);
    return 2;
  }
  const { failures, unmarked } = lint(root);
  for (const line of unmarked) print(`unmarked ${line}`);
  for (const line of failures) print(line);
  if (failures.length) return 1;
  print(
    `decisions lint ok: every amendment has its pointer both ways${unmarked.length ? `; ${unmarked.length} older amendments without inline markers wait for B-155` : ""}`,
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

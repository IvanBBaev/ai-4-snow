// The decisions log, read (B-143; OD-57 I4-Q25). `readLog` returns every R and OD entry of
// docs/DECISIONS.md, or of docs/decisions/ once B-155 splits the log, with its heading, its fields
// (Status, Amends, Supersedes, Affects…, wrapped lines joined) and its text verbatim; B-154's lint
// and B-155's split read the log through it. `affectsNames` lists the names an Affects line holds,
// which `node scripts/backlog.mjs check` resolves to status files (docs/backlog/README.md).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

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

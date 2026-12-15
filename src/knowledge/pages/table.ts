// Table card (reviews/08 §3.4, KNW-08): one ≤ 4k-token card per table with the dense signature
// of every field (own first, then each ancestor), and the deterministic split rules T1–T7 that
// move long lists into part files (<t>.fields.md, .choices.md, .refs-in.md, .children.md,
// .logic.md), and the policies part (B-636: policies.ts). Reads the loaded knowledge only; instance strings go through sanitize().

import { domainLabel, GLOBAL_DOMAIN, groupVariants } from "../domains.js";
import type { Row } from "../store.js";
import { identifierName, pageFileName, slug, type Part } from "../paths.js";
import {
  ancestry,
  byCodePoint,
  overridesOf,
  rowsWhere,
  type FieldOverrides,
  type IndexedDataset,
  type Knowledge,
  type Overridden,
  POLICY_DOMAINS_NOTE,
} from "../view.js";
import { maskText } from "../../mask/index.js";
import { hasPolicies, policyCounts, policySections, tablePolicies, type TablePolicies } from "./policies.js";
import { CARD_TEXT_MAX, estimateTokens, PART_TEXT_MAX, renderPage, sanitize, sourceHash, TOKEN_BUDGETS, type PageContext, type RenderedPage } from "./core.js";

export const TABLE_TEMPLATE = "table@1";
export const TABLE_PART_TEMPLATE = "table-part@1";

/** The parts a table card may have, in card order. */
export const TABLE_PARTS = ["fields", "choices", "refs-in", "children", "logic", "policies"] as const satisfies readonly Part[];
export type TablePart = (typeof TABLE_PARTS)[number];

/** Tokens kept free for the front-matter, the instance tag and the banner of a page. */
const FRAME_TOKENS = 250;
const CARD_BUDGET = TOKEN_BUDGETS.table.soft - FRAME_TOKENS;
const PART_BUDGET = TOKEN_BUDGETS["table-part"].soft - FRAME_TOKENS;
const WRAP = 100;
/** T2: rows per fields part. */
const FIELD_ROWS = 80;
/** T3. */
const CHOICES_PER_FIELD = 20;
const CHOICE_LINES = 30;
const INLINE_CHOICE_FIELDS = new Set(["state", "status", "stage", "substate", "approval", "priority", "impact", "urgency"]);
/** T4. */
const REFS_IN = 15;
const REFS_OUT = 15;
/** T5. */
const CHILDREN = 20;
const TREE_DEPTH = 3;
/** T6. */
const LOGIC_ROWS = 25;
const CARD_OVERRIDES = 15;
/** T7: inherited `sys_*` fields not worth keeping in a truncated signature. */
const T7_DROP = new Set(["sys_domain_path", "sys_tags"]);

// --- dense signature (§3.4): name[:type][→ref][[n]][*][!][^][~][(o)] ---

/** One field in the dense signature grammar. */
export interface Signature {
  name: string;
  /** Short type; absent for `string` and for a plain reference. */
  type?: string;
  /** Reference target. */
  ref?: string;
  /** Number of choice values. */
  choices?: number;
  mandatory?: boolean;
  readOnly?: boolean;
  display?: boolean;
  inactive?: boolean;
  /** A dictionary override applies on this table. */
  overridden?: boolean;
}

const SHORT_TYPES: Readonly<Record<string, string>> = {
  integer: "int",
  glide_date_time: "dt",
  boolean: "bool",
  journal: "journal",
  journal_input: "journal",
  glide_list: "list",
  html: "html",
  translated_html: "html",
  script: "script",
  script_plain: "script",
  script_server: "script",
  decimal: "dec",
  float: "dec",
  currency: "cur",
  price: "cur",
};

const IDENT = /^[A-Za-z0-9_]+$/;
/** A platform name as is; anything else made safe (it then no longer parses, by design). */
const ident = (value: string): string => (IDENT.test(value) ? value : sanitize(value) || "_");

export function formatSignature(s: Signature): string {
  return [
    ident(s.name),
    s.type ? `:${ident(s.type)}` : "",
    s.ref ? `→${ident(s.ref)}` : "",
    s.choices !== undefined ? `[${s.choices}]` : "",
    s.mandatory ? "*" : "",
    s.readOnly ? "!" : "",
    s.display ? "^" : "",
    s.inactive ? "~" : "",
    s.overridden ? "(o)" : "",
  ].join("");
}

const SIGNATURE = /^([A-Za-z0-9_]+)(?::([A-Za-z0-9_]+))?(?:→([A-Za-z0-9_]+))?(?:\[(\d+)\])?(\*)?(!)?(\^)?(~)?(\(o\))?$/;

/** One signature back into its parts; undefined when `text` is not in the grammar. */
export function parseSignature(text: string): Signature | undefined {
  const m = SIGNATURE.exec(text);
  if (!m) return undefined;
  const s: Signature = { name: m[1] ?? "" };
  if (m[2]) s.type = m[2];
  if (m[3]) s.ref = m[3];
  if (m[4] !== undefined) s.choices = Number(m[4]);
  if (m[5]) s.mandatory = true;
  if (m[6]) s.readOnly = true;
  if (m[7]) s.display = true;
  if (m[8]) s.inactive = true;
  if (m[9]) s.overridden = true;
  return s;
}

/**
 * A wrapped signature line of a card (`own: a · b ·⏎ c`, continuation lines start with one
 * space) back into its signatures. Items outside the grammar (`+N more → …`) are skipped.
 */
export function parseSignatureLine(text: string): { owner: string; signatures: Signature[] } {
  const joined = text
    .split("\n")
    .map((line, i) => (i ? line.slice(1) : line))
    .join(" ");
  const colon = joined.indexOf(": ");
  const signatures: Signature[] = [];
  for (const item of joined.slice(colon + 2).split(" · ")) {
    const parsed = parseSignature(item.trim());
    if (parsed) signatures.push(parsed);
  }
  return { owner: joined.slice(0, colon), signatures };
}

/** `prefix: a · b · …` wrapped at WRAP characters; a broken line ends with ` ·`. */
function wrapItems(prefix: string, items: string[]): string[] {
  const lines: string[] = [];
  let line = `${prefix}:`;
  items.forEach((item, i) => {
    if (i > 0 && line.length + item.length + 3 > WRAP) {
      lines.push(`${line} ·`);
      line = ` ${item}`;
    } else {
      line += i === 0 ? ` ${item}` : ` · ${item}`;
    }
  });
  lines.push(line);
  return lines;
}

// --- the model of one table ---

interface FieldEntry {
  owner: string;
  row: Row;
  overrides: FieldOverrides;
  choices?: { values: Row[]; on: string };
  signature: Signature;
}

const isTrue = (value: string | undefined): boolean => value === "true";

function signatureOf(row: Row, overrides: FieldOverrides, choices: number | undefined): Signature {
  const type = row.type ?? "";
  const ref = row.reference ?? "";
  const s: Signature = { name: row.field ?? "" };
  const short = type === "" || type === "string" || (type === "reference" && ref) ? undefined : (SHORT_TYPES[type] ?? type);
  if (short) s.type = short;
  if (ref) s.ref = ref;
  if (choices !== undefined) s.choices = choices;
  if (isTrue(overrides.mandatory?.value ?? row.mandatory)) s.mandatory = true;
  if (isTrue(overrides.read_only?.value ?? row.read_only)) s.readOnly = true;
  if (isTrue(row.display)) s.display = true;
  if (row.active === "false") s.inactive = true;
  if (Object.keys(overrides).length) s.overridden = true;
  return s;
}

/** Every field of the table: own first, then each ancestor nearest first; the closest definition wins. */
function collectFields(kb: Knowledge, chain: string[]): FieldEntry[] {
  const seen = new Set<string>();
  const out: FieldEntry[] = [];
  for (const owner of chain) {
    const rows = [...(kb.fieldsByTable.get(owner) ?? [])].sort((a, b) => byCodePoint(a.field ?? "", b.field ?? ""));
    for (const row of rows) {
      const field = row.field ?? "";
      if (!field || seen.has(field)) continue;
      seen.add(field);
      const overrides = overridesOf(kb, chain, owner, field);
      let choices: FieldEntry["choices"];
      for (const source of chain) {
        const values = kb.choices.get(`${source}.${field}`);
        if (values?.length) {
          choices = { values, on: source };
          break;
        }
      }
      out.push({ owner, row, overrides, ...(choices ? { choices } : {}), signature: signatureOf(row, overrides, choices?.values.length) });
    }
  }
  return out;
}

/** Business rules, client scripts and UI actions on the table, its ancestors and `global`; never a row with an empty table (G13). */
function logicRows(kb: Knowledge, chain: string[]): { brs: Row[]; cs: Row[]; ua: Row[] } {
  const targets = new Set([...chain, "global"]);
  const on = (dataset: IndexedDataset): Row[] => rowsWhere(kb, dataset, "table", targets).filter((r) => r.table !== undefined && r.table !== "");
  return { brs: on("business_rules"), cs: on("client_scripts"), ua: on("ui_actions") };
}

/**
 * The logic rows grouped by domain (B-611): each record once, the records that override it in
 * other domains under it (`under`). Without domain separation every row is its own record.
 */
function logicVariants(kb: Knowledge, chain: string[]): { brs: Row[]; cs: Row[]; ua: Row[]; under: Map<Row, Row[]>; overrides: number } {
  const { brs, cs, ua } = logicRows(kb, chain);
  const under = new Map<Row, Row[]>();
  let overrides = 0;
  const bases = (rows: Row[]): Row[] => {
    const grouped = groupVariants(rows);
    overrides += grouped.overrides;
    for (const v of grouped.variants) if (v.overrides.length) under.set(v.row, v.overrides);
    return grouped.variants.map((v) => v.row);
  };
  return { brs: bases(brs), cs: bases(cs), ua: bases(ua), under, overrides };
}

const yesNo = (value: string): string => (value === "true" ? "yes" : "no");

/** The overridden values of one field, each value capped at `max`. */
function overrideText(o: FieldOverrides, max: number): string {
  const parts: Array<[string, Overridden]> = [];
  const shown = (value: string): string => (value === "" ? "(empty)" : sanitize(value, max));
  // Masked again: an older build stored a default as it is, and a qualifier less masked.
  if (o.default) parts.push([`default ${shown(maskText(o.default.value))}`, o.default]);
  if (o.mandatory) parts.push([`mandatory ${yesNo(o.mandatory.value)}`, o.mandatory]);
  if (o.read_only) parts.push([`read-only ${yesNo(o.read_only.value)}`, o.read_only]);
  if (o.reference_qual) parts.push([`reference qualifier ${shown(maskText(o.reference_qual.value, "query"))}`, o.reference_qual]);
  const tables = new Set(parts.map(([, { on }]) => on));
  if (tables.size === 1) return `${parts.map(([text]) => text).join(" · ")} (overridden on ${ident([...tables][0] ?? "")})`;
  return parts.map(([text, { on }]) => `${text} (overridden on ${ident(on)})`).join(" · ");
}

/** The file-name base of a table's pages (N2; a non-identifier becomes a slug). */
export function fileBase(name: string): string {
  return IDENT.test(name) && name === name.toLowerCase() && name.length <= 80 ? identifierName(name) : slug(name);
}

// --- part pagination ---

interface Section {
  /** Lines repeated at the top of every part the section continues in. */
  head: string[];
  lines: string[];
}

/**
 * Packs sections into parts of at most `budget` estimated tokens and `maxRows` lines each
 * (heads not counted). A section continued in the next part repeats its head.
 */
function paginate(title: (n: number, total: number) => string, sections: Section[], budget = PART_BUDGET, maxRows = Number.POSITIVE_INFINITY): string[] {
  const pages: string[][] = [];
  let page: string[] = [];
  let rows = 0;
  let size = 0;
  const open = (): void => {
    page = [];
    rows = 0;
    size = estimateTokens(title(99, 99)) + 1;
    pages.push(page);
  };
  open();
  for (const section of sections) {
    const headSize = estimateTokens(section.head.join("\n")) + 1;
    let started = false;
    for (const line of section.lines) {
      const lineSize = estimateTokens(line) + 1;
      if (rows > 0 && (size + lineSize + (started ? 0 : headSize) > budget || rows + 1 > maxRows)) {
        open();
        started = false;
      }
      if (!started) {
        page.push("", ...section.head);
        size += headSize;
        started = true;
      }
      page.push(line);
      size += lineSize;
      rows++;
    }
  }
  return pages.filter((p) => p.length > 0).map((p, i, all) => [title(i + 1, all.length), ...p].join("\n"));
}

const chunk = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

// --- the card and its parts ---

export interface TablePartPage {
  part: TablePart;
  /** 1-based part number (N10: part 1 has no number in its file name). */
  n: number;
  total: number;
  body: string;
}

/**
 * The canonical inputs of a card and of each of its part types (source_hash, §6.3): exactly
 * what each page is rendered from, so a page whose inputs did not change between two builds
 * is copied forward instead of rendered (KNW-13). Ancestors enter a card as their field
 * signatures only, and part files are independent of each other: a field added to `task`
 * changes the cards of task's chain and task's fields part, nothing else.
 */
export interface TableSources {
  card: unknown;
  parts: Partial<Record<TablePart, unknown>>;
}

export interface TableCard {
  table: string;
  scope: string;
  /** The card's Markdown body, without the tag line and banner. */
  body: string;
  parts: TablePartPage[];
  sources: TableSources;
}

/** The T7 key fields of a truncated ancestor signature. */
function isKeyField(entry: FieldEntry): boolean {
  const s = entry.signature;
  const name = s.name;
  return Boolean(s.display || s.mandatory || s.ref || s.choices !== undefined || (name.startsWith("sys_") && !T7_DROP.has(name)));
}

/** Where a field's choice list comes from, as the card and the choices part show it. */
function choiceNote(chain: string[], name: string, f: FieldEntry): string {
  const on = f.choices?.on ?? "";
  // A list on a table below the field's owner replaces the owner's list there.
  if (chain.indexOf(on) < chain.indexOf(f.owner)) return ` (overridden on ${ident(on)})`;
  return on === name ? "" : ` (on ${ident(on)})`;
}

interface IncomingRef {
  text: string;
  scope: string;
  children: number;
  direct: boolean;
}

/** Everything the card of a table and its parts are built from, with their source sets. */
interface TableModel {
  table: Row;
  chain: string[];
  scope: string;
  fields: FieldEntry[];
  own: FieldEntry[];
  overridden: FieldEntry[];
  /** Own field → the tables below this one that override it. */
  overridesByField: Map<string, string[]>;
  withChoices: FieldEntry[];
  splitChoices: boolean;
  incoming: IncomingRef[];
  kids: string[];
  /** T5: the descendant tree and the number of descendants; empty without a children part. */
  tree: string[];
  descendants: number;
  logic: ReturnType<typeof logicVariants>;
  policies: TablePolicies;
  joins: Row[];
  sources: TableSources;
}

const withoutUpdated = ({ sys_updated_on: _updated, ...row }: Row): Row => row;
const byJson = (a: unknown, b: unknown): number => byCodePoint(JSON.stringify(a), JSON.stringify(b));

function tableModel(kb: Knowledge, name: string): TableModel | undefined {
  const table = kb.tables.get(name);
  if (!table) return undefined;
  const chain = ancestry(kb, name);
  const scope = table.scope || "global";
  const fields = collectFields(kb, chain);
  const own = fields.filter((f) => f.owner === name);
  const overridden = fields.filter((f) => f.signature.overridden);

  const overridesByField = new Map<string, string[]>();
  for (const key of kb.overrides.keys()) {
    const dot = key.lastIndexOf(".");
    const on = key.slice(0, dot);
    const field = key.slice(dot + 1);
    if (on === name || !ancestry(kb, on).includes(name)) continue;
    const list = overridesByField.get(field);
    if (list) list.push(on);
    else overridesByField.set(field, [on]);
  }

  const withChoices = fields.filter((f) => f.choices);
  const choiceLines = withChoices.reduce((n, f) => n + (f.choices?.values.length ?? 0), 0);
  const splitChoices = withChoices.some((f) => (f.choices?.values.length ?? 0) > CHOICES_PER_FIELD) || choiceLines > CHOICE_LINES;

  const targets = new Set(chain);
  const scopeOf = (t: string): string => kb.tables.get(t)?.scope || "global";
  const incoming = rowsWhere(kb, "relations", "target", targets)
    .filter((r) => r.table)
    .map((r) => {
      const from = r.table ?? "";
      return {
        text: `${ident(from)}.${ident(r.field ?? "")}${r.target === name ? "" : `(→${ident(r.target ?? "")})`}`,
        scope: scopeOf(from),
        children: kb.children.get(from)?.length ?? 0,
        direct: r.target === name,
      };
    });

  const kids = [...(kb.children.get(name) ?? [])].sort(byCodePoint);
  const below = new Map<string, number>();
  const countBelow = (t: string, path: Set<string>): number => {
    const known = below.get(t);
    if (known !== undefined) return known;
    let n = 0;
    for (const child of kb.children.get(t) ?? []) if (!path.has(child)) n += 1 + countBelow(child, new Set([...path, child]));
    below.set(t, n);
    return n;
  };
  const tree: string[] = [];
  if (kids.length > CHILDREN) {
    const walk = (t: string, depth: number, path: Set<string>): void => {
      for (const child of [...(kb.children.get(t) ?? [])].sort(byCodePoint)) {
        if (path.has(child)) continue;
        const under = countBelow(child, new Set([...path, child]));
        const more = depth === TREE_DEPTH && under ? ` (+${under})` : "";
        tree.push(`${"  ".repeat(depth - 1)}- ${ident(child)} — ${sanitize(kb.tables.get(child)?.label ?? "", PART_TEXT_MAX)}${more}`);
        if (depth < TREE_DEPTH) walk(child, depth + 1, new Set([...path, child]));
      }
    };
    walk(name, 1, new Set([name]));
  }
  const descendants = tree.length ? countBelow(name, new Set([name])) : 0;

  const logic = logicVariants(kb, chain);
  const policies = tablePolicies(kb, chain);
  const joins =
    table.kind === "view"
      ? [...(kb.views.get(name) ?? [])].sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || byCodePoint(a.prefix ?? "", b.prefix ?? ""))
      : [];

  // Source sets (§6.3): what each page shows, in a canonical order.
  const choiceSet = withChoices.map((f) => ({
    field: f.signature.name,
    note: choiceNote(chain, name, f),
    values: (f.choices?.values ?? []).map((c) => [c.value ?? "", c.label ?? ""]),
  }));
  const code = logicRows(kb, chain);
  const domainIds = [...new Set([...code.brs, ...code.cs, ...code.ua].map((r) => r.domain ?? "").filter(Boolean))].sort(byCodePoint);
  // A script edit only moves sys_updated_on, which no page shows.
  const logicSet = {
    brs: code.brs.map(withoutUpdated),
    cs: code.cs.map(withoutUpdated),
    ua: code.ua.map(withoutUpdated),
    domains: domainIds.map((id) => [id, domainLabel(kb.domains, id)]),
  };
  const parts: TableSources["parts"] = {};
  if (own.length || overridden.length) {
    parts.fields = {
      table: name,
      own: own.map((f) => f.row),
      below: own.map((f) => [f.row.field ?? "", [...(overridesByField.get(f.row.field ?? "") ?? [])].sort(byCodePoint)]),
      overridden: overridden.map((f) => ({ field: f.signature.name, owner: f.owner, overrides: f.overrides })),
    };
  }
  if (splitChoices) parts.choices = { table: name, choices: choiceSet };
  if (incoming.length > REFS_IN) parts["refs-in"] = { table: name, incoming: incoming.map((r) => [r.text, r.scope]).sort(byJson) };
  if (tree.length) parts.children = { table: name, tree, descendants };
  if (logic.brs.length + logic.cs.length + logic.ua.length + logic.overrides > LOGIC_ROWS) parts.logic = { table: name, chain, logic: logicSet };
  // A table without any keeps the source hash it had before B-636, so its card is carried over.
  if (hasPolicies(policies)) parts.policies = { table: name, chain, policies };
  const card = {
    table: name,
    row: table,
    chain,
    kids,
    joins,
    signatures: chain.map((owner) => [owner, fields.filter((f) => f.owner === owner).map((f) => formatSignature(f.signature))]),
    overridden: overridden.map((f) => [f.signature.name, f.overrides]),
    choices: choiceSet,
    incoming: incoming.map((r) => [r.text, r.scope, r.children, r.direct]).sort(byJson),
    logic: logicSet,
    // A part's page count and file names show on the card.
    parts: Object.fromEntries(Object.entries(parts).map(([part, source]) => [part, sourceHash(source, TABLE_PART_TEMPLATE)])),
  };
  return {
    table,
    chain,
    scope,
    fields,
    own,
    overridden,
    overridesByField,
    withChoices,
    splitChoices,
    incoming,
    kids,
    tree,
    descendants,
    logic,
    policies,
    joins,
    sources: { card, parts },
  };
}

/** The source_hash of a table's card (§6.3) without rendering it; undefined when the table is not in the knowledge. */
export function cardSourceHash(kb: Knowledge, name: string): string | undefined {
  const model = tableModel(kb, name);
  return model ? sourceHash(model.sources.card, TABLE_TEMPLATE) : undefined;
}

/**
 * The card of `name` and its part files, or undefined when the table is not in the knowledge.
 * Deterministic: the same knowledge gives the same bytes.
 */
export function tableCard(kb: Knowledge, name: string): TableCard | undefined {
  const model = tableModel(kb, name);
  if (!model) return undefined;
  const { table, chain, scope, fields, own, overridden, overridesByField, withChoices, splitChoices, incoming, kids, tree, descendants, joins, sources } =
    model;
  const base = fileBase(name);
  const file = (part?: Part): string => pageFileName(base, part);
  const fileOf = (t: string, part: Part): string => pageFileName(fileBase(t), part);
  const parts: TablePartPage[] = [];
  const addParts = (part: TablePart, title: string, sections: Section[], maxRows?: number): void => {
    const bodies = paginate(
      (n, total) => `# ${name} — ${title}${total > 1 ? ` (part ${n} of ${total})` : ""}\ncard: ${file()}`,
      sections,
      PART_BUDGET,
      maxRows,
    );
    bodies.forEach((body, i) => parts.push({ part, n: i + 1, total: bodies.length, body }));
  };

  // T2: own field detail, and the overrides seen from this table, in <t>.fields.md.
  if (own.length || overridden.length) {
    const sections: Section[] = [];
    if (own.length) {
      sections.push({
        head: [
          `## Own fields (${own.length})`,
          "",
          "| field | label | type | reference | max | flags | scope | overridden on |",
          "|---|---|---|---|---|---|---|---|",
        ],
        lines: own.map(({ row }) => {
          const flags = [
            isTrue(row.mandatory) ? "mandatory" : "",
            isTrue(row.read_only) ? "read-only" : "",
            isTrue(row.display) ? "display" : "",
            row.active === "false" ? "inactive" : "",
          ].filter(Boolean);
          const on = (overridesByField.get(row.field ?? "") ?? []).sort(byCodePoint);
          const below = on.length > 10 ? `${on.slice(0, 10).map(ident).join(", ")}, +${on.length - 10}` : on.map(ident).join(", ");
          return `| ${ident(row.field ?? "")} | ${sanitize(row.label ?? "", PART_TEXT_MAX)} | ${ident(row.type ?? "")} | ${row.reference ? ident(row.reference) : ""} | ${sanitize(row.max_length ?? "")} | ${flags.join(" ")} | ${sanitize(row.scope || "global")} | ${below} |`;
        }),
      });
    }
    if (overridden.length) {
      sections.push({
        head: [`## Overrides on inherited fields (${overridden.length})`, ""],
        lines: overridden.map((f) => `- ${ident(f.signature.name)} (from ${ident(f.owner)}): ${overrideText(f.overrides, PART_TEXT_MAX)}`),
      });
    }
    addParts("fields", "fields", sections, FIELD_ROWS);
  }

  // T3: choices.
  const choiceOn = (f: FieldEntry): string => choiceNote(chain, name, f);
  const choicePairs = (values: Row[], max: number): string[] => values.map((c) => `${sanitize(c.value ?? "", max)}=${sanitize(c.label ?? "", max)}`);
  if (splitChoices) {
    addParts(
      "choices",
      "choices",
      withChoices.map((f) => ({
        head: [`## ${ident(f.signature.name)} (${f.choices?.values.length}${choiceOn(f).replace(/^ \(/, ", ").replace(/\)$/, "")})`],
        lines: chunk(choicePairs(f.choices?.values ?? [], PART_TEXT_MAX), 10).map((group) => group.join(" · ")),
      })),
    );
  }

  // T4: referenced by (fields referencing this table or an ancestor).
  // Direct references first; then the §3.4 order: same scope, custom scopes, most children.
  const ranked = [...incoming].sort(
    (a, b) =>
      Number(b.direct) - Number(a.direct) ||
      Number(b.scope === scope) - Number(a.scope === scope) ||
      Number(b.scope !== "global") - Number(a.scope !== "global") ||
      b.children - a.children ||
      byCodePoint(a.text, b.text),
  );
  if (incoming.length > REFS_IN) {
    const byScope = new Map<string, string[]>();
    for (const r of incoming) {
      const list = byScope.get(r.scope);
      if (list) list.push(r.text);
      else byScope.set(r.scope, [r.text]);
    }
    addParts(
      "refs-in",
      "referenced by (grouped by scope)",
      [...byScope.keys()].sort(byCodePoint).map((s) => {
        const items = (byScope.get(s) ?? []).sort(byCodePoint);
        return { head: [`## ${sanitize(s)} (${items.length})`], lines: chunk(items, 6).map((group) => group.join(", ")) };
      }),
    );
  }

  // T5: children.
  if (tree.length) addParts("children", "children", [{ head: [`## Descendants (${descendants}; depth ≤ ${TREE_DEPTH}, then +N)`, ""], lines: tree }]);

  // T6: logic. Counts are of records; domain overrides (B-611) are listed under the record they override.
  const { brs, cs, ua, under, overrides: overrideTotal } = model.logic;
  const onText = [...chain, "global"].map(ident).join(" + ");
  const tableNote = (t: string | undefined): string => ` (${ident(t ?? "")})`;
  const domainNote = (r: Row): string => (r.domain && r.domain !== GLOBAL_DOMAIN ? ` · domain ${sanitize(domainLabel(kb.domains, r.domain))}` : "");
  /** `line` of a record, then its overrides in other domains, indented. */
  const withOverrides = (r: Row, line: (r: Row) => string, indent = "  "): string[] => [
    `${line(r)}${domainNote(r)}`,
    ...(under.get(r) ?? []).map((o) => `${indent}- override in domain ${sanitize(domainLabel(kb.domains, o.domain ?? ""))}: ${line(o).replace(/^- /, "")}`),
  ];
  const overrideNote = overrideTotal ? `; ${overrideTotal} domain override(s), listed under the record they override` : "";
  const logicTotal = brs.length + cs.length + ua.length;
  if (logicTotal + overrideTotal > LOGIC_ROWS) {
    const sections: Section[] = [];
    const active = brs.filter((r) => isTrue(r.active));
    const order = (r: Row): number => Number(r.order) || 0;
    const byOrder = (a: Row, b: Row): number => order(a) - order(b) || byCodePoint(a.name ?? "", b.name ?? "") || byCodePoint(a.sys_id ?? "", b.sys_id ?? "");
    const brLine = (r: Row): string =>
      `${sanitize(r.when ?? "").padEnd(7)} ${String(order(r)).padStart(5)}  ${sanitize(r.name ?? "", PART_TEXT_MAX)}${tableNote(r.table)} · ${sanitize(r.sys_id ?? "")}`;
    const brLines = (r: Row): string[] => withOverrides(r, brLine);
    const sameOrder = (rows: Row[]): string[] => {
      const groups = new Map<number, Row[]>();
      for (const r of rows) groups.set(order(r), [...(groups.get(order(r)) ?? []), r]);
      return [...groups]
        .filter(([, g]) => g.length > 1)
        .map(([o, g]) => `⚠ same order ${o}: ${g.map((r) => sanitize(r.name ?? "")).join(", ")} — execution sequence not guaranteed`);
    };
    for (const op of ["insert", "update", "delete"] as const) {
      const rules = active.filter((r) => isTrue(r[op]));
      if (!rules.length) continue;
      const phase = (when: string, test: (r: Row) => boolean = () => true): Row[] => rules.filter((r) => r.when === when && test(r)).sort(byOrder);
      const early = phase("before", (r) => order(r) < 1000);
      const late = phase("before", (r) => order(r) >= 1000);
      const after = phase("after");
      const async = phase("async");
      sections.push({
        head: [`## ${op} (active business rules by order)`],
        lines: [
          ...early.flatMap(brLines),
          ...sameOrder(early),
          "engines  1000  (platform: assignment, data lookup, approvals)",
          ...late.flatMap(brLines),
          ...sameOrder(late),
          "DB write",
          ...after.flatMap(brLines),
          ...sameOrder(after),
          ...async.flatMap(brLines),
          ...sameOrder(async),
        ],
      });
    }
    const query = active.filter((r) => isTrue(r.query)).sort(byOrder);
    if (query.length) sections.push({ head: ["## query (active business rules by order)"], lines: [...query.flatMap(brLines), ...sameOrder(query)] });
    const display = active.filter((r) => r.when === "display").sort(byOrder);
    if (display.length) sections.push({ head: ["## display (active business rules by order)"], lines: display.flatMap(brLines) });
    const inactive = brs.filter((r) => !isTrue(r.active)).sort(byOrder);
    if (inactive.length) sections.push({ head: [`## Inactive business rules (${inactive.length})`], lines: inactive.flatMap(brLines) });
    const sortedBy = (rows: Row[], key: (r: Row) => string): Row[] =>
      [...rows].sort((a, b) => byCodePoint(key(a), key(b)) || byCodePoint(a.sys_id ?? "", b.sys_id ?? ""));
    if (cs.length) {
      sections.push({
        head: [`## Client scripts (${cs.length})`],
        lines: sortedBy(cs, (r) => `${r.type}\u0000${r.name}`).flatMap((r) =>
          withOverrides(
            r,
            (x) =>
              `- ${sanitize(x.type ?? "")}${x.field ? `(${ident(x.field)})` : ""} ${sanitize(x.name ?? "", PART_TEXT_MAX)}${tableNote(x.table)}${isTrue(x.active) ? "" : " inactive"} · ${sanitize(x.sys_id ?? "")}`,
          ),
        ),
      });
    }
    if (ua.length) {
      sections.push({
        head: [`## UI actions (${ua.length})`],
        lines: sortedBy(ua, (r) => r.name ?? "").flatMap((r) =>
          withOverrides(
            r,
            (x) =>
              `- ${sanitize(x.name ?? "", PART_TEXT_MAX)}${x.action_name ? ` [${sanitize(x.action_name, PART_TEXT_MAX)}]` : ""}${tableNote(x.table)}${isTrue(x.active) ? "" : " inactive"} · ${sanitize(x.sys_id ?? "")}`,
          ),
        ),
      });
    }
    addParts("logic", `logic (on ${onText})`, sections);
  }

  // B-636: the policies part exists whenever the table has a policy or an ACL; the card counts them.
  const { policies } = model;
  if (hasPolicies(policies)) addParts("policies", `policies (on ${chain.map(ident).join(" + ")})`, policySections(policies));

  // B-606 (ARCH-23): a database view's joins, and the remote-table marker.
  const kindLines =
    table.kind === "remote"
      ? ["kind: remote table (rows come from a script when it is queried; no stored records)"]
      : table.kind === "view"
        ? ["kind: database view (read-only join; its fields are <prefix>_<field> of the joined tables)"]
        : [];

  const partFiles = (part: TablePart): string => {
    const total = parts.filter((p) => p.part === part).length;
    return total > 1 ? `${file(part)} (+${total - 1} more part${total > 2 ? "s" : ""})` : file(part);
  };
  const hasPart = (part: TablePart): boolean => parts.some((p) => p.part === part);

  // The card, with T7 truncating ancestor signatures (farthest first) while it is over budget.
  const render = (truncated: ReadonlySet<string>): string => {
    const lines: string[] = [];
    lines.push(`# ${ident(name)} — ${sanitize(table.label ?? "")}`, "");
    const header = [
      `scope ${sanitize(scope)}`,
      `extends ${chain.length > 1 ? chain.slice(1).map(ident).join(" → ") : "(none)"}`,
      `extendable ${isTrue(table.extendable) ? "yes" : "no"}`,
      `children ${kids.length}`,
    ];
    lines.push(header.join(" · "));
    const custom = own.filter((f) => /^(u|x)_/.test(f.signature.name)).length;
    const extra = [
      custom ? `custom fields here: ${custom} (u_*, x_*)` : "",
      overridden.length ? `overrides on inherited fields: ${overridden.length}` : "",
    ].filter(Boolean);
    if (extra.length) lines.push(extra.join(" · "));
    lines.push(...kindLines);
    if (kids.length) {
      const shown = kids.slice(0, CHILDREN).map(ident);
      lines.push(
        kids.length > CHILDREN
          ? `children (first ${CHILDREN} of ${kids.length}; tree: ${partFiles("children")}): ${shown.join(", ")}, +${kids.length - CHILDREN}`
          : `children: ${shown.join(", ")}`,
      );
    }

    if (joins.length) {
      lines.push("", "## Joined tables", "| prefix | table | order | left join | where |", "|---|---|---|---|---|");
      for (const j of joins)
        lines.push(
          `| ${sanitize(j.prefix ?? "")} | ${ident(j.table ?? "")} | ${sanitize(j.order ?? "")} | ${isTrue(j.left_join) ? "yes" : "no"} | ${sanitize(maskText(j.where_clause ?? ""))} |`,
        );
    }

    // T1: the dense signature of every field.
    const inherited = chain.slice(1).filter((t) => fields.some((f) => f.owner === t));
    const inheritedCount = fields.length - own.length;
    lines.push("", `## Fields (own ${own.length} · inherited ${inheritedCount}${inherited.length ? ` from ${inherited.map(ident).join(", ")}` : ""})`);
    lines.push(
      "Legend: `→t` reference to t · `:type` (string omitted) · `[n]` choice with n values · `*` mandatory · `!` read-only · `^` display · `~` inactive · `(o)` dictionary override applies on this table",
    );
    for (const owner of chain) {
      const entries = fields.filter((f) => f.owner === owner);
      if (!entries.length) continue;
      const prefix = owner === name ? "own" : ident(owner);
      if (truncated.has(owner)) {
        const kept = entries.filter(isKeyField);
        const more = entries.length - kept.length;
        lines.push(...wrapItems(prefix, [...kept.map((f) => formatSignature(f.signature)), ...(more ? [`+${more} more → ${fileOf(owner, "fields")}`] : [])]));
      } else {
        lines.push(
          ...wrapItems(
            prefix,
            entries.map((f) => formatSignature(f.signature)),
          ),
        );
      }
    }
    const detail = [
      own.length ? `field detail (labels, types, lengths): ${partFiles("fields")}` : "",
      inherited.length ? `inherited detail: ${inherited.map((t) => fileOf(t, "fields")).join(", ")}` : "",
    ].filter(Boolean);
    if (detail.length) lines.push(detail.join(" · "));

    // B-311: the effective values that dictionary overrides set on inherited fields.
    if (overridden.length) {
      lines.push(
        "",
        `## Overrides${overridden.length > CARD_OVERRIDES ? ` (first ${CARD_OVERRIDES} of ${overridden.length}; all: ${partFiles("fields")})` : ""}`,
      );
      for (const f of overridden.slice(0, CARD_OVERRIDES)) lines.push(`- ${ident(f.signature.name)}: ${overrideText(f.overrides, CARD_TEXT_MAX)}`);
    }

    // T3.
    const inline = splitChoices ? withChoices.filter((f) => INLINE_CHOICE_FIELDS.has(f.signature.name)) : withChoices;
    if (inline.length || splitChoices) {
      lines.push("", `## Choices${splitChoices ? ` (${inline.length ? "state-like fields" : "none inline"}; all: ${partFiles("choices")})` : ""}`);
      for (const f of inline) {
        const values = f.choices?.values ?? [];
        const shown = choicePairs(values.slice(0, CHOICES_PER_FIELD), CARD_TEXT_MAX);
        lines.push(
          `- ${ident(f.signature.name)}${choiceOn(f)}: ${shown.join(", ")}${values.length > CHOICES_PER_FIELD ? `, +${values.length - CHOICES_PER_FIELD} → ${file("choices")}` : ""}`,
        );
      }
    }

    // T4.
    const out = own.filter((f) => f.signature.ref).map((f) => `${ident(f.signature.name)}→${ident(f.signature.ref ?? "")}`);
    if (out.length || incoming.length) {
      lines.push("", "## References");
      if (out.length) lines.push(`out (own): ${out.slice(0, REFS_OUT).join(", ")}${out.length > REFS_OUT ? `, +${out.length - REFS_OUT}` : ""}`);
      if (incoming.length > REFS_IN) {
        lines.push(
          `in (top ${REFS_IN} of ${incoming.length}; all, by scope: ${partFiles("refs-in")}): ${ranked
            .slice(0, REFS_IN)
            .map((r) => r.text)
            .join(", ")}`,
        );
      } else if (incoming.length) {
        lines.push(`in (${incoming.length}): ${ranked.map((r) => r.text).join(", ")}`);
      }
    }

    // T6.
    if (logicTotal) {
      if (logicTotal + overrideTotal > LOGIC_ROWS) {
        const active = brs.filter((r) => isTrue(r.active));
        const count = (test: (r: Row) => boolean): string => String(active.filter(test).length || "—");
        lines.push("", `## Logic (on ${onText}; ordered listing: ${partFiles("logic")})`);
        lines.push(`business rules ${brs.length} (active ${active.length}):`);
        lines.push("| op | before <1000 | before ≥1000 | after | async |", "|---|---|---|---|---|");
        for (const op of ["insert", "update", "delete", "query"] as const) {
          const has = (r: Row): boolean => isTrue(r[op]);
          lines.push(
            `| ${op} | ${count((r) => has(r) && r.when === "before" && (Number(r.order) || 0) < 1000)} | ${count((r) => has(r) && r.when === "before" && (Number(r.order) || 0) >= 1000)} | ${count((r) => has(r) && r.when === "after")} | ${count((r) => has(r) && r.when === "async")} |`,
          );
        }
        const displayCount = active.filter((r) => r.when === "display").length;
        const types = new Map<string, number>();
        for (const r of cs) types.set(r.type ?? "", (types.get(r.type ?? "") ?? 0) + 1);
        const typeList = [...types].sort(([a], [b]) => byCodePoint(a, b)).map(([t, n]) => `${sanitize(t || "(none)")} ${n}`);
        lines.push(
          [
            displayCount ? `display rules ${displayCount}` : "",
            `client scripts ${cs.length}${typeList.length ? ` (${typeList.join(", ")})` : ""}`,
            `UI actions ${ua.length}`,
            overrideTotal ? `domain overrides ${overrideTotal} (not counted; listed under the record they override)` : "",
          ]
            .filter(Boolean)
            .join(" · "),
        );
      } else {
        lines.push("", `## Logic (on ${onText}${overrideNote})`);
        const brLine = (r: Row): string => {
          const ops = ["insert", "update", "delete", "query"].filter((op) => isTrue(r[op])).join("/");
          return `- BR ${sanitize(r.when ?? "")} ${sanitize(r.order ?? "")} ${sanitize(r.name ?? "")} [${ops}]${tableNote(r.table)}${isTrue(r.active) ? "" : " inactive"} · ${sanitize(r.sys_id ?? "")}`;
        };
        for (const r of brs) lines.push(...withOverrides(r, brLine));
        for (const r of cs)
          lines.push(
            ...withOverrides(
              r,
              (x) =>
                `- client ${sanitize(x.type ?? "")}${x.field ? `(${ident(x.field)})` : ""} ${sanitize(x.name ?? "")}${tableNote(x.table)}${isTrue(x.active) ? "" : " inactive"} · ${sanitize(x.sys_id ?? "")}`,
            ),
          );
        for (const r of ua)
          lines.push(
            ...withOverrides(
              r,
              (x) => `- UI action ${sanitize(x.name ?? "")}${tableNote(x.table)}${isTrue(x.active) ? "" : " inactive"} · ${sanitize(x.sys_id ?? "")}`,
            ),
          );
      }
    }

    if (hasPart("policies"))
      lines.push(
        "",
        `## Policies (what they do: ${partFiles("policies")})`,
        policyCounts(policies, name),
        ...(policies.separated ? [POLICY_DOMAINS_NOTE] : []),
      );

    const names = TABLE_PARTS.filter(hasPart);
    if (names.length) {
      lines.push("", `Parts: ${names.join(", ")} · read one with: kb table ${ident(name)} --part <part>[-<n>]`);
    }
    return `${lines.join("\n")}\n`;
  };

  let truncated = new Set<string>();
  let body = render(truncated);
  for (const owner of chain.slice(1).reverse()) {
    if (estimateTokens(body) <= CARD_BUDGET) break;
    truncated = new Set([...truncated, owner]);
    body = render(truncated);
  }

  return { table: name, scope, body, parts, sources };
}

/** The card page and its part pages of `name`, rendered through the page core. */
export function renderTablePages(context: PageContext, kb: Knowledge, name: string): RenderedPage[] | undefined {
  const card = tableCard(kb, name);
  if (!card) return undefined;
  const base = fileBase(name);
  const names = TABLE_PARTS.filter((part) => card.parts.some((p) => p.part === part));
  const pages = [
    renderPage(context, {
      type: "table",
      template: TABLE_TEMPLATE,
      id: `tables/${base}`,
      source: card.sources.card,
      body: card.body,
      scope: card.scope,
      parts: names,
    }),
  ];
  for (const p of card.parts) {
    const source = { part: p.part, n: p.n, source: card.sources.parts[p.part] };
    pages.push(
      renderPage(context, {
        type: "table-part",
        template: TABLE_PART_TEMPLATE,
        id: `tables/${pageFileName(base, p.part, p.n).slice(0, -3)}`,
        source,
        body: p.body,
        scope: card.scope,
      }),
    );
  }
  return pages;
}

/** `fields`, `refs-in-2`, …: a part name and number from the CLI; undefined when malformed. */
export function parsePartName(text: string): { part: TablePart; n: number } | undefined {
  const m = /^([a-z-]+?)(?:-([1-9][0-9]*))?$/.exec(text);
  const part = TABLE_PARTS.find((p) => p === m?.[1]);
  if (!m || !part) return undefined;
  return { part, n: m[2] ? Number(m[2]) : 1 };
}

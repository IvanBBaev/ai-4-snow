// What identifies a person, masked on `confidential` only (B-292; OD-31 C4 and C6, OD-66 E6-Q10), on top of
// the secrets, which are always masked first (index.ts). Pure: no I/O, and no import from the rest of src/:
// the caller hands in the parser of encoded queries (B-314).
//
// - A kept condition (maskPersons): the literal compared with a field that identifies a person becomes
//   PERSON_MARKER. Which field does is the build's own dictionary's to say (PersonDictionary): one of an
//   e-mail or phone type, a name field of sys_user, a reference to sys_user and whatever a path reaches
//   through one; a field the dictionary does not know counts by its name (masking.json `person`). sys_ids,
//   `true` and `false`, field names, operators and the order of the terms stay, and a value that is a
//   script stays but for such literals in it. A condition that cannot be read is masked whole.
// - The script a journal line keeps (maskContacts): what is shaped like an e-mail address becomes
//   EMAIL_MARK in its string literals, comments and regular expressions, and anywhere in a script that does
//   not parse. Phone numbers stay until a record of the masking gate (B-245) passes their rule.
//
// As every mask here it is an accident guard, not a boundary: a name or an address in another form shows.

import { maskLiterals, replaceRanges } from "./code.js";
import { EMAIL_MARK, PERSON_MARKER, PHONE_MARK } from "./marker.js";
import maskingData from "./masking.json" with { type: "json" };
import { maskCode, strongest, type Compared, type PersonFields, type QueryText } from "./person-code.js";
import { MASK_VERSION } from "./text.js";

const DATA = maskingData.person as {
  contactTypes: string[];
  userTable: string;
  userFields: string[];
  accountFields: string[];
  fieldNames: { pattern: string; flags: string };
};
const CONTACT_TYPES: ReadonlySet<string> = new Set(DATA.contactTypes);
const USER_FIELDS: ReadonlySet<string> = new Set(DATA.userFields);
const ACCOUNT_FIELDS: ReadonlySet<string> = new Set(DATA.accountFields);
const PERSON_NAME = new RegExp(DATA.fieldNames.pattern, DATA.fieldNames.flags);
const USER_TABLE = DATA.userTable;

type Range = [number, number];

// --- the dictionary ---------------------------------------------------------------------------

/** Every field counts as a person's: the literals that a reading with any dictionary masks. */
export const EVERY_FIELD: PersonFields = { compares: () => "person", column: () => "person", named: () => "person", users: () => "person" };
/** No dictionary is at hand: every literal goes but the ones that can be nobody's. */
export const ANY_FIELD: PersonFields = { compares: () => "any", column: () => "any", named: () => "any", users: () => "any" };

/** Parents followed from a table, at most: deeper than any instance's, and the end of a loop. */
const MAX_PARENTS = 64;
/** What a field is, beside the table it refers to: no contact, or an e-mail or phone type. */
const PLAIN = 0;
const CONTACT = 1;

/** What a build's tables and fields say of persons: a pure index that its caller fills. */
export class PersonDictionary implements PersonFields {
  private readonly parents = new Map<string, string>();
  private readonly fields = new Map<string, Map<string, typeof PLAIN | typeof CONTACT | string>>();
  private readonly contacts = new Set<string>();
  private userFields: ReadonlySet<string> | undefined;
  private maybeUserFields: ReadonlySet<string> | undefined;
  private readonly family = new Map<string, boolean>();

  addTable(name: string, parent: string): void {
    this.parents.set(name, parent);
  }

  addField(table: string, field: string, type: string, reference: string): void {
    let own = this.fields.get(table);
    if (!own) this.fields.set(table, (own = new Map()));
    const contact = CONTACT_TYPES.has(type);
    own.set(field, contact ? CONTACT : reference || PLAIN);
    if (contact) this.contacts.add(field);
  }

  /** The table that a field of `table`, or of one it extends, refers to; "" when it refers to none or is not known. */
  reference(table: string, field: string): string {
    const found = this.find(table, field);
    return typeof found === "string" ? found : "";
  }

  private *chain(table: string): Generator<string> {
    let at: string | undefined = table;
    for (let n = 0; at && n < MAX_PARENTS; n++) {
      yield at;
      at = this.parents.get(at);
    }
  }

  /** Whether the tables that `table` extends are known up to one that extends none: no row is missing, and no loop or too long a way stands between. */
  private rooted(table: string): boolean {
    let at = table;
    for (let n = 0; n < MAX_PARENTS; n++) {
      const parent = this.parents.get(at);
      if (parent === undefined) return false;
      if (parent === "") return true;
      at = parent;
    }
    return false;
  }

  /** Every table with fields, or with a row, and every field with its table. */
  *entries(): Generator<[table: string, field?: string]> {
    for (const table of this.parents.keys()) yield [table];
    for (const [table, own] of this.fields) for (const field of own.keys()) yield [table, field];
  }

  /** Whether a field or a table that is a person's here is none by `now`: one of this dictionary, or a field that `now` has on one of `tables`. */
  narrowedBy(now: PersonDictionary, tables: ReadonlySet<string>): boolean {
    for (const [table, field] of this.entries())
      if (field === undefined ? this.users(table) && !now.users(table) : this.compares(table, [field]) && !now.compares(table, [field])) return true;
    for (const [table, field] of now.entries())
      if (field !== undefined && tables.has(table) && this.compares(table, [field]) && !now.compares(table, [field])) return true;
    return false;
  }

  /** How many of the tables that a field refers to count as a person's only because nobody knows what they extend. */
  incomplete(): number {
    const tables = new Set<string>();
    for (const own of this.fields.values())
      for (const what of own.values()) if (typeof what === "string" && !this.rooted(what) && !this.extendsUser(what)) tables.add(what);
    return tables.size;
  }

  private find(table: string, field: string): typeof PLAIN | typeof CONTACT | string | undefined {
    for (const name of this.chain(table)) {
      const found = this.fields.get(name)?.get(field);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** True for sys_user and every table that is known to extend it. */
  private extendsUser(table: string): boolean {
    for (const name of this.chain(table)) if (name === USER_TABLE) return true;
    return false;
  }

  /** True for sys_user and every table that extends it, or that may: one whose parents are not all known (rooted). */
  private isUser(table: string): boolean {
    let known = this.family.get(table);
    if (known === undefined) {
      known = this.extendsUser(table) || !this.rooted(table);
      this.family.set(table, known);
    }
    return known;
  }

  /** The names of the fields of any table that refer to a table for which `counts` holds. */
  private referencesTo(counts: (table: string) => boolean): ReadonlySet<string> {
    const names = new Set<string>();
    for (const own of this.fields.values()) for (const [field, what] of own) if (typeof what === "string" && counts(what)) names.add(field);
    return names;
  }

  /**
   * The names of the fields of any table that refer to a user. A field that refers to a table whose parents are not all
   * known counts itself (compares), but its name says nothing of another table's field.
   */
  private userReferences(): ReadonlySet<string> {
    return (this.userFields ??= this.referencesTo((table) => this.extendsUser(table)));
  }

  /**
   * A field that is on no table the path reaches, by what a field of that name is elsewhere, and by its name. `open`: the path starts
   * on a table whose parents are not all known, so the field can be one that a parent has and that refers to such a table itself.
   */
  private unknown(field: string, open = false): boolean {
    return PERSON_NAME.test(field) || ACCOUNT_FIELDS.has(field) || this.contacts.has(field) || this.refersToUser(field, open);
  }

  private refersToUser(field: string, open: boolean): boolean {
    return this.userReferences().has(field) || (open && this.mayReferToUser(field));
  }

  named(name: string): Compared {
    return PERSON_NAME.test(name) ? "person" : false;
  }

  users(table: string): Compared {
    return this.isUser(table) ? "person" : false;
  }

  compares(table: string, path: readonly string[]): Compared {
    /** The table the path has reached; undefined where it cannot be followed. */
    let at: string | undefined = table;
    // Any other table that a path reaches is a person's when its parents are not all known.
    const open = table !== "" && this.isUser(table) && !this.extendsUser(table);
    for (const [n, field] of path.entries()) {
      const last = n === path.length - 1;
      const found: typeof PLAIN | typeof CONTACT | string | undefined = at ? this.find(at, field) : undefined;
      if (typeof found === "string") {
        if (this.isUser(found)) return "person";
        at = found;
      } else if (last) {
        if (found === undefined) return this.unknown(field, open) ? "person" : false;
        return found === CONTACT || ACCOUNT_FIELDS.has(field) || (USER_FIELDS.has(field) && this.isUser(at ?? "")) ? "person" : false;
      } else if (found === undefined && field.startsWith("ref_") && this.parents.has(field.slice(4))) {
        // `parent.ref_incident.caller_id`: the path goes on in the table it names.
        at = field.slice(4);
        if (this.isUser(at)) return "person";
      } else {
        if (found === undefined && this.refersToUser(field, open)) return "person";
        at = undefined;
      }
    }
    return false;
  }

  private mayReferToUser(field: string): boolean {
    return (this.maybeUserFields ??= this.referencesTo((table) => this.isUser(table))).has(field);
  }

  column(name: string): Compared {
    for (let at = name.indexOf("_"); at >= 0; at = name.indexOf("_", at + 1)) {
      const field = name.slice(at + 1);
      // A view's column names no table, so it can be a field that refers to a table whose parents are not all known.
      if (field && (USER_FIELDS.has(field) || this.unknown(field, true))) return "person";
    }
    return this.unknown(name) ? "person" : false;
  }
}

// --- what is shaped like an address or a number ---------------------------------------------------

/** An at sign, also as a URL and a string's escape write it. */
const AT = /@|%40|\\x40|\\u0040/gi;
const LOCAL = /[\p{L}\p{M}\p{N}._%+-]/u;
const DOMAIN = /[\p{L}\p{M}\p{N}.-]/u;
/** A host with a dot, whose last label is letters (so no version, `pkg@1.2.3`), or punycode. */
const HOST = /^[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}.-]*[\p{L}\p{M}\p{N}])?\.(?:[\p{L}\p{M}]{2,}|xn--[a-z0-9-]+)$/iu;

/** The character that ends at `at`, and the one that starts there, a surrogate pair as one. */
const before = (text: string, at: number): string => (/[\udc00-\udfff]/.test(text[at - 1] ?? "") && at > 1 ? text.slice(at - 2, at) : (text[at - 1] ?? ""));
const from = (text: string, at: number): string => String.fromCodePoint(text.codePointAt(at) ?? 0);

/** The parts of `text` that are shaped like an e-mail address, in order. Linear: no character is read for two at signs, on either side. */
export function emailRanges(text: string): Range[] {
  const ranges: Range[] = [];
  let floor = 0;
  AT.lastIndex = 0;
  for (let match = AT.exec(text); match; match = AT.exec(text)) {
    const end = match.index + match[0].length;
    let start = match.index;
    while (start > floor) {
      const c = before(text, start);
      // An apostrophe inside a name (`o'brien@…`), not the quote that opens a literal.
      if (!LOCAL.test(c) && !(c === "'" && start - 1 > floor && LOCAL.test(before(text, start - 1)) && start < match.index)) break;
      start -= c.length;
    }
    let stop = end;
    while (stop < text.length && DOMAIN.test(from(text, stop))) stop += from(text, stop).length;
    const next = stop;
    while (stop > end && /[.-]/.test(text[stop - 1] as string)) stop--;
    // `jane@example.com.Then`: a sentence glued to the address goes with it.
    if (start < match.index && HOST.test(text.slice(end, stop))) {
      ranges.push([start, stop]);
      floor = stop;
      AT.lastIndex = Math.max(stop, end);
    } else floor = Math.min(end, next);
  }
  return ranges;
}

/** A run of digits with the signs phone numbers are written with. */
const PHONE = /(?<![\w.+-])(?:\+|\(\+?)?\d(?:[\d ().\/-]{0,30}\d)(?![\w-])/g;

/** The parts of `text` that are shaped like a phone number, in order: 8 to 15 digits, after a `+` or with separators, and no date. */
export function phoneRanges(text: string): Range[] {
  const ranges: Range[] = [];
  for (const match of text.matchAll(PHONE)) {
    const [whole] = match;
    const digits = whole.replace(/\D/g, "").length;
    if (digits < 8 || digits > 15) continue;
    if (!whole.startsWith("+") && !/\d[ ().-]+\d/.test(whole)) continue;
    if (/^\d{4}-\d{2}-\d{2}/.test(whole) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(whole)) continue;
    ranges.push([match.index, match.index + whole.length]);
  }
  return ranges;
}

/** The `phone` line of the masking gate's record (B-245). */
export interface PhoneRecord {
  maskVersion: number;
  phone?: { precision: number; passed: boolean };
}

/** The share of what the phone rule finds that must be phone numbers (OD-31 C4). */
export const PHONE_PRECISION = 0.99;

/**
 * Whether phone numbers are masked by their shape: only with a passing `phone` line of the running
 * `version`. B-245 ships the record; until then there is none, and only a test hands one in.
 */
export const phoneRuleOn = (version: number, record?: PhoneRecord): boolean =>
  record?.maskVersion === version && record.phone?.passed === true && record.phone.precision >= PHONE_PRECISION;

/** `source` with what `ranges` finds replaced by `marker`: in its literals, comments and regular expressions, or anywhere when it does not parse. */
function maskShapes(source: string, ranges: (text: string) => Range[], marker: string): string {
  const masked = maskLiterals(source, { marker, ranges });
  return masked.ok ? masked.value : replaceRanges(source, ranges(source), marker);
}

/**
 * The script of a journal line with the e-mail addresses in it masked, and the phone numbers where `record` passes their rule
 * (phoneRuleOn); its secrets are masked already.
 */
export function maskContacts(script: string, record?: PhoneRecord): string {
  const masked = maskShapes(script, emailRanges, EMAIL_MARK);
  return phoneRuleOn(MASK_VERSION, record) ? maskShapes(masked, phoneRanges, PHONE_MARK) : masked;
}

// --- kept conditions ------------------------------------------------------------------------------

/** What B-314's parser gives of an encoded query, as far as it is read here. */
export interface ReadQuery {
  groups: ReadonlyArray<{ terms: readonly ReadTerm[] }>;
  labels: readonly unknown[];
  errors: readonly unknown[];
}
export interface ReadTerm {
  kind: string;
  start: number;
  end: number;
  field?: { path: readonly string[]; start: number; end: number };
  operator?: string;
  valueStart?: number;
  valueEnd?: number;
  script: boolean;
  valueField?: unknown;
}

/**
 * What a kept condition is. `query`: an encoded query, or a `javascript:` qualifier; `script`: a
 * JavaScript expression (a UI action's condition); `join`: the join clause of a database view.
 */
export type ConditionKind = "query" | "script" | "join";

export interface ConditionContext {
  /** The table the condition is on; "" when it is not known. */
  table: string;
  fields: PersonFields;
  parse(query: string): ReadQuery;
}

const MARKED = /^\s*\[REDACTED:[a-z]+\]\s*$/;
/** A literal that identifies nobody, whatever it is compared with: a sys_id, a truth value, and what has no letter and no digit. */
const NOBODY = /^\s*(?:[0-9a-f]{32}|true|false|[^\p{L}\p{N}]*)\s*$/u;
/** A literal that can be nobody's: also a number shorter than a phone number, and a date. */
const NOT_A_PERSON = /^\s*(?:-?\d{1,6}|\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?|NULL|null|global)\s*$/;
const keeps = (value: string, compared: Compared): boolean => MARKED.test(value) || NOBODY.test(value) || (compared === "any" && NOT_A_PERSON.test(value));

/** Operators whose value says when, not what: kept where the field is not known. */
const WHEN: ReadonlySet<string> = new Set(["ON", "NOTON", "DATEPART", "RELATIVEGT", "RELATIVELT", "RELATIVEGE", "RELATIVELE", "RELATIVEEE"]);

const SCRIPT = /^(\s*javascript:)([\s\S]*)$/i;

/** `javascript:…`: the script's literals masked; whole when it does not parse. `compared`: the script gives what a person's field is compared with. */
function maskScriptValue(prefix: string, script: string, context: ConditionContext, compared: Compared = false): string {
  return prefix + (maskCondition(script, context, compared) ?? PERSON_MARKER);
}

/** The value of one term that is compared with a person's field. */
function maskValue(value: string, { operator = "", valueField }: Pick<ReadTerm, "operator" | "valueField">, compared: Compared): string {
  const part = (text: string): string => (keeps(text, compared) ? text : PERSON_MARKER);
  if (compared === "any" && WHEN.has(operator)) return value;
  if (operator === "IN" || operator === "NOT IN") return value.split(",").map(part).join(",");
  if (valueField !== undefined) return value.split("@").map((text, n) => (n === 0 ? text : part(text))).join("@"); // prettier-ignore
  if (keeps(value, compared) || (value.includes("@") && value.split("@").every((text) => text !== "" && keeps(text, compared)))) return value;
  return PERSON_MARKER;
}

const maskAddresses = (value: string): string => replaceRanges(value, emailRanges(value), PERSON_MARKER);

/** A value, or one end of a BETWEEN, that a script gives; a script after other text cannot be read. */
function maskScripted(value: string, term: ReadTerm, context: ConditionContext, compared: Compared): string {
  const script = SCRIPT.exec(value);
  if (script) return maskScriptValue(script[1] as string, script[2] as string, context, compared);
  if (/javascript:/i.test(value)) return PERSON_MARKER;
  return compared ? maskValue(value, term, compared) : maskAddresses(value);
}

/** The terms of a query that a person's field is compared in, as edits of its text; undefined when one cannot be read. */
function termEdits(text: string, query: ReadQuery, context: ConditionContext): Array<{ start: number; end: number; text: string }> | undefined {
  const edits: Array<{ start: number; end: number; text: string }> = [];
  for (const { terms } of query.groups) {
    for (const term of terms) {
      if (term.kind === "related") {
        const masked = maskRelated(text.slice(term.start, term.end), context);
        if (masked === undefined) return undefined;
        edits.push({ start: term.start, end: term.end, text: masked });
        continue;
      }
      if (term.operator === undefined || term.valueStart === undefined || term.valueEnd === undefined) return undefined;
      if (term.kind === "condition" && !term.field) return undefined;
      // A full-text search reads every field, a person's too.
      const compared = term.field ? context.fields.compares(context.table, term.field.path) : "person";
      const value = text.slice(term.valueStart, term.valueEnd);
      const masked = term.script
        ? // `BETWEENjavascript:…@javascript:…` holds two scripts; an `@` inside one leaves parts that do not parse, masked whole.
          value
            .split(/@(?=javascript:)/i)
            .map((part) => maskScripted(part, term, context, compared))
            .join("@")
        : compared
          ? maskValue(value, term, compared)
          : maskAddresses(value);
      if (masked !== value) edits.push({ start: term.valueStart, end: term.valueEnd, text: masked });
    }
  }
  return edits;
}

/** A related-list query, `RLQUERY<table>.<field>,<count>^<conditions>^ENDRLQUERY`: its conditions are on that table. */
function maskRelated(text: string, context: ConditionContext): string | undefined {
  const parts = /^(RLQUERY([a-z0-9_]+)\.[a-z0-9_.]+,[<>=!]{0,2}\d+(?:,[a-z0-9_]*)?)(?:\^([\s\S]*))?\^ENDRLQUERY$/.exec(text);
  if (!parts) return undefined;
  const [, head = "", table = "", conditions] = parts;
  if (conditions === undefined) return text;
  return `${head}^${maskQuery(conditions, { ...context, table })}^ENDRLQUERY`;
}

const isWhole = (query: ReadQuery): boolean => query.errors.length === 0 && query.labels.length === 0;

/** The same fields, operators and order, whatever the values. */
const shapeOf = (query: ReadQuery): string =>
  JSON.stringify(query.groups.map(({ terms }) => terms.map(({ kind, field, operator }) => [kind, field?.path, operator])));

/** An encoded query; masked whole when the parser reports an error, or a name that is no field's. */
function maskQuery(text: string, context: ConditionContext): string {
  if (text === "" || MARKED.test(text)) return text;
  const script = SCRIPT.exec(text);
  if (script) return maskScriptValue(script[1] as string, script[2] as string, context);
  const query = context.parse(text);
  const edits = isWhole(query) ? termEdits(text, query, context) : undefined;
  if (!edits) return PERSON_MARKER;
  if (!edits.length) return text;
  let out = "";
  let at = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  out += text.slice(at);
  if (out === text) return text;
  const after = context.parse(out);
  return isWhole(after) && shapeOf(after) === shapeOf(query) ? out : PERSON_MARKER;
}

// --- conditions in JavaScript ------------------------------------------------------------------------

/** The literals of a condition in JavaScript masked (person-code.ts): the expression's text, or undefined when it cannot be read. */
function maskCondition(text: string, context: ConditionContext, given: Compared = false): string | undefined {
  if (text.trim() === "" || MARKED.test(text)) return text;
  const { fields, table, parse } = context;
  return maskCode(text, {
    fields,
    table,
    given,
    keeps,
    ranges: (literal) => literalRanges(literal, context),
    isQuery: (literal) => isQueryPart(literal, parse),
    terms: (literal) => queryTerms(literal, context),
  });
}

/** What joins a part of a query to what stands before it: `^`, `^OR`, and `OR` where the `^` is the end of another text. */
const TERM_LEAD = /^\^?(?:OR|NQ)(?=[a-z0-9]|RLQUERY)|^\^/;

/** True for a text that is a part of an encoded query from its start to its end: `assigned_to=`, `^active=true`. */
function isQueryPart(text: string, parse: ConditionContext["parse"]): boolean {
  const body = text.replace(TERM_LEAD, "").replace(/\^$/, "");
  if (body === "") return true;
  const read = parse(body);
  return isWhole(read) && read.groups.every(({ terms }) => terms.every(({ kind, field }) => kind !== "related" && field !== undefined));
}

/** Operators that take no value: a term with one compares nothing. */
const WITHOUT_VALUE: ReadonlySet<string> = new Set(["ISEMPTY", "ISNOTEMPTY", "EMPTYSTRING", "ANYTHING", "VALCHANGES"]);

/** A term in a text of a script that reads as an encoded query or as a part of one. */
interface TextTerm extends QueryText {
  operator: string;
  valueField?: unknown;
}

/**
 * The terms of a script's text, a part of a query or not: `^email=`. The table is the condition's, or another's. A term
 * whose operator is missing has "" for it, and one of a related-list query is on that query's table.
 */
function* readTerms(text: string, { fields, table, parse }: ConditionContext, related = false): Generator<TextTerm> {
  // A literal opens a query or goes on with one (`'^email=' + value`).
  const lead = TERM_LEAD.exec(text)?.[0].length ?? 0;
  for (const { terms } of parse(text.slice(lead)).groups) {
    for (const term of terms) {
      const { kind, field, operator = "", valueStart = term.end, valueEnd = term.end, valueField } = term;
      if (kind === "related") {
        const [start, end] = [term.start + lead, term.end + lead];
        const head = /^RLQUERY([a-z0-9_]*)[^^]*\^/.exec(text.slice(start, end));
        if (!head) continue;
        if (related) {
          // One in another is no form of the platform's: nobody reads it.
          yield { path: [], compared: "person", start, end: start, operator: "=", valueStart: start, valueEnd: end };
          continue;
        }
        const from = start + head[0].length;
        for (const inner of readTerms(text.slice(from, end), { fields, table: head[1] ?? "", parse }, true))
          yield { ...inner, start: inner.start + from, end: inner.end + from, valueStart: inner.valueStart + from, valueEnd: inner.valueEnd + from };
        continue;
      }
      if (kind === "condition" && !field) continue;
      if (WITHOUT_VALUE.has(operator) && valueStart === valueEnd) continue;
      const path = field?.path ?? [];
      yield {
        path,
        // A full-text search reads every field, a person's too.
        compared: field ? fields.compares(table, path) || fields.compares("", path) : "person",
        start: (field?.start ?? term.start) + lead,
        end: (field?.end ?? term.start) + lead,
        operator,
        valueField,
        valueStart: valueStart + lead,
        valueEnd: valueEnd + lead,
      };
    }
  }
}

/** readTerms in the order of the text, read as it is and with each `^^` as the end of a term: parts that join to one may each bring a `^`. */
function queryTerms(text: string, context: ConditionContext): TextTerm[] {
  const terms = [...readTerms(text, context)];
  if (text.includes("^^")) terms.push(...readTerms(text.replaceAll("^^", " ^"), context));
  return terms.sort((a, b) => a.start - b.start);
}

/** What goes of a literal's text in a condition: an address, and the values of an encoded query's terms on a person's field. */
function literalRanges(text: string, context: ConditionContext): Range[] {
  const ranges = emailRanges(text);
  if (!/[=<>A-Z]/.test(text)) return ranges;
  for (const { compared, operator, valueStart, valueEnd, valueField } of queryTerms(text, context)) {
    const value = text.slice(valueStart, valueEnd);
    if (!operator || !compared || /^(?:\$\{x\})?$/.test(value) || maskValue(value, { operator, valueField }, compared) === value) continue;
    ranges.push([valueStart, valueEnd]);
  }
  return merged(ranges);
}

/** Ranges in order, the ones that touch or overlap as one. */
function merged(ranges: Range[]): Range[] {
  const out: Range[] = [];
  for (const [start, end] of ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out.at(-1);
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

// --- join clauses ---------------------------------------------------------------------------------------

const JOIN_TOKEN = /\s+|(&&|\|\||\(|\)|\b(?:AND|OR)\b)|(==?|!=|<>|<=|>=|<|>)|('[^']*'|"[^"]*")|(\[REDACTED:[a-z]+\])|(-?\d+(?:\.\d+)?)|([A-Za-z_][\w.]*)/iy;

/** A join clause, `usr_email = 'x' && usr_sys_id = mem_user`: the other side of a column that a person's field gives; whole when it has another form. */
function maskJoin(text: string, { fields }: ConditionContext): string {
  if (text.trim() === "" || MARKED.test(text)) return text;
  interface Operand {
    start: number;
    end: number;
    text: string;
    /** A column, or a literal's text between its quotes. */
    column: boolean;
    quote: string;
  }
  const edits: Array<[number, number, string]> = [];
  let operands: Operand[] = [];
  let operators = 0;
  const close = (): boolean => {
    const complete = (operands.length === 0 && operators === 0) || (operands.length === 2 && operators === 1);
    const by = operands.reduce<Compared>((found, operand) => strongest(found, operand.column && fields.column(operand.text)), false);
    if (by) {
      for (const operand of operands) {
        if (operand.column || keeps(operand.text, by)) continue;
        edits.push([operand.start, operand.end, operand.quote + PERSON_MARKER + operand.quote]);
      }
    } else {
      // An address goes whatever column stands beside it.
      for (const { start, end, text: literal, quote } of operands) {
        const masked = maskAddresses(literal);
        if (masked !== literal) edits.push([start, end, quote + masked + quote]);
      }
    }
    operands = [];
    operators = 0;
    return complete;
  };
  for (let at = 0; at < text.length;) {
    JOIN_TOKEN.lastIndex = at;
    const match = JOIN_TOKEN.exec(text);
    if (!match) return PERSON_MARKER;
    const [whole, joint, operator, quoted, marker, number, word] = match;
    const end = at + whole.length;
    if (joint !== undefined) {
      if (!close()) return PERSON_MARKER;
    } else if (operator !== undefined) operators++;
    else if (quoted !== undefined || marker !== undefined || number !== undefined || word !== undefined) {
      // A column of a view is `<prefix>_<field>`; another word is a value written without its quotes.
      const literal = quoted !== undefined ? quoted.slice(1, -1) : whole;
      operands.push({ start: at, end, text: literal, column: word?.includes("_") === true, quote: quoted !== undefined ? whole.charAt(0) : "" });
    }
    at = end;
  }
  if (!close()) return PERSON_MARKER;
  let out = "";
  let at = 0;
  for (const [start, end, value] of edits.sort((a, b) => a[0] - b[0])) {
    out += text.slice(at, start) + value;
    at = end;
  }
  return out + text.slice(at);
}

/** A kept condition with the literals that identify a person masked; masking it again changes nothing. Its secrets are masked already. */
export function maskPersons(kind: ConditionKind, text: string, context: ConditionContext): string {
  switch (kind) {
    case "query":
      return maskQuery(text, context);
    case "script":
      return maskCondition(text, context) ?? PERSON_MARKER;
    case "join":
      return maskJoin(text, context);
  }
}

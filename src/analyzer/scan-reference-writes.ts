// The writes that reach the records a record's references name, in a script that does not parse
// (B-946 review round 1). Pure: no I/O.
//
// As rules/reference-writes.ts on the walk, for the text scan (fallback.ts): where the text names
// `updateWithReferences` or `insertWithReferences`, a field one of the list's rows names, set or read
// anywhere in it, may be set on a referenced record, and so may one whose name the scan cannot read.
// The scan knows no table of a reference, so a field that only the run's knowledge tells is none here.

import type { StringLiteral } from "./fallback.js";
import { REFERENCE_METHODS } from "./rules/reference-writes.js";

const WORD = /(?:[\p{ID_Continue}$\u200c\u200d]|\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\}))+/gu;
/** A field's name as a string gives it: alone, or at the end of a dot-walk. */
const FIELD_TEXT = /^\s*(?:\w+\.)*(\w+)\s*$/;
/** The fields of an encoded query's terms. */
const QUERY_FIELD = /(?:^|\^)(?:\w+\.)*(\w+)\s*=/g;
/** What may stand between a JSON key and its value, the white space of an encoded text (`\n`) too. */
const JSON_COLON = /(?:\s|\\+[nrt])*:/y;
/** `x[k] = v`, by what follows the bracket: an assignment, compound ones too, and no comparison or arrow. */
const ASSIGNS = /^(?:[-+*/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)?=(?![=>])/;

export interface ReferenceText {
  /** The code, its strings, templates' text and comments blanked. */
  readonly masked: string;
  readonly strings: readonly StringLiteral[];
  readonly joined: readonly StringLiteral[];
  readonly texts: ReadonlyArray<{ readonly start: number; readonly value: string }>;
  /** The script has a `with`, inside which a bare name may be a field. */
  readonly hasWith: boolean;
  readonly decode: (word: string) => string;
  readonly skip: (k: number) => number;
  readonly back: (k: number) => number;
  /** The end of the argument, or the bracket's content, that starts at an offset. */
  readonly argumentEnd: (k: number) => number;
}

/**
 * The keys of JSON text in `value` (`{"a": 1}`), which code may parse and copy, encoded any number
 * of times (`{\"a\":1}`): what stands from one quote to the next, where a colon follows (B-946
 * review round 4). Each part of the text is read once, so the cost is linear in its length, and a key has no bound.
 */
function* jsonKeys(value: string): Generator<string> {
  let from = -1;
  for (let at = value.indexOf('"'); at >= 0; at = value.indexOf('"', at + 1)) {
    JSON_COLON.lastIndex = at + 1;
    if (from >= 0 && JSON_COLON.test(value))
      yield value
        .slice(from + 1, at)
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)))
        .replaceAll("\\", "");
    from = at;
  }
}

/** For each offset, 1 where the innermost bracket open there is a brace. */
function braces(m: string): Uint8Array {
  const out = new Uint8Array(m.length);
  const open: string[] = [];
  for (let k = 0; k < m.length; k++) {
    const c = m[k]!;
    if (c === "(" || c === "[" || c === "{") open.push(c);
    else if (c === ")" || c === "]" || c === "}") open.pop();
    else if (open.at(-1) === "{") out[k] = 1;
  }
  return out;
}

/** Where the text names a method that writes the referenced records, and the fields it may set there; undefined for a text that names none. */
export function scanReferenceWrites(text: ReferenceText): { at: number; what: string; fields: string[]; unread: boolean } | undefined {
  const { masked: m, decode, skip, back, argumentEnd } = text;
  const values = [...text.strings, ...text.joined, ...text.texts];
  const words = [...m.matchAll(WORD)].map((match) => ({ at: match.index, end: match.index + match[0].length, name: decode(match[0]) }));
  const site =
    words.find(({ name }) => REFERENCE_METHODS.has(name)) ??
    values.map((v) => ({ at: v.start, name: v.value })).find(({ name }) => REFERENCE_METHODS.has(name));
  if (!site) return undefined;
  const fields = new Set<string>();
  let unread = false;
  for (const { value } of values) {
    const name = FIELD_TEXT.exec(value)?.[1];
    if (name !== undefined) fields.add(name.toLowerCase());
    for (const match of value.matchAll(QUERY_FIELD)) fields.add(match[1]!.toLowerCase());
    for (const key of jsonKeys(value)) fields.add(key.toLowerCase());
  }
  // A literal, or literals joined by `+`, that are the whole of what stands from `k` to `end`.
  const ends = new Map([...text.strings, ...text.joined].map((s) => [s.start, s.end]));
  const isLiteral = (k: number, end: number): boolean => {
    const literal = Math.max(ends.get(k) ?? -1, 0);
    return (literal > 0 && skip(literal) === end) || /^\d+\s*$/.test(m.slice(k, end));
  };
  // An unquoted key, by what stands after it: `k: v`, and in braces `{ k }`, `k() {}`, `get k() {}`.
  // A label, a `case` and a choice's name meet the first too (fail closed).
  const inBraces = braces(m);
  const isKey = (at: number, end: number): boolean => {
    const next = m[skip(end)];
    if (next === ":") return true;
    const last = back(at - 1);
    if (next === "(" && (m[last] === "t" || m[last] === "*")) return m[last] === "*" || /(?<![\w$.])get$/.test(m.slice(Math.max(0, last - 3), last + 1));
    return (next === "," || next === "}" || next === "(") && (m[last] === "{" || m[last] === ",") && inBraces[at] === 1;
  };
  // Where `getElement('a.b')` ends: its text gives the element's field, which is among the strings'.
  const elements = new Set<number>();
  for (const { end, name } of words) {
    const paren = name === "getElement" ? skip(end) : -1;
    if (m[paren] !== "(") continue;
    const first = skip(paren + 1);
    const stop = argumentEnd(first);
    if (m[stop] === ")" && isLiteral(first, stop)) elements.add(stop);
  }
  for (const { at, end, name } of words) {
    const dot = back(at - 1);
    const member = m[dot] === "." && m[dot - 1] !== ".";
    // An object literal's key gives its name to code that copies it (B-946 review round 2).
    if (member || text.hasWith || isKey(at, end)) fields.add(name.toLowerCase());
    if (name === "applyTemplate") unread = true;
    if (name !== "setValue" && name !== "setDisplayValue") continue;
    const paren = skip(end);
    if (m[paren] !== "(") {
      unread = true;
      continue;
    }
    const first = skip(paren + 1);
    const stop = argumentEnd(first);
    if (m[stop] === ",") unread ||= !isLiteral(first, stop);
    else {
      // An element's own setter: its field is the member before it, where the text has one.
      const last = back(dot - 1);
      if (member && elements.has(last)) continue;
      const owner = /[\w$]+$/.exec(m.slice(Math.max(0, last - 128), last + 1))?.[0];
      unread ||= !member || owner === undefined || m[back(last - owner.length)] !== ".";
    }
  }
  for (let k = m.indexOf("["); k >= 0 && !unread; k = m.indexOf("[", k + 1)) {
    const before = m[back(k - 1)];
    if (before === undefined || !/[\w$)\]{,]/.test(before)) continue;
    // `{ [k]: v }`: a key the scan reads only as a literal.
    if (before === "{" || before === ",") {
      if (inBraces[k - 1] !== 1 && before !== "{") continue;
      const key = skip(k + 1);
      const close = argumentEnd(key);
      if (m[close] === "]" && m[skip(close + 1)] === ":") unread = !isLiteral(key, close);
      continue;
    }
    const first = skip(k + 1);
    const stop = argumentEnd(first);
    if (m[stop] === "]" && ASSIGNS.test(m.slice(skip(stop + 1), skip(stop + 1) + 5))) unread = !isLiteral(first, stop);
  }
  return { at: site.at, what: site.name, fields: [...fields], unread };
}

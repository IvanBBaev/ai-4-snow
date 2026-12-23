// The operations of a key-management namespace in a script that does not parse (B-946). Pure: no I/O.
//
// The never list's `namespaces` matcher (`sn_kmf_ns`) on the text scan (fallback.ts), as
// rules/key-management.ts reads it on the walk: the scan reads one form of an operation,
// `new sn_kmf_ns.KMFCryptoOperation(module, 'LITERAL')`, and a member of the namespace by its name.
// An operation or a member whose name holds one of the matcher's words is the row's, and so is every
// other use of the namespace or the class, whose operation the scan does not read (fail closed). As on
// the walk, a string spelled as such an operation is one wherever it stands in a script that names the
// namespace in its code or as a string that is no data (`isData`: a query value, a log text).

import { neverNamespaceHit, neverOperationWord, type NeverHit, type NeverNamespaceMatcher } from "../never/index.js";
import type { StringLiteral } from "./fallback.js";
import { OPERATION_CLASS, OPERATION_NAME } from "./rules/key-management.js";

const WORD = /(?:[\p{ID_Continue}$\u200c\u200d]|\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\}))+/gu;
const WORD_AT = new RegExp(WORD.source, "uy");
/** The furthest the second argument is looked for from the call's parenthesis. */
const MAX_ARGUMENT = 4096;

export interface ScannedKeyManagementUse {
  readonly at: number;
  readonly hit: NeverHit<NeverNamespaceMatcher>;
  readonly how: string;
  /** The scan read the operation's name. */
  readonly read: boolean;
}

export interface KeyManagementText {
  /** The code, its strings, templates' text and comments blanked. */
  readonly masked: string;
  /** The string literals, and the ones joined by `+`, as one each. */
  readonly strings: readonly StringLiteral[];
  readonly joined: readonly StringLiteral[];
  /** Other texts the script holds, each with its offset (a template's). */
  readonly texts: ReadonlyArray<{ readonly start: number; readonly value: string }>;
  /** True for a string literal that is a whole argument the instance reads as data. */
  readonly isData: (literal: StringLiteral) => boolean;
  /** Decodes the escapes of an identifier. */
  readonly decode: (word: string) => string;
  /** The offset of the first character at or after `k` that is no white space. */
  readonly skip: (k: number) => number;
}

const UNREAD = "where the scan cannot read the operation";

/** Every use of a listed namespace in the text that the row takes, in the text's order; `named` false when the text names none but as data. */
export function scanKeyManagement({ masked, strings, joined, texts, isData, decode, skip }: KeyManagementText): {
  named: boolean;
  uses: ScannedKeyManagementUse[];
} {
  const uses: ScannedKeyManagementUse[] = [];
  const classes: number[] = [];
  let found: NeverHit<NeverNamespaceMatcher> | undefined;
  const wordAt = (k: number): string | undefined => {
    WORD_AT.lastIndex = k;
    return WORD_AT.exec(masked)?.[0];
  };
  for (const match of masked.matchAll(WORD)) {
    const word = decode(match[0]);
    const end = match.index + match[0].length;
    if (word === OPERATION_CLASS) classes.push(end);
    const hit = neverNamespaceHit(word);
    if (!hit) continue;
    found ??= hit;
    const dot = skip(end);
    const member = masked[dot] === "." ? wordAt(skip(dot + 1)) : undefined;
    if (member !== undefined) {
      const name = decode(member);
      if (neverOperationWord(hit.matcher, name) !== undefined) uses.push({ at: match.index, hit, how: `for ${name}`, read: true });
    } else if (!/(?<![\w$.])typeof\s*$/.test(masked.slice(Math.max(0, match.index - 16), match.index))) {
      uses.push({ at: match.index, hit, how: UNREAD, read: false });
    }
  }
  for (const text of [...strings, ...joined, ...texts]) {
    const { start, value } = text;
    const hit = neverNamespaceHit(value);
    if (!hit || ("end" in text && isData(text as StringLiteral))) continue;
    found ??= hit;
    uses.push({ at: start, hit, how: `${UNREAD}: the namespace is named by a string`, read: false });
  }
  if (!found) return { named: false, uses };
  const stringAt = new Map(strings.map((s) => [s.start, s]));
  for (const end of classes) {
    const at = end - OPERATION_CLASS.length;
    const operation = secondArgument(masked, skip(end), stringAt, skip);
    if (operation === undefined) uses.push({ at: Math.max(0, at), hit: found, how: UNREAD, read: false });
    else if (neverOperationWord(found.matcher, operation) !== undefined)
      uses.push({ at: Math.max(0, at), hit: found, how: `for the operation ${operation}`, read: true });
  }
  const read = new Set(uses.filter((use) => use.read).map((use) => use.how));
  for (const text of [...strings, ...joined, ...texts]) {
    const { start, value } = text;
    if (!OPERATION_NAME.test(value) || neverOperationWord(found.matcher, value) === undefined || ("end" in text && isData(text as StringLiteral))) continue;
    const how = `for the operation ${value}`;
    if (!read.has(how)) uses.push({ at: start, hit: found, how, read: true });
  }
  return { named: true, uses: uses.sort((a, b) => a.at - b.at) };
}

/** The string literal that is the whole second argument of the call whose parenthesis is at `open`, or undefined. */
function secondArgument(masked: string, open: number, stringAt: ReadonlyMap<number, StringLiteral>, skip: (k: number) => number): string | undefined {
  if (masked[open] !== "(") return undefined;
  let depth = 0;
  for (let k = open + 1; k < masked.length && k - open <= MAX_ARGUMENT; k++) {
    const c = masked[k]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      if (depth-- === 0) return undefined;
    } else if (c === "," && depth === 0) {
      const literal = stringAt.get(skip(k + 1));
      const after = literal && masked[skip(literal.end)];
      return literal && (after === ")" || after === ",") ? literal.value : undefined;
    }
  }
  return undefined;
}

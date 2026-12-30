// What the text scan reads of a script that does not parse, for the checks that tie one place of the
// text to another (scan-loads.ts, scan-windows.ts): its words, its brackets, where a statement
// starts, where an expression ends, and the member or the call after one. Pure: no I/O.

import type { MaskedSource, StringLiteral, TemplateParts } from "./fallback.js";

const ID_CHARS = "\\p{ID_Continue}$\\u200c\\u200d";
const WORDS = new RegExp(`(?:[${ID_CHARS}]|\\\\u(?:[0-9a-fA-F]{4}|\\{[0-9a-fA-F]+\\}))+`, "gu");

export const DECLARES: ReadonlySet<string> = new Set(["var", "let", "const"]);
/** Words after which a statement starts. */
export const STARTS: ReadonlySet<string> = new Set(["else", "do"]);
/** Words that take the expression after them as their operand, also on the next line. */
export const OPERATORS: ReadonlySet<string> = new Set([
  "return",
  "typeof",
  "in",
  "of",
  "instanceof",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "yield",
  "await",
]);

/** Words before `(…) {` that take no parameters. */
export const HEADS: ReadonlySet<string> = new Set(["if", "for", "each", "while", "switch", "with", "let"]);
/** A word of the masked text. */
export interface Word {
  text: string;
  start: number;
  end: number;
}

/** A member after an expression: its name if the scan can read it, where the name starts and the member ends. */
export interface Member {
  name: string | undefined;
  at: number;
  end: number;
}

export type ScanText = ReturnType<typeof scanText>;

/** The text of a string, or of a template with no `${…}`; undefined for a template with one. */
export const literalText = (literal: StringLiteral | TemplateParts): string | undefined =>
  "value" in literal ? literal.value : literal.holes.length === 0 ? (literal.quasis[0] ?? "") : undefined;

/** The structure of a masked script; `decode` reads a word's escapes. Linear in the script's length. */
export function scanText({ text: m, strings, templates }: MaskedSource, decode: (word: string) => string) {
  const n = m.length;
  const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);
  // For each offset, the next character that is no space and the last one before it.
  const nextChar = new Int32Array(n + 1).fill(n);
  const lastChar = new Int32Array(n + 1).fill(-1);
  for (let at = 0; at < n; at++) lastChar[at + 1] = isSpace(m[at]) ? lastChar[at]! : at;
  for (let at = n - 1; at >= 0; at--) nextChar[at] = isSpace(m[at]) ? nextChar[at + 1]! : at;
  const skip = (k: number): number => nextChar[Math.min(k, n)]!;

  const words: Word[] = [...m.matchAll(WORDS)].map((match) => ({ text: decode(match[0]), start: match.index, end: match.index + match[0].length }));
  const wordFrom = new Map(words.map((word) => [word.start, word]));
  const wordTo = new Map(words.map((word) => [word.end, word]));
  const literalAt = new Map([...strings, ...templates].map((literal) => [literal.start, literal]));
  const stringAt = new Map(strings.map((s) => [s.start, s.value]));
  const brokenBetween = (from: number, to: number): boolean => /[\n\r\u2028\u2029]/.test(m.slice(from, to));
  const assignedAt = (at: number): boolean => m[at] === "=" && m[at + 1] !== "=" && m[at + 1] !== ">";
  /** The word before offset `k`, unless it is a member's name. */
  const wordBefore = (k: number): string | undefined => {
    const word = wordTo.get(lastChar[k]! + 1);
    return word && m[lastChar[word.start]!] !== "." ? word.text : undefined;
  };

  // The brackets: where each closes, the one around each word and `(`, and the `:` of a switch's labels.
  const closeOf = new Map<number, number>();
  const openOf = new Map<number, number>();
  const around = new Map<number, number>();
  const labels = new Set<number>();
  const switches = new Set<number>();
  let stray = false;
  let unclosed = n;
  const open: Array<{ at: number; switches: boolean; ternaries: number }> = [];
  // A bracket a regex or an E4X literal holds, which the mask may leave, has no partner: a `}` passes the `(` and `[` it
  // finds open, a closer of another kind is none, and what stays open is around nothing.
  let braces = 0;
  const outer = new Map<number, number>();
  for (let at = 0; at < n; at++) {
    const c = m[at]!;
    const top = open[open.length - 1];
    if (c === "(" || wordFrom.has(at)) around.set(at, top?.at ?? -1);
    if ("([{".includes(c)) {
      const head = c === "{" ? openOf.get(lastChar[at]!) : undefined;
      outer.set(at, top?.at ?? -1);
      const switched = head !== undefined && wordBefore(head) === "switch";
      if (switched) switches.add(at);
      open.push({ at, switches: switched, ternaries: 0 });
      if (c === "{") braces++;
    } else if (")]}".includes(c)) {
      if (c === "}") {
        if (braces === 0) {
          stray = true;
          continue;
        }
        while (m[open[open.length - 1]!.at] !== "{") unclosed = Math.min(unclosed, open.pop()!.at);
        braces--;
      } else if (!top || m[top.at] !== (c === ")" ? "(" : "[")) {
        stray = true;
        continue;
      }
      const opened = open.pop()!;
      closeOf.set(opened.at, at);
      openOf.set(at, opened.at);
    } else if (top?.switches && c === "?" && m[at + 1] !== "?" && m[at - 1] !== "?" && (m[at + 1] !== "." || /\d/.test(m[at + 2] ?? ""))) top.ternaries++;
    else if (top?.switches && c === ":" && m[at + 1] !== ":" && m[at - 1] !== ":") {
      if (top.ternaries > 0) top.ternaries--;
      else labels.add(at);
    }
  }

  // The nearest bracket around each one that closes.
  const closed = new Map<number, number>([[-1, -1]]);
  for (const [at, next] of outer) closed.set(at, closeOf.has(at) ? at : closed.get(next)!);
  /** The `(` at `k` opens a function's parameters. */
  const isFunctionHead = (k: number): boolean => {
    if (wordBefore(k) === "function") return true;
    const name = wordTo.get(lastChar[k]! + 1);
    return name !== undefined && wordBefore(name.start) === "function";
  };

  /** An expression that ends at `end` ends there: nothing in the text after it goes on with it. */
  const ends = (end: number): boolean => {
    const at = skip(end);
    if (at >= n || ";,)}".includes(m[at]!)) return true;
    const word = wordFrom.get(at);
    const step = (m[at] === "+" || m[at] === "-") && m[at + 1] === m[at];
    return brokenBetween(end, at) && (word ? word.text !== "in" && word.text !== "instanceof" : step || "'\"{!~".includes(m[at]!));
  };
  /** A statement starts with the word or the `(` at `start`: nothing before it takes the value of what stands there. */
  const starts = (start: number): boolean => {
    const block = closed.get(around.get(start) ?? -1)!;
    if (block >= 0 && m[block] !== "{") return false;
    const at = lastChar[start]!;
    // `function (id) gr.get(id)` and `let (a = 1) gr.get(a)` give the value.
    const head = m[at] === ")" ? openOf.get(at) : undefined;
    if (head !== undefined && (isFunctionHead(head) || wordBefore(head) === "let")) return false;
    if (at < 0 || m[at] === ";" || m[at] === ")" || m[at] === "}" || labels.has(at)) return true;
    if (m[at] === "{") return m[at - 1] !== "$";
    const word = wordBefore(start);
    if (word !== undefined && STARTS.has(word)) return true;
    if (word !== undefined && OPERATORS.has(word)) return false;
    const stepped = (m[at] === "+" || m[at] === "-") && m[at - 1] === m[at] && !brokenBetween(lastChar[at - 1]! + 1, at - 1);
    return (wordTo.has(at + 1) || stepped || "]'\"`".includes(m[at]!)) && brokenBetween(at, start);
  };
  /** The method named after the variable or expression that ends at `end`, and where its name starts and the member ends. */
  const memberAfter = (end: number): { name: string | undefined; at: number; end: number } | undefined => {
    let at = skip(end);
    if (m[at] === "?" && m[at + 1] === "." && !/\d/.test(m[at + 2] ?? "")) {
      at = skip(at + 2);
      if (m[at] !== "[") return named(at);
    } else if (m[at] === "." && m[at + 1] !== ".") return named(skip(at + 1));
    if (m[at] !== "[") return undefined;
    const key = skip(at + 1);
    const close = closeOf.get(at);
    const literal = literalAt.get(key);
    if (close === undefined) return { name: undefined, at: key, end: n };
    return { name: literal && skip(literal.end) === close ? stringAt.get(key) : undefined, at: key, end: close + 1 };
  };
  const named = (at: number): { name: string | undefined; at: number; end: number } => {
    const word = wordFrom.get(at);
    return { name: word?.text, at, end: word?.end ?? at };
  };
  /** Where the call of a member that ends at `end` ends; undefined for no call. A tag and `.call(…)` are calls too. */
  const callEnd = (end: number): number | undefined => {
    let at = skip(end);
    if (m[at] === "?" && m[at + 1] === "." && m[skip(at + 2)] === "(") at = skip(at + 2);
    if (m[at] === "(") return (closeOf.get(at) ?? n) + 1;
    if (m[at] === "`") return literalAt.get(at)?.end ?? n;
    const member = memberAfter(end);
    return member && (member.name === "call" || member.name === "apply") && m[skip(member.end)] === "(" ? (closeOf.get(skip(member.end)) ?? n) + 1 : undefined;
  };

  return {
    text: m,
    strings,
    words,
    /** The word that starts at an offset. */
    wordFrom,
    /** The word that ends just before an offset. */
    wordTo,
    /** The literal or template that starts at an offset. */
    literalAt: literalAt as ReadonlyMap<number, StringLiteral | TemplateParts>,
    /** The last character before an offset that is no space; -1 for none. */
    lastChar,
    /** The first character from an offset that is no space; the length for none. */
    skip,
    closeOf,
    openOf,
    /** The bracket around a word or a `(`; -1 for none. */
    around,
    /** The bracket around a bracket; -1 for none. */
    outer,
    /** The `{` of each `switch`. */
    switches,
    /** The `:` of each label of a `switch`. */
    labels,
    /** A closing bracket has no partner. */
    stray,
    /** The first opening bracket without a partner; the length for none. */
    unclosed: Math.min(unclosed, open[0]?.at ?? n),
    brokenBetween,
    assignedAt,
    wordBefore,
    isFunctionHead,
    ends,
    starts,
    memberAfter,
    callEnd,
  };
}

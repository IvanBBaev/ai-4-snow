// Writes on a record nothing loaded, in a script that does not parse (FIX-088). Pure: no I/O.
//
// The CORR rules need the AST, so the text scan (fallback.ts) reports CORR-UPDATE-UNLOADED itself:
// an update(), updateWithReferences() or deleteRecord() on a variable whose values are all a record
// made in place (`new GlideRecord(…)`, `A4S.table(…)`) or no record, when no call in the text loads
// it. It knows no paths: a load anywhere counts, before or after the write, and variables of one
// name are one variable. A variable given another as its value (`var g = gr`) is that one. A
// parameter, a loop's or a catch's variable and the names of a pattern hold values the scan does
// not know.
//
// A load is a next(), insert() or isValidRecord() on the variable, A4S.mustInsert() of it, or a
// get() whose result is used: one that stands as a statement of its own may have found nothing,
// and an update() then inserts a new record (I4-SCR-04's p17). When the script hands the variable
// to other code, such a call on a name that holds no record the scan knows of (a function's
// parameter) counts as well.
//
// The finding is certain, as the parsed rule's is when nothing can load the record: the run it must
// stop carries `--force` already, since no script that does not parse is sent without it.

import { knownClass, serverGlobal, stripGlobal } from "./api.js";
import type { MaskedSource } from "./fallback.js";

export interface UnloadedWrite {
  /** Offset of the method's name. */
  offset: number;
  variable: string;
  method: string;
  /** The variable of the record whose get() is called and nothing uses the result of. */
  untested?: string;
}

const ID_CHARS = "\\p{ID_Continue}$\\u200c\\u200d";
const WORDS = new RegExp(`(?:[${ID_CHARS}]|\\\\u(?:[0-9a-fA-F]{4}|\\{[0-9a-fA-F]+\\}))+`, "gu");

const WRITES: ReadonlySet<string> = new Set(["update", "updateWithReferences", "deleteRecord"]);
const GETS: ReadonlySet<string> = new Set(["get", "_get"]);
const LOADS: ReadonlySet<string> = new Set([...GETS, "next", "_next", "insert", "insertWithReferences", "isValidRecord"]);
const RECORDS: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure"]);
/** Values that are no record. */
const NO_RECORD: ReadonlySet<string> = new Set(["null", "undefined", "true", "false", "NaN"]);
const DECLARES: ReadonlySet<string> = new Set(["var", "let", "const"]);
/** Words after which a statement starts. */
const STARTS: ReadonlySet<string> = new Set(["else", "do"]);
/** Words that take the expression after them as their operand, also on the next line. */
const OPERATORS: ReadonlySet<string> = new Set(["return", "typeof", "in", "of", "instanceof", "new", "delete", "void", "throw", "case", "yield", "await"]);

/** Words that are no variable, besides those above. */
const KEYWORDS: ReadonlySet<string> = new Set([
  ...DECLARES,
  ...STARTS,
  ...OPERATORS,
  ...NO_RECORD,
  "if",
  "for",
  "each",
  "while",
  "switch",
  "with",
  "function",
  "this",
  "super",
  "class",
  "try",
  "catch",
  "finally",
  "default",
  "break",
  "continue",
]);

/** Words before `(…) {` that take no parameters. */
const HEADS: ReadonlySet<string> = new Set(["if", "for", "each", "while", "switch", "with", "let"]);
/** A compound assignment's operator. */
const COMPOUND = /^(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=)/;

/** A word of the masked text. */
interface Word {
  text: string;
  start: number;
  end: number;
}

/** What a variable is given: a record made in place, no record, another variable, or a value the scan does not know. */
type Value = "record" | "none" | "unknown" | { name: string };

interface Variable {
  values: Value[];
  writes: Array<{ offset: number; method: string }>;
  loaded: boolean;
  untested: boolean;
  /** The variable stands where its value goes elsewhere: an argument, a returned or assigned value, a parameter. */
  handed: boolean;
}

/** The writes of a masked script on a variable whose record nothing loads; `decode` reads a word's escapes. */
export function unloadedWrites({ text: m, strings, templates }: MaskedSource, decode: (word: string) => string): UnloadedWrite[] {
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
      open.push({ at, switches: head !== undefined && wordBefore(head) === "switch", ternaries: 0 });
      if (c === "{") braces++;
    } else if (")]}".includes(c)) {
      if (c === "}") {
        if (braces === 0) continue;
        while (m[open[open.length - 1]!.at] !== "{") open.pop();
        braces--;
      } else if (!top || m[top.at] !== (c === ")" ? "(" : "[")) continue;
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
  /** The value an assignment gives at `k`. */
  const valueAt = (k: number): Value => {
    const literal = literalAt.get(k);
    if (literal) return ends(literal.end) ? "none" : "unknown";
    const word = wordFrom.get(k);
    if (!word) return "unknown";
    if (word.text === "new" || word.text === "A4S" || word.text === "global") {
      let at = word.text === "new" ? skip(word.end) : k;
      const names: string[] = [];
      for (let part = wordFrom.get(at); part && names.length < 4; part = wordFrom.get(at)) {
        names.push(part.text);
        at = skip(part.end);
        if (m[at] !== ".") break;
        at = skip(at + 1);
      }
      const name = stripGlobal(names.join("."));
      const close = m[at] === "(" ? closeOf.get(at) : word.text === "new" ? at - 1 : undefined;
      const made = word.text === "new" ? RECORDS.has(name) : name === "A4S.table";
      return made && close !== undefined && ends(close + 1) ? "record" : "unknown";
    }
    // `a = b = new GlideRecord(t)`: the value of `b`, which its own assignment gives.
    const chained = m[skip(word.end)] === "=" && m[skip(word.end) + 1] !== "=" && m[skip(word.end) + 1] !== ">";
    if (!chained && !ends(word.end)) return "unknown";
    return NO_RECORD.has(word.text) || /^\d/.test(word.text) ? "none" : { name: word.text };
  };

  const variables = new Map<string, Variable>();
  const variable = (name: string): Variable => {
    let found = variables.get(name);
    if (!found) variables.set(name, (found = { values: [], writes: [], loaded: false, untested: false, handed: false }));
    return found;
  };
  /** The name given alone as the first argument of the call at `paren`. */
  const firstArgument = (paren: number): string | undefined => {
    const word = m[paren] === "(" ? wordFrom.get(skip(paren + 1)) : undefined;
    return word && (m[skip(word.end)] === "," || m[skip(word.end)] === ")") ? word.text : undefined;
  };
  /**
   * The end of the brackets that open at `at` when they bind names to values the scan does not
   * know: the parameters of a function, or a pattern that is assigned or looped over.
   */
  const bindsUntil = (at: number): number | undefined => {
    const close = closeOf.get(at);
    if (close === undefined) return undefined;
    const after = skip(close + 1);
    const head = wordBefore(at);
    const name = wordTo.get(lastChar[at]! + 1);
    if (m[at] === "(") {
      if (isFunctionHead(at) || (m[after] === "=" && m[after + 1] === ">")) return close;
      // A method's parameters or a catch's; `f(gr)` before a block on the next line is a call.
      return name && m[after] === "{" && !HEADS.has(name.text) && (head === "catch" || !brokenBetween(close, after)) ? close : undefined;
    }
    // After a value, `[…]` is a member's key.
    if (name ? head === undefined || !(DECLARES.has(head) || OPERATORS.has(head) || STARTS.has(head)) : ".)]".includes(m[lastChar[at]!] ?? " "))
      return undefined;
    const loop = wordFrom.get(after)?.text;
    return assignedAt(after) || loop === "in" || loop === "of" ? close : undefined;
  };
  const inWith = new Set<string>();
  let bareLoad = false;
  let bound = -1;
  let seen = 0;
  for (const word of words) {
    for (; seen < word.start; seen++) if (seen >= bound && "([{".includes(m[seen]!)) bound = bindsUntil(seen) ?? bound;
    const before = lastChar[word.start]!;
    if (m[before] === "." && m[before - 1] !== ".") {
      // `GlideRecord.prototype.get.call(gr, id)`.
      const prototype = wordTo.get(lastChar[before]! + 1)?.text === "prototype" && LOADS.has(word.text) ? memberAfter(word.end) : undefined;
      const given = prototype && (prototype.name === "call" || prototype.name === "apply") ? firstArgument(skip(prototype.end)) : undefined;
      // `A4S.mustInsert(gr)`, also through an alias or `global`.
      const inserted = word.text === "mustInsert" ? firstArgument(skip(word.end)) : undefined;
      for (const name of [given, inserted]) if (name !== undefined) variable(name).loaded = true;
      continue;
    }
    if (word.text === "with") {
      const name = firstArgument(skip(word.end));
      if (name !== undefined) inWith.add(name);
    }
    if (/^\d/.test(word.text) || KEYWORDS.has(word.text)) continue;
    if (word.start < bound) {
      variable(word.text).values.push("unknown");
      continue;
    }
    // `(gr).get(id)` is `gr.get(id)`.
    let end = word.end;
    let start = word.start;
    for (let left = lastChar[start]!; m[left] === "(" && m[skip(end)] === ")"; left = lastChar[start]!) {
      const callee = wordTo.get(lastChar[left]! + 1);
      const tested = openOf.get(lastChar[left]!);
      const afterTest = m[lastChar[left]!] === ")" && tested !== undefined && HEADS.has(wordBefore(tested) ?? "");
      if (callee ? !OPERATORS.has(callee.text) && !STARTS.has(callee.text) : !afterTest && ")]".includes(m[lastChar[left]!] ?? " ")) break;
      start = left;
      end = skip(end) + 1;
    }
    const at = skip(end);
    const member = memberAfter(end);
    if (member) {
      if (member.name !== undefined && WRITES.has(member.name)) {
        // `gr.update.call(other)` writes the other record.
        const through = memberAfter(member.end);
        const on = through && (through.name === "call" || through.name === "apply") ? firstArgument(skip(through.end)) : word.text;
        if (on !== undefined && callEnd(member.end) !== undefined) variable(on).writes.push({ offset: member.at, method: member.name });
        continue;
      }
      // A method the scan cannot name (`gr[m]()`) may be a load; a load's name without a call is taken elsewhere to be called.
      const called = callEnd(member.end);
      if (member.name === undefined ? called === undefined : !LOADS.has(member.name)) continue;
      const record = variable(word.text);
      const statement = called !== undefined && starts(start) && ends(called);
      if (member.name !== undefined && GETS.has(member.name) && statement) record.untested = true;
      else record.loaded = true;
    } else if (assignedAt(at)) variable(word.text).values.push(valueAt(skip(at + 1)));
    else if (m[at] === "(") bareLoad ||= LOADS.has(word.text);
    else if (m.startsWith("=>", at) || wordFrom.get(at)?.text === "in" || wordFrom.get(at)?.text === "of" || COMPOUND.test(m.slice(at, at + 5)))
      variable(word.text).values.push("unknown");
    else if (!DECLARES.has(wordBefore(word.start) ?? "")) variable(word.text).handed = true;
  }

  // Variables given one another are one record.
  const parent = new Map<string, string>();
  const rootOf = (name: string): string => {
    let root = name;
    for (let up = parent.get(root); up !== undefined; up = parent.get(root)) root = up;
    for (let at = name; at !== root;) {
      const up = parent.get(at)!;
      parent.set(at, root);
      at = up;
    }
    return root;
  };
  for (const [name, { values }] of variables) {
    for (const value of values) {
      if (typeof value !== "object") continue;
      const [a, b] = [rootOf(name), rootOf(value.name)];
      if (a !== b) parent.set(a, b);
    }
  }
  const groups = new Map<string, { record: boolean; unknown: boolean; loaded: boolean; untested?: string; handed: boolean }>();
  for (const [name, of] of variables) {
    const root = rootOf(name);
    const group = groups.get(root) ?? { record: false, unknown: false, loaded: false, handed: false };
    groups.set(root, group);
    group.record ||= of.values.includes("record");
    group.unknown ||= of.values.includes("unknown");
    // Inside `with (gr)` a load may be called by its bare name.
    group.loaded ||= of.loaded || (bareLoad && inWith.has(name));
    if (of.untested) group.untested ??= name;
    group.handed ||= of.handed;
  }
  const loadedElsewhere = [...variables].some(
    ([name, of]) => of.loaded && !groups.get(rootOf(name))!.record && knownClass(name) === undefined && serverGlobal(name) === undefined,
  );
  return [...variables]
    .flatMap(([name, of]) => {
      const group = groups.get(rootOf(name))!;
      if (!group.record || group.unknown || group.loaded || (group.handed && loadedElsewhere)) return [];
      return of.writes.map(({ offset, method }) => ({ offset, variable: name, method, ...(group.untested === undefined ? {} : { untested: group.untested }) }));
    })
    .sort((a, b) => a.offset - b.offset);
}

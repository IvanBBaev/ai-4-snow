// Writes on a record nothing loaded, in a script that does not parse (FIX-088). Pure: no I/O.
//
// The CORR rules need the AST, so the text scan (fallback.ts) reports CORR-UPDATE-UNLOADED itself:
// an update(), updateWithReferences() or deleteRecord() on a variable whose values are all a record
// made in place (`new GlideRecord(…)`, `A4S.table(…)`; where the helper may be any name, also its call
// through an alias, a destructuring or a key in brackets, FIX-224) or no record, when no call in the
// text loads it. It knows no paths: a load anywhere counts, before or after the write, and variables of one
// name are one variable. A variable given another as its value (`var g = gr`) is that one. A
// parameter, a loop's or a catch's variable and the names of a pattern hold values the scan does
// not know.
//
// A load is an insert() or isValidRecord() on the variable, A4S.mustInsert() of it, or a get() or
// next() whose result is used: one that stands as a statement of its own may have found nothing,
// and an update() then inserts a new record (I4-SCR-04's p17; next() since FIX-252). A write on a
// record made in place, in no variable (`new GlideRecord(t).update()`), has no load at all. When the script hands the variable
// to other code, such a call on a name that holds no record the scan knows of (a function's
// parameter) counts as well.
//
// The finding is certain, as the parsed rule's is when nothing can load the record: the run it must
// stop carries `--force` already, since no script that does not parse is sent without it.

import { knownClass, serverGlobal, stripGlobal } from "./api.js";
import { DECLARES, HEADS, literalText, OPERATORS, STARTS, type ScanText, type Word } from "./scan-text.js";

export interface UnloadedWrite {
  /** Offset of the method's name. */
  offset: number;
  /** The record's variable; undefined for a record made in place. */
  variable?: string;
  method: string;
  /** The get() or next() on the record that nothing uses the result of, with its variable. */
  untested?: Untested;
}

export interface Untested {
  readonly variable: string;
  readonly method: string;
}

const WRITES: ReadonlySet<string> = new Set(["update", "updateWithReferences", "deleteRecord"]);
/** The loads that may find no record: only a used result tells. */
const TRIES: ReadonlySet<string> = new Set(["get", "_get", "next", "_next"]);
const LOADS: ReadonlySet<string> = new Set([...TRIES, "insert", "insertWithReferences", "isValidRecord"]);
const RECORDS: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure"]);
/** Values that are no record. */
const NO_RECORD: ReadonlySet<string> = new Set(["null", "undefined", "true", "false", "NaN"]);

/** Words that are no variable. */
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

/** The words a record made in place starts with. */
const MAKERS: ReadonlySet<string> = new Set(["new", "A4S", "global"]);

/** A compound assignment's operator. */
const COMPOUND = /^(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=)/;

/** What a variable is given: a record made in place, no record, another variable, or a value the scan does not know. */
type Value = "record" | "none" | "unknown" | { name: string };

interface Variable {
  values: Value[];
  writes: Array<{ offset: number; method: string }>;
  loaded: boolean;
  /** The method of {@link TRIES} called on it that nothing uses the result of. */
  untested: string | undefined;
  /** The variable stands where its value goes elsewhere: an argument, a returned or assigned value, a parameter. */
  handed: boolean;
}

/**
 * The writes of a masked script on a variable whose record nothing loads. `helper`: the wrapper's
 * helper may be any name (fallback.ts `helperInDoubt`), so a call of a member named `table` on any
 * receiver or none, or by that key in brackets, makes its record too (FIX-224).
 */
export function unloadedWrites(scan: ScanText, options: { helper?: boolean } = {}): UnloadedWrite[] {
  const {
    text: m,
    words,
    wordTo,
    wordFrom,
    literalAt,
    lastChar,
    skip,
    closeOf,
    openOf,
    brokenBetween,
    assignedAt,
    wordBefore,
    isFunctionHead,
    ends,
    starts,
  } = scan;
  const { memberAfter, callEnd } = scan;
  /** Where a record made in place at the word `new`, `A4S` or `global` ends (with `helper`, at any word); undefined for another value. */
  const madeUntil = (word: Word): number | undefined => {
    let at = word.text === "new" ? skip(word.end) : word.start;
    const names: string[] = [];
    for (let part = wordFrom.get(at); part && names.length < 4; part = wordFrom.get(at)) {
      names.push(part.text);
      at = skip(part.end);
      if (m[at] !== ".") break;
      at = skip(at + 1);
    }
    // `A4S['table'](…)`: the helper by a key in brackets.
    const key = options.helper === true && word.text !== "new" && m[at] === "[" ? literalAt.get(skip(at + 1)) : undefined;
    if (key && literalText(key) === "table" && m[skip(key.end)] === "]") {
      names.push("table");
      at = skip(skip(key.end) + 1);
    }
    const name = stripGlobal(names.join("."));
    const close = m[at] === "(" ? closeOf.get(at) : word.text === "new" ? at - 1 : undefined;
    const made = word.text === "new" ? RECORDS.has(name) : name === "A4S.table" || (options.helper === true && (name === "table" || name.endsWith(".table")));
    return made && close !== undefined ? close + 1 : undefined;
  };
  /** A word that may start a record made in place. */
  const isMaker = (word: Word): boolean => MAKERS.has(word.text) || (options.helper === true && !KEYWORDS.has(word.text) && !/^\d/.test(word.text));
  /** The value an assignment gives at `k`. */
  const valueAt = (k: number): Value => {
    const literal = literalAt.get(k);
    if (literal) return ends(literal.end) ? "none" : "unknown";
    const word = wordFrom.get(k);
    if (!word) return "unknown";
    // With `helper`, another word starts a record only where the helper's call is made there.
    const end = isMaker(word) ? madeUntil(word) : undefined;
    if (MAKERS.has(word.text) || end !== undefined) return end !== undefined && ends(end) ? "record" : "unknown";
    // `a = b = new GlideRecord(t)`: the value of `b`, which its own assignment gives.
    const chained = m[skip(word.end)] === "=" && m[skip(word.end) + 1] !== "=" && m[skip(word.end) + 1] !== ">";
    if (!chained && !ends(word.end)) return "unknown";
    return NO_RECORD.has(word.text) || /^\d/.test(word.text) ? "none" : { name: word.text };
  };

  const variables = new Map<string, Variable>();
  const variable = (name: string): Variable => {
    let found = variables.get(name);
    if (!found) variables.set(name, (found = { values: [], writes: [], loaded: false, untested: undefined, handed: false }));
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
  /** `(gr).get(id)` is `gr.get(id)`: the expression from `start` to `end` with the parentheses around it alone. */
  const inParentheses = (start: number, end: number): { start: number; end: number } => {
    for (let left = lastChar[start]!; m[left] === "(" && m[skip(end)] === ")"; left = lastChar[start]!) {
      const callee = wordTo.get(lastChar[left]! + 1);
      const tested = openOf.get(lastChar[left]!);
      const afterTest = m[lastChar[left]!] === ")" && tested !== undefined && HEADS.has(wordBefore(tested) ?? "");
      if (callee ? !OPERATORS.has(callee.text) && !STARTS.has(callee.text) : !afterTest && ")]".includes(m[lastChar[left]!] ?? " ")) break;
      start = left;
      end = skip(end) + 1;
    }
    return { start, end };
  };
  const inPlace: UnloadedWrite[] = [];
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
    if (isMaker(word)) {
      // `new GlideRecord(t).update()`: a write on a record nothing can have loaded.
      const until = madeUntil(word);
      const write = until === undefined ? undefined : memberAfter(inParentheses(word.start, until).end);
      if (write?.name !== undefined && WRITES.has(write.name) && callEnd(write.end) !== undefined) {
        // `new GlideRecord(t).update.call(gr)` writes the other record.
        const through = memberAfter(write.end);
        const runsOther = through?.name === "call" || through?.name === "apply";
        const on = runsOther ? firstArgument(skip(through.end)) : undefined;
        if (on !== undefined) variable(on).writes.push({ offset: write.at, method: write.name });
        else if (!runsOther) inPlace.push({ offset: write.at, method: write.name });
      }
    }
    if (/^\d/.test(word.text) || KEYWORDS.has(word.text)) continue;
    if (word.start < bound) {
      variable(word.text).values.push("unknown");
      continue;
    }
    const { start, end } = inParentheses(word.start, word.end);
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
      if (member.name !== undefined && TRIES.has(member.name) && statement) record.untested ??= member.name;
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
  const groups = new Map<string, { record: boolean; unknown: boolean; loaded: boolean; untested?: Untested; handed: boolean }>();
  for (const [name, of] of variables) {
    const root = rootOf(name);
    const group = groups.get(root) ?? { record: false, unknown: false, loaded: false, handed: false };
    groups.set(root, group);
    group.record ||= of.values.includes("record");
    group.unknown ||= of.values.includes("unknown");
    // Inside `with (gr)` a load may be called by its bare name.
    group.loaded ||= of.loaded || (bareLoad && inWith.has(name));
    if (of.untested !== undefined) group.untested ??= { variable: name, method: of.untested };
    group.handed ||= of.handed;
  }
  const loadedElsewhere = [...variables].some(
    ([name, of]) => of.loaded && !groups.get(rootOf(name))!.record && knownClass(name) === undefined && serverGlobal(name) === undefined,
  );
  return [...variables]
    .flatMap(([name, of]): UnloadedWrite[] => {
      const group = groups.get(rootOf(name))!;
      if (!group.record || group.unknown || group.loaded || (group.handed && loadedElsewhere)) return [];
      return of.writes.map(({ offset, method }) => ({ offset, variable: name, method, ...(group.untested === undefined ? {} : { untested: group.untested }) }));
    })
    .concat(inPlace)
    .sort((a, b) => a.offset - b.offset);
}

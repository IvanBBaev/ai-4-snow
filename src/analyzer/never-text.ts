// What a script's text can name of the never list, in every decoding the engine applies (FIX-152).
// Pure: no I/O.
//
// A script that uses a form the analyzer does not model (EXEC-UNMODELED, rules/unmodeled.ts) may
// reach any write that form hides, so the never list cannot be excluded by what the analyzer reads of
// its calls: it is refused on every profile when its text can name a target of the list. The texts
// are the caller's: the script's raw text (code, strings and comments), each literal and template
// part as the engine decodes it (every escape form), each name as the parser decodes it, what
// literals joined by `+` and the folded values make, and each `--file` (FIX-064). A target counts
// when a text names it as the never list's own readers do:
//   - a listed table, property or preference as a whole word, a call matcher whose class it names,
//     and a call matcher's method of every receiver or a namespace class word in any name
//     (neverNamesIn, neverCallHit, neverClassWordHit);
//   - a string built in parts the analyzer cannot all read, read as the never list reads a table
//     argument (B-019, FIX-065's grammar, spelled.ts): it counts where its known parts may spell a
//     listed table or a call matcher's method of every receiver (`*.setCurrentApplicationId`), the
//     parts it cannot read standing for any text; a decoding of the script's own text that the
//     analyzer cannot fold, or one it cannot tell from a value read at run time, may spell any of
//     them, in a script of the class through another form (fail closed; a mark below).
// A name the script gets at run time from the instance or from code the analyzer does not see is
// no text of it: such a script keeps EXEC-UNMODELED, which only a person's `--allow` lifts.

import { NEVER_LIST, isCallMatcher, neverCallHit, neverClassWordHit, neverNamesIn, neverSpelledTableHits, type NeverHit } from "../never/index.js";
import { UNKNOWN_NAME, UNREAD_NAME, spelledNameTest, textName, type SpelledName } from "./spelled.js";

/** A row of the never list a script's text can name, and how it names it. */
export interface NeverTextHit {
  readonly rule: string;
  /** What names it, in words: `names sys_audit`. */
  readonly what: string;
}

/** A name as the parser reads one, with escapes decoded. */
const NAME = /[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/gu;

/**
 * The rows of the never list (everywhere, outside a story frame) that `texts` can name, as whole
 * words or names, or that `spellings`, strings built in parts, may spell: one per rule, first
 * found first.
 */
export function neverTextHits(texts: readonly string[], spellings: readonly SpelledName[] = []): NeverTextHit[] {
  const out = new Map<string, NeverTextHit>();
  const add = (hit: NeverHit | undefined, what: string): void => {
    if (hit && !out.has(hit.row.rule)) out.set(hit.row.rule, { rule: hit.row.rule, what });
  };
  const named = neverNamesIn(texts);
  for (const hit of named.tables) add(hit, `names the table ${hit.pattern}`);
  for (const hit of named.properties) add(hit, `names the property ${hit.pattern}`);
  for (const hit of named.preferences) add(hit, `names the preference ${hit.pattern}`);
  for (const hit of named.calls) add(hit, `names ${hit.pattern.slice(0, hit.pattern.lastIndexOf("."))}`);
  const seen = new Set<string>();
  for (const text of texts) {
    for (const word of text.match(NAME) ?? []) {
      const lower = word.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      add(neverCallHit(undefined, word), `names ${word}`);
      const cls = neverClassWordHit(word);
      add(cls, `names ${word}, which holds the class word ${cls?.pattern ?? ""}`);
    }
  }
  if (spellings.length === 0) return [...out.values()];
  const maySpell = spelledNameTest(spellings);
  for (const hit of neverSpelledTableHits(maySpell)) add(hit, `builds a name that may spell the table ${hit.pattern}`);
  for (const hit of switchPatterns()) if (maySpell(hit.pattern.slice(2))) add(hit, `builds a name that may spell ${hit.pattern.slice(2)}`);
  return [...out.values()];
}

/** The call matchers' methods of every receiver (`*.setCurrentApplicationId`) of the rows that hold everywhere. */
function switchPatterns(): Array<NeverHit & { pattern: string }> {
  const out: Array<NeverHit & { pattern: string }> = [];
  for (const row of NEVER_LIST.rows) {
    if (row.scope !== "everywhere") continue;
    for (const matcher of row.match) {
      if (!isCallMatcher(matcher)) continue;
      for (const pattern of matcher.calls) if (pattern.startsWith("*.")) out.push({ row, matcher, pattern });
    }
  }
  return out;
}

/**
 * Whether one of `spellings`, strings built in parts, may spell a call matcher's method of every receiver (an unread
 * part may be any text): the container form's test (FIX-152). A known part must lie inside the method's name as the
 * pattern spells it: one after a prefix pattern's text (`x + 'px'`) spells none of it.
 */
export function maySpellSwitchMethod(spellings: readonly SpelledName[]): boolean {
  if (spellings.length === 0) return false;
  const maySpell = spelledNameTest(spellings, undefined, true);
  return switchPatterns().some(({ pattern }) => maySpell(pattern.slice(2)));
}

/** The runs of name characters a derivation keeps apart (switchRuns), the parts and runs it reads at most, and the fewest characters a run it keeps has. */
const NAME_RUN = /[A-Za-z0-9_$]+/g;
const MAX_RUN_STEPS = 1 << 16;
const MAX_RUNS = 256;
const MIN_RUN = 3;
const switchRunMemo = new Map<string, boolean>();
/**
 * The switch methods' fixed texts, in lower case, as their patterns spell them (`setcurrentapplication` of
 * `*.setCurrentApplication*`), and each with the tail the platform's methods of them end in (SWITCH_TAIL).
 */
let switchTexts: string[] | undefined;
const SWITCH_TAIL = "id";
/**
 * Whether a run of name characters may be part of a switch method's name: MIN_RUN characters or more of a fixed text
 * (switchTexts, in any case), inside it, holding it, or overlapping its start or its end by as many.
 */
function switchRun(run: string): boolean {
  if (run.length < MIN_RUN) return false;
  let fits = switchRunMemo.get(run);
  if (fits === undefined) {
    const lower = run.toLowerCase();
    switchTexts ??= switchPatterns().flatMap(({ pattern }) => {
      const fixed = pattern.slice(2).replace(/\*$/, "").toLowerCase();
      return [fixed, fixed + SWITCH_TAIL];
    });
    fits = switchTexts.some((fixed) => {
      if (fixed.includes(lower) || lower.includes(fixed)) return true;
      for (let k = Math.min(fixed.length, lower.length); k >= MIN_RUN; k--)
        if (fixed.endsWith(lower.slice(0, k)) || fixed.startsWith(lower.slice(-k))) return true;
      return false;
    });
    if (switchRunMemo.size < 65_536) switchRunMemo.set(run, fits);
  }
  return fits;
}
/** Each name's runs (runsIn), read once for a graph: null past MAX_RUNS runs. */
const runsMemo = new WeakMap<SpelledName, readonly string[] | null>();
/**
 * The runs of a switch method's name (switchRun) a name's known texts hold, by one walk of its graph (Tarjan's components:
 * the names of a cycle share theirs), each name's kept for the next walk; null past MAX_RUNS runs, undefined past
 * MAX_RUN_STEPS parts in one walk (nothing kept).
 */
function runsIn(root: SpelledName): readonly string[] | null | undefined {
  const known = runsMemo.get(root);
  if (known !== undefined) return known;
  const order = new Map<SpelledName, number>();
  const low = new Map<SpelledName, number>();
  const open: SpelledName[] = [];
  const onOpen = new Set<SpelledName>();
  const frames: Array<{ name: SpelledName; parts: readonly SpelledName[]; next: number }> = [];
  const found = new Map<SpelledName, Set<string> | null>();
  let steps = 0;
  // A choice the reader is still filling may hold more yet: nothing of a walk that meets one is kept.
  let filling = false;
  const enter = (name: SpelledName): void => {
    if (name.kind === "choice" && name.of.length === 0) filling = true;
    order.set(name, order.size);
    low.set(name, order.get(name)!);
    open.push(name);
    onOpen.add(name);
    const own = new Set<string>();
    if (name.kind === "text" && name !== FUNCTION_TEXT && name !== OBJECT_TEXT)
      for (const run of name.text.match(NAME_RUN) ?? []) if (switchRun(run)) own.add(run);
    found.set(name, own.size > MAX_RUNS ? null : own);
    frames.push({ name, parts: name.kind === "join" ? name.parts : name.kind === "choice" ? name.of : [], next: 0 });
  };
  const add = (into: SpelledName, from: Set<string> | readonly string[] | null): void => {
    const set = found.get(into);
    if (set === null) return;
    if (from === null) return void found.set(into, null);
    for (const run of from) set!.add(run);
    if (set!.size > MAX_RUNS) found.set(into, null);
  };
  enter(root);
  while (frames.length > 0) {
    if (++steps > MAX_RUN_STEPS) return undefined;
    const frame = frames[frames.length - 1]!;
    if (frame.next < frame.parts.length) {
      const part = frame.parts[frame.next++]!;
      const kept = runsMemo.get(part);
      if (kept !== undefined) add(frame.name, kept);
      else if (!order.has(part)) enter(part);
      else if (onOpen.has(part)) low.set(frame.name, Math.min(low.get(frame.name)!, order.get(part)!));
      else add(frame.name, found.get(part)!);
      continue;
    }
    frames.pop();
    const name = frame.name;
    if (low.get(name) === order.get(name)) {
      const members: SpelledName[] = [];
      let all: Set<string> | null = new Set();
      for (;;) {
        const member = open.pop()!;
        onOpen.delete(member);
        members.push(member);
        const theirs = found.get(member)!;
        if (theirs === null || all === null) all = null;
        else {
          for (const run of theirs) all.add(run);
          if (all.size > MAX_RUNS) all = null;
        }
        if (member === name) break;
      }
      const answer = all === null ? null : [...all];
      for (const member of members) {
        found.set(member, all);
        if (!filling) runsMemo.set(member, answer);
      }
    }
    const parent = frames[frames.length - 1];
    if (parent) {
      low.set(parent.name, Math.min(low.get(parent.name)!, low.get(name)!));
      add(parent.name, found.get(name)!);
    }
  }
  const out = found.get(root);
  return out === null ? null : [...(out ?? [])];
}
/**
 * The runs of name characters in the known texts `inputs` may hold, each once, that may be part of a switch method's
 * name (switchRun): what a text, JSON or encoding operation the reader cannot fold keeps of the script's own text where a value
 * read at run time is in it (FIX-292, review round 1's finding 6, folded by OD-77 E17-Q1), so that a literal that alone
 * spells a switch method's whole name keeps its form, and an own prefix beside a run-time part keeps the straddle.
 * Undefined past MAX_RUNS runs or MAX_RUN_STEPS parts (the caller fails closed).
 */
export function switchRuns(inputs: readonly SpelledName[]): string[] | undefined {
  const runs = new Set<string>();
  for (const input of inputs) {
    const theirs = runsIn(input);
    if (theirs === null || theirs === undefined) return undefined;
    for (const run of theirs) runs.add(run);
    if (runs.size > MAX_RUNS) return undefined;
  }
  return [...runs];
}

/** The length of the shortest call matcher's method of every receiver, as its pattern spells it: fewer characters spell none. */
export const SHORTEST_SWITCH = Math.min(...switchPatterns().map(({ pattern }) => (pattern.endsWith("*") ? pattern.slice(2, -1) : pattern.slice(2)).length));

/**
 * What a decoder makes of a known text (FIX-152 round 3): its texts; `undefined` where the decoder throws (no name),
 * `null` where it refuses the text and what the platform makes of it is not known (the caller reads it as unread).
 */
export type TextDecoding = (text: string) => string[] | undefined | null;

/** The engine's decoder of one string: it throws on a text it refuses. */
export function engineDecoding(decode: (text: string) => string): TextDecoding {
  return (text) => {
    try {
      return [decode(text)];
    } catch {
      return undefined;
    }
  };
}

/** The strings a JSON text parses to, its keys and its values; `undefined` for one that does not parse (it throws). */
export const jsonStrings: TextDecoding = (text) => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const out: string[] = [];
  const left: unknown[] = [value];
  while (left.length > 0 && out.length < MAX_DECODED) {
    const next = left.pop();
    if (typeof next === "string") out.push(next);
    else if (typeof next === "number" || typeof next === "boolean") out.push(String(next));
    else if (Array.isArray(next)) left.push(...next);
    else if (next !== null && typeof next === "object")
      for (const [key, inner] of Object.entries(next)) {
        out.push(key);
        left.push(inner);
      }
  }
  return out;
};

/** The texts decoded at most from one call. */
const MAX_DECODED = 4096;

/** A base64 text decoded as UTF-8 (the system API's and the string utility's base64 decoders); `null` for one the engine's reader refuses. */
export const base64Text: TextDecoding = (text) => {
  try {
    const binary = atob(text.replace(/\s+/g, ""));
    return [new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))];
  } catch {
    return null;
  }
};

/** A URL-encoded text decoded, `+` as a space (the system API's URL decoder); `null` for one with a broken escape. */
export const urlText: TextDecoding = (text) => {
  try {
    return [decodeURIComponent(text.replace(/\+/g, " "))];
  } catch {
    return null;
  }
};

/** HTML's character references decoded: the named ones of markup, and every numeric one (the string utility's HTML unescape). */
export const htmlText: TextDecoding = (text) => [
  text.replace(/&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|(lt|gt|amp|quot|apos|nbsp));/g, (whole, decimal?: string, hex?: string, named?: string) => {
    if (named !== undefined) return HTML_NAMED[named]!;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  }),
];
const HTML_NAMED: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: "\u00a0" };

/**
 * String and array methods whose result is made of their receiver's and their arguments' parts (FIX-152 round 4): of
 * the script's own text, the script's own text (a computed join of literals, `parts.join('')`, `s.split('').reverse()`).
 */
export const TEXT_METHODS: ReadonlySet<string> = new Set([
  "at",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "concat",
  "endsWith",
  "flat",
  "includes",
  "indexOf",
  "join",
  "lastIndexOf",
  "normalize",
  "padEnd",
  "padStart",
  "repeat",
  "replace",
  "replaceAll",
  "reverse",
  "slice",
  "split",
  "startsWith",
  "substr",
  "substring",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimLeft",
  "trimRight",
  "trimStart",
  "valueOf",
]);
/** A change of case: folded on known texts; else the receiver's text, as the never list's names match in any case. */
export const CASE_METHODS: ReadonlySet<string> = new Set(["toLowerCase", "toUpperCase", "toLocaleLowerCase", "toLocaleUpperCase"]);
/**
 * The text methods the reader folds on known texts (FIX-152 round 8, the lead's ruling (A)): the engine's own method
 * run on each text and argument the call may be given.
 */
export const FOLD_METHODS: ReadonlySet<string> = new Set([
  "at",
  "charAt",
  "normalize",
  "padEnd",
  "padStart",
  "repeat",
  "replace",
  "replaceAll",
  "slice",
  "substr",
  "substring",
  "trim",
  "trimEnd",
  "trimLeft",
  "trimRight",
  "trimStart",
  ...CASE_METHODS,
]);
/** Methods whose result is a number, of a text, a list or a number: digits only (ruling (A)). */
export const NUMBER_METHODS: ReadonlySet<string> = new Set([
  "charCodeAt",
  "codePointAt",
  "findIndex",
  "findLastIndex",
  "indexOf",
  "lastIndexOf",
  "localeCompare",
  "push",
  "search",
  "toExponential",
  "toFixed",
  "toPrecision",
  "unshift",
]);
/** Methods whose result is a truth. */
export const BOOLEAN_METHODS: ReadonlySet<string> = new Set([
  "endsWith",
  "every",
  "has",
  "hasOwnProperty",
  "includes",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "some",
  "startsWith",
  "test",
]);
/** Array methods that run a callback on each element: its parameters an element, an index, the array (FIX-152 round 4), on both paths. */
export const ELEMENT_CALLBACKS: ReadonlySet<string> = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
  "forEach",
  "map",
  "some",
]);
/** Methods that put their arguments into their receiver. */
export const FILLING_METHODS: ReadonlySet<string> = new Set(["push", "unshift", "splice", "fill", "set", "add", "copyWithin"]);
/** Functions that read their arguments and change none: a container handed to one stays the script's own. */
export const READING_FUNCTIONS: ReadonlySet<string> = new Set([
  "String",
  "Number",
  "Boolean",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "JSON.stringify",
  "Array.isArray",
  "gs.info",
  "gs.log",
  "gs.debug",
  "gs.warn",
  "gs.error",
  "gs.print",
]);

/**
 * The marks of a decoding the reader cannot fold (FIX-152 rounds 3 and 4), each unread to the never list's grammar:
 * the script's own text (every part of the input is: ownText), a value the reader cannot tell from a read (a join
 * that holds one), a character-code call of the script's own codes with fewer of them than the shortest never-list
 * method's name (review round 8: the container form reads it as an ordinary unknown only where it stands alone).
 */
export const MARK_TEXT: SpelledName = Object.freeze({ kind: "unread" });
export const MARK_UNKNOWN: SpelledName = Object.freeze({ kind: "unread" });
export const MARK_SHORT: SpelledName = Object.freeze({ kind: "unread" });
/**
 * A decoding the reader cannot fold of an input that both the script's own text and a value read at run time reach
 * (FIX-292, the lead's call on decodings: the lead's call of 05:02, 2026-12-18, through a decoder): at least the
 * straddle's X, so the container form reads it as any text, a known part of a name; the text test reads it as naming
 * every target only in a script of the class through another form (mixedSilent), and a whole name the script's own
 * part spells decoded alone is kept beside it (letterRuns, wholeDecodings).
 */
export const MARK_MIXED: SpelledName = Object.freeze({ kind: "unread" });
export const MARKS: ReadonlySet<SpelledName> = new Set([MARK_TEXT, MARK_UNKNOWN, MARK_SHORT, MARK_MIXED]);
/**
 * The part beside a run a decoding keeps of the script's own text (letterRuns, wholeDecodings): one the reader cannot
 * tell, as TELL_PART is, that the class's other forms do not count (mixedSilent).
 */
export const DECODED_OPEN: SpelledName = Object.freeze({ kind: "unknown" });
/**
 * The parts the one reader of a script's own literals cannot spell (FIX-152 round 6), by what they are, each unknown to
 * the never list's grammar (any text): a value read at run time is UNKNOWN_NAME; the script's own text the reader cannot
 * spell (a number, a character or a slice of a literal) OWN_PART; a value it cannot tell from such a read (a parameter
 * of the script's own function, a call's value, a name inside `with`) TELL_PART. A decoding makes a mark of the last
 * two (decodedInput).
 */
export const OWN_PART: SpelledName = Object.freeze({ kind: "unknown" });
export const TELL_PART: SpelledName = Object.freeze({ kind: "unknown" });
/**
 * The JSON text of the script's own object or list (`JSON.stringify(o)`, round 8): its strings stand between quotes,
 * where no name crosses them, and each is read where the script builds it (the container it is in, the join or the call
 * that makes it), so the container form and the text test read none here; a change of the text the reader cannot fold
 * (a replacement that drops the quotes) is the script's own text it cannot spell, as OWN_PART is.
 */
export const JSON_PART: SpelledName = Object.freeze({ kind: "unknown" });
/** Which marks stay unread: none (an ordinary unknown), the script's own text (the container form), all (the text test of a script of the class). */
export const NO_MARKS: ReadonlySet<SpelledName> = new Set();
export const TEXT_MARKS: ReadonlySet<SpelledName> = new Set([MARK_TEXT]);
export const ALL_MARKS: ReadonlySet<SpelledName> = MARKS;

/** No text. */
export const EMPTY_TEXT: SpelledName = Object.freeze({ kind: "text", text: "" });
/**
 * What `null` and `undefined` give as text (FIX-152 round 8): their names, as `String(x)`, a `+` join and a template
 * read them; a list's join and its text read such an element as no text (joinedElement).
 */
export const NULL_TEXT: SpelledName = Object.freeze({ kind: "text", text: "null" });
export const UNDEFINED_TEXT: SpelledName = Object.freeze({ kind: "text", text: "undefined" });
/**
 * What a function's or a class's value gives as text (FIX-152 round 8): its source, which no name is (it holds a
 * bracket), so the never list's grammar reads it as a text no name holds; a decoder reads it as the script's own text
 * it cannot fold (decodedInput).
 */
export const FUNCTION_TEXT: SpelledName = Object.freeze({ kind: "text", text: "function () { [code] }" });
/** What an object gives as text where nothing it holds or inherits from the script makes another: `[object Object]`. */
export const OBJECT_TEXT: SpelledName = Object.freeze({ kind: "text", text: "[object Object]" });
const DIGIT: SpelledName = Object.freeze({ kind: "choice", of: [..."0123456789"].map(textName) });
const DIGITS: SpelledName = (() => {
  const more: { kind: "choice"; of: SpelledName[] } = { kind: "choice", of: [] };
  more.of.push(DIGIT, { kind: "join", parts: [DIGIT, more] });
  return more;
})();
const optional = (name: SpelledName): SpelledName => ({ kind: "choice", of: [EMPTY_TEXT, name] });
/**
 * The parts of a number's text that are no digits (`NaN`, `Infinity`, an exponent's `e`): the text test reads them as
 * they are; the container form reads none of them, by the lead's ruling (A) that numbers spell digits only (round 8).
 */
const NAN_PART: SpelledName = Object.freeze({ kind: "text", text: "NaN" });
const INFINITY_PART: SpelledName = Object.freeze({ kind: "text", text: "Infinity" });
const EXPONENT_PART: SpelledName = Object.freeze({ kind: "text", text: "e" });
const NO_DIGITS: ReadonlySet<SpelledName> = new Set([NAN_PART, INFINITY_PART, EXPONENT_PART]);
/** A number's text in a base of `digits` (a sign, digits, a fraction, an exponent in base 10, `NaN` or `Infinity`). */
const numberText = (digits: SpelledName, exponent: boolean): SpelledName => ({
  kind: "choice",
  of: [
    NAN_PART,
    {
      kind: "join",
      parts: [
        optional(textName("-")),
        {
          kind: "choice",
          of: [
            INFINITY_PART,
            {
              kind: "join",
              parts: [
                digits,
                optional({ kind: "join", parts: [textName("."), digits] }),
                ...(exponent ? [optional({ kind: "join", parts: [EXPONENT_PART, { kind: "choice", of: [textName("+"), textName("-")] }, digits] })] : []),
              ],
            },
          ],
        },
      ],
    },
  ],
});
/**
 * What any number gives as text (FIX-152 round 8, the lead's ruling (A): numbers spell digits only): a sign, digits, a
 * fraction, an exponent, `NaN` or `Infinity`. No name of the never list's is one, nor holds one inside a known part.
 */
export const NUMBER_TEXT: SpelledName = numberText(DIGITS, true);
/** What a number gives as text in a base from 11 to 36 (`toString(16)`): its digits are letters too (round 8). */
const radixTexts = new Map<number, SpelledName>();
export function radixText(radix: number): SpelledName {
  let made = radixTexts.get(radix);
  if (!made) {
    const digits = [..."0123456789abcdefghijklmnopqrstuvwxyz".slice(0, radix)].map(textName);
    radixTexts.set(radix, (made = numberText(repeated({ kind: "choice", of: digits }), false)));
  }
  return made;
}
/** What a truth gives as text. */
export const BOOLEAN_TEXT: SpelledName = { kind: "choice", of: [textName("true"), textName("false")] };
/** What `typeof` gives. */
export const TYPE_TEXT: SpelledName = {
  kind: "choice",
  of: ["undefined", "object", "boolean", "number", "bigint", "string", "symbol", "function"].map(textName),
};

/**
 * The names with each leaf (a part that is no join and no choice) as `leaf` reads it. Names whose graphs hold no leaf
 * it changes are kept as they are; else each join and choice of the graphs is rebuilt once, before its parts, so a name
 * that holds itself (a variable that grows) keeps its loop (FIX-152 round 6). Linear in the graphs, which the names
 * share. For names a reader has finished reading: a choice it is still filling would be copied empty.
 */
export function rewriteLeaves(names: readonly SpelledName[], leaf: (name: SpelledName) => SpelledName): SpelledName[] {
  // Whether any name's graph holds a leaf to change: one walk over all of them.
  const seen = new Set<SpelledName>();
  const left: SpelledName[] = [...names];
  let changes = false;
  while (left.length > 0 && !changes) {
    const name = left.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    if (name.kind === "join") left.push(...name.parts);
    else if (name.kind === "choice") left.push(...name.of);
    else changes = leaf(name) !== name;
  }
  if (!changes) return [...names];
  const memo = new Map<SpelledName, SpelledName>();
  const map = (root: SpelledName): SpelledName => {
    const made = (name: SpelledName): SpelledName => {
      if (name.kind !== "join" && name.kind !== "choice") return leaf(name);
      let out = memo.get(name);
      if (!out) {
        out = name.kind === "join" ? { kind: "join", parts: [] } : { kind: "choice", of: [] };
        memo.set(name, out);
        pending.push([name, out]);
      }
      return out;
    };
    const pending: Array<[SpelledName, SpelledName]> = [];
    const out = made(root);
    while (pending.length > 0) {
      const [name, copy] = pending.pop()!;
      const into = copy.kind === "join" ? copy.parts : copy.kind === "choice" ? copy.of : [];
      for (const part of name.kind === "join" ? name.parts : name.kind === "choice" ? name.of : []) into.push(made(part));
    }
    return out;
  };
  return names.map(map);
}

/** The names with each mark not in `kept` an unknown part (FIX-152 rounds 3 and 4). */
export function mapMarks(names: readonly SpelledName[], kept: ReadonlySet<SpelledName>): SpelledName[] {
  return rewriteLeaves(names, (name) => (MARKS.has(name) && !kept.has(name) ? UNKNOWN_NAME : name));
}

/**
 * The container form's reading of a part (FIX-152 round 8, the lead's ruling (A)): the script's own text the reader
 * cannot spell, and a decoding of it it cannot fold, may be any text, a known part of the name (unread); a decoding it
 * cannot tell from a run-time read, and a short character-code call, are ordinary unknowns there (round 4's ruling); a
 * value read at run time, or one the reader cannot tell from such a read, is an unknown part (any text, no known one),
 * so it makes the form only beside a known part that may complete a switch method's name. A number spells its digits
 * only there (the lead's ruling (A)): `NaN`, `Infinity` and an exponent's `e` are no part of a name it reads.
 */
export const containerView = (name: SpelledName): SpelledName =>
  name === OWN_PART || name === MARK_TEXT || name === MARK_MIXED
    ? UNREAD_NAME
    : name === MARK_UNKNOWN || name === MARK_SHORT
      ? UNKNOWN_NAME
      : NO_DIGITS.has(name) || name === JSON_PART
        ? EMPTY_TEXT
        : name;
/**
 * The container form's reading of names (containerView, each part), where a character-code call too short to spell a
 * switch method's name alone (MARK_SHORT) is an ordinary unknown only where it stands alone (review round 8): joined
 * with another text (a `+`, a sum, a join, a `reduce`), its results may spell any name, so it is the script's own text
 * the reader cannot spell, any text. A part stands alone where a name reaches it through choices only.
 */
export function containerNames(names: readonly SpelledName[]): SpelledName[] {
  const copies = new Map<SpelledName, SpelledName>();
  const pending: Array<[SpelledName, SpelledName[]]> = [];
  const alone = (name: SpelledName): SpelledName => {
    if (name === MARK_SHORT) return SHORT_ALONE;
    if (name.kind !== "choice") return name;
    let copy = copies.get(name);
    if (!copy) {
      const of: SpelledName[] = [];
      copy = { kind: "choice", of };
      copies.set(name, copy);
      pending.push([name, of]);
    }
    return copy;
  };
  const tops = names.map(alone);
  while (pending.length > 0) {
    const [name, of] = pending.pop()!;
    for (const part of (name as { of: readonly SpelledName[] }).of) of.push(alone(part));
  }
  return rewriteLeaves(tops, (name) => (name === SHORT_ALONE ? UNKNOWN_NAME : name === MARK_SHORT ? UNREAD_NAME : containerView(name)));
}
/** MARK_SHORT where it stands alone (containerNames). */
const SHORT_ALONE: SpelledName = Object.freeze({ kind: "unread" });
/**
 * The text test's reading of a part, in a script of the class (FIX-152 round 8): only the script's own text names a
 * target, the parts the reader cannot spell (ruling (A)) and every decoding it cannot fold (rounds 3 and 4) as any
 * text; a value read at run time, or one the reader cannot tell from such a read, is no text of the script's (the
 * lead's ruling on the straddle): it spells nothing, and the script's own parts around it are read as they join.
 */
export const textView = (name: SpelledName): SpelledName => (name === OWN_PART || MARKS.has(name) ? UNREAD_NAME : name.kind === "unknown" ? EMPTY_TEXT : name);
/**
 * The text test's reading where the script's only forms of the class are the container forms of decodings that the
 * script's own text and a value read at run time both reach (FIX-292, the lead's call on decodings): such a decoding,
 * and one the reader cannot tell from a read, which names every target only through another form (FIX-152 round 4),
 * spell nothing there, as a value read at run time does, and the script's own parts around them are read as they
 * join; a whole name the script's own part spells decoded alone is a text beside it.
 */
export const mixedSilentView = (name: SpelledName): SpelledName => (name === MARK_MIXED || name === MARK_UNKNOWN ? EMPTY_TEXT : textView(name));
/**
 * Whether the container form's names may spell a switch method's name only by a decoding that the script's own text
 * and a value read at run time both reach (MARK_MIXED, and the runs a decoding keeps beside its open parts): read with
 * those as no text, they may spell none.
 */
export function mixedOnly(names: readonly SpelledName[]): boolean {
  const without = rewriteLeaves(names, (name) => (name === MARK_MIXED ? UNKNOWN_NAME : name === DECODED_OPEN ? EMPTY_TEXT : name));
  return !maySpellSwitchMethod(containerNames(without));
}

/**
 * A list's element as the list's join and its text read it (FIX-152 round 8): `null` and `undefined` as no text, where
 * the element is one or may be one (a choice's branch, a variable's value); any other value as it is, a text that
 * spells `null` too. A choice the reader is still filling is read as itself or no text (it may hold either). Each
 * choice is copied once (memoised), its loop kept.
 */
const elementCopies = new WeakMap<SpelledName, SpelledName>();
export function joinedElement(element: SpelledName): SpelledName {
  if (element === NULL_TEXT || element === UNDEFINED_TEXT) return EMPTY_TEXT;
  if (element.kind !== "choice") return element;
  const made = (name: SpelledName, pending: Array<[SpelledName, SpelledName[]]>): SpelledName => {
    if (name === NULL_TEXT || name === UNDEFINED_TEXT) return EMPTY_TEXT;
    if (name.kind !== "choice") return name;
    if (name.of.length === 0) return { kind: "choice", of: [name, EMPTY_TEXT] };
    const known = elementCopies.get(name);
    if (known) return known;
    if (!holdsNullish(name)) {
      elementCopies.set(name, name);
      return name;
    }
    const of: SpelledName[] = [];
    const copy: SpelledName = { kind: "choice", of };
    elementCopies.set(name, copy);
    pending.push([name, of]);
    return copy;
  };
  const pending: Array<[SpelledName, SpelledName[]]> = [];
  const out = made(element, pending);
  while (pending.length > 0) {
    const [name, into] = pending.pop()!;
    if (name.kind === "choice") for (const branch of name.of) into.push(made(branch, pending));
  }
  return out;
}
/** Whether a choice holds `null` or `undefined`, or a choice the reader is still filling, through its choices. */
function holdsNullish(root: SpelledName): boolean {
  const seen = new Set<SpelledName>();
  const left: SpelledName[] = [root];
  while (left.length > 0) {
    const name = left.pop()!;
    if (name === NULL_TEXT || name === UNDEFINED_TEXT) return true;
    if (name.kind !== "choice" || seen.has(name)) continue;
    if (name.of.length === 0) return true;
    seen.add(name);
    left.push(...name.of);
  }
  return false;
}

/**
 * The text methods that make no character their inputs do not hold (FIX-152 round 8): a part, a pad, a repeat, a
 * replacement by a text, a split, a match, a change of case or a normalization (each character mapped).
 */
export const CHARACTER_METHODS: ReadonlySet<string> = new Set([
  "at",
  "charAt",
  "concat",
  "exec",
  "join",
  "match",
  "normalize",
  "padEnd",
  "padStart",
  "repeat",
  "replace",
  "replaceAll",
  "slice",
  "split",
  "substr",
  "substring",
  "toLocaleLowerCase",
  "toLocaleString",
  "toLocaleUpperCase",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimLeft",
  "trimRight",
  "trimStart",
  "valueOf",
]);
/** The characters of known texts a bound reads at most; past them, or past its steps, there is no bound. */
const MAX_BOUND_CHARACTERS = 256;
const MAX_BOUND_STEPS = 4096;
/**
 * Any text made of the characters `inputs` may hold (FIX-152 round 8): what a method of CHARACTER_METHODS makes of
 * them where the reader cannot fold it, each character with its other case and its normalizations (a long s is an s
 * in upper case); a never-list name it may spell is one all of whose letters it holds. Undefined where an input holds
 * a part that is no known text (a function's text stands for its source, which may be any), or a choice the reader is
 * still filling: the caller reads it as it would without a bound.
 */
export function characterBound(inputs: readonly SpelledName[], extra = ""): SpelledName | undefined {
  const chars = new Set<string>();
  if (!addCharacters(chars, extra)) return undefined;
  for (const input of inputs) {
    const own = charactersIn(input);
    if (own === undefined) return undefined;
    for (const char of own) chars.add(char);
    if (chars.size > MAX_BOUND_CHARACTERS) return undefined;
  }
  return chars.size === 0 ? EMPTY_TEXT : repeated(choiceOf([...chars].map(textName)));
}
/** A text's characters, each with its other case and its normalizations, into `chars`; false past MAX_BOUND_CHARACTERS. */
function addCharacters(chars: Set<string>, text: string): boolean {
  for (const char of text)
    for (const one of [char, char.toUpperCase(), char.toLowerCase(), char.normalize("NFKC"), char.normalize("NFKD")])
      for (const mapped of one) {
        chars.add(mapped);
        if (chars.size > MAX_BOUND_CHARACTERS) return false;
      }
  return true;
}
/** The characters a name's known texts hold (see characterBound), each graph read once; undefined where there is no bound. */
const characterSets = new WeakMap<SpelledName, ReadonlySet<string> | null>();
function charactersIn(root: SpelledName): ReadonlySet<string> | undefined {
  const known = characterSets.get(root);
  if (known !== undefined) return known ?? undefined;
  const chars = new Set<string>();
  const seen = new Set<SpelledName>();
  const left: SpelledName[] = [root];
  let filling = false;
  let out: Set<string> | undefined = chars;
  for (let steps = 0; left.length > 0 && out; steps++) {
    if (steps > MAX_BOUND_STEPS) out = undefined;
    const name = left.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const kept = characterSets.get(name);
    if (kept === null) out = undefined;
    else if (kept !== undefined) for (const char of kept) chars.add(char);
    else if (name.kind === "join") left.push(...name.parts);
    else if (name.kind === "choice") {
      if (name.of.length === 0) {
        filling = true;
        out = undefined;
      } else left.push(...name.of);
    } else if (name.kind !== "text" || name === FUNCTION_TEXT || !addCharacters(chars, name.text)) out = undefined;
    if (chars.size > MAX_BOUND_CHARACTERS) out = undefined;
  }
  // A graph the reader is still filling may hold more yet: nothing kept.
  if (!filling) characterSets.set(root, out ?? null);
  return out;
}

/** A pattern a folded call is given (`/x/g`, `new RegExp('x', 'g')`). */
export interface FoldPattern {
  readonly source: string;
  readonly flags: string;
}
/** A value a folded call is given: any one of its texts, a number, a pattern, or none (an argument not given). */
export type FoldValue = string | number | FoldPattern | undefined;
/** The texts a fold reads at most, and the characters of one. */
const MAX_FOLD_TEXT = 4096;
/** A pattern's source the fold runs at most, and the text it runs it on. */
const MAX_PATTERN_SOURCE = 64;
const MAX_PATTERN_INPUT = 256;
/** The calls a fold makes at most for one reading: past it the reader does not fold (the script's own text it cannot spell). */
export const MAX_FOLD_CALLS = 4096;
/**
 * The work a pattern the fold runs may take on a text, at most (review round 8): the ranges of its quantifiers and the
 * alternatives of its groups multiplied, times the longest text it runs on, bounds the ways a match tries.
 */
const MAX_PATTERN_WORK = 100_000;
/**
 * A pattern the fold may run (FIX-152 round 8): a short one with no back reference, no look-around, no quantified
 * group, whose quantifiers' ranges and groups' alternatives, multiplied, times the text's length stay within
 * MAX_PATTERN_WORK (review round 8: so that no text makes a match backtrack long; one unbounded quantifier at most).
 * Any other is not run: the call is the script's own text the reader cannot spell.
 */
export function foldPattern({ source, flags }: FoldPattern): RegExp | undefined {
  if (source.length > MAX_PATTERN_SOURCE || !/^[gimsuy]*$/.test(flags)) return undefined;
  if (/\\[1-9]|\\k<|\(\?/.test(source)) return undefined;
  let work = MAX_PATTERN_INPUT;
  // The alternatives of each group open at a point, the pattern's own first.
  const alternatives: number[] = [1];
  let afterGroup = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const group = afterGroup;
    afterGroup = false;
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "[") {
      let j = i + 1;
      if (source[j] === "^") j++;
      if (source[j] === "]") j++;
      while (j < source.length && source[j] !== "]") j += source[j] === "\\" ? 2 : 1;
      i = j;
      continue;
    }
    if (c === "(") {
      alternatives.push(1);
      continue;
    }
    if (c === ")") {
      if (alternatives.length === 1) return undefined;
      work *= alternatives.pop()!;
      afterGroup = true;
    } else if (c === "|") alternatives[alternatives.length - 1]!++;
    else {
      const range = c === "{" ? /^\{(\d+)(,(\d*))?\}/.exec(source.slice(i)) : null;
      if (c !== "*" && c !== "+" && c !== "?" && !range) continue;
      if (group) return undefined;
      const low = range ? Number(range[1]) : c === "+" ? 1 : 0;
      const high = range ? (range[2] === undefined ? low : range[3] === "" ? Infinity : Number(range[3])) : c === "?" ? 1 : Infinity;
      if (high < low) return undefined;
      work *= Math.min(high - low, MAX_PATTERN_INPUT) + 1;
      if (range) i += range[0].length - 1;
      if (source[i + 1] === "?") i++;
    }
    if (work > MAX_PATTERN_WORK) return undefined;
  }
  work *= alternatives[0]!;
  if (alternatives.length !== 1 || work > MAX_PATTERN_WORK) return undefined;
  try {
    return new RegExp(source, flags);
  } catch {
    return undefined;
  }
}
/**
 * A text method's call folded on every text and every argument it may be given (FIX-152 round 8, the lead's ruling
 * (A)): the engine's own method run on each, at most MAX_CHOICES ways. Undefined where the reader cannot fold it: too
 * many ways, a text or a result too long, a pattern it does not run, or a call that throws for every way.
 */
export function foldTextCall(
  method: string,
  receivers: readonly string[],
  args: ReadonlyArray<readonly FoldValue[]>,
  budget: { calls: number },
  maxWays = 16,
): unknown[] | undefined {
  const fn = (String.prototype as unknown as Record<string, unknown>)[method];
  if (typeof fn !== "function") return undefined;
  let ways = receivers.length;
  for (const arg of args) ways *= arg.length;
  if (ways === 0 || ways > maxWays || receivers.some((text) => text.length > MAX_FOLD_TEXT)) return undefined;
  const values: unknown[][] = [];
  for (const arg of args) {
    const one: unknown[] = [];
    for (const value of arg) {
      if (typeof value === "object") {
        if (receivers.some((text) => text.length > MAX_PATTERN_INPUT)) return undefined;
        const pattern = foldPattern(value);
        if (!pattern) return undefined;
        one.push(pattern);
      } else one.push(value);
    }
    values.push(one);
  }
  const out: unknown[] = [];
  let threw = 0;
  const each = (receiver: string, at: number, given: unknown[]): boolean => {
    if (at === values.length) {
      if (++budget.calls > MAX_FOLD_CALLS || grows(method, receiver, given)) return false;
      try {
        // A pattern keeps where it last matched: each run starts afresh.
        const result = (fn as (...a: unknown[]) => unknown).apply(
          receiver,
          given.map((value) => (value instanceof RegExp ? new RegExp(value.source, value.flags) : value)),
        );
        if (typeof result === "string" && result.length > MAX_FOLD_TEXT) return false;
        out.push(result);
      } catch {
        threw++;
      }
      return true;
    }
    for (const value of values[at]!) if (!each(receiver, at + 1, [...given, value])) return false;
    return true;
  };
  for (const receiver of receivers) if (!each(receiver, 0, [])) return undefined;
  return out.length === 0 && threw > 0 ? undefined : out;
}
/** Whether a call may make a text longer than the fold reads, before it is made (`'x'.repeat(1e9)` is not run). */
function grows(method: string, receiver: string, given: readonly unknown[]): boolean {
  const [first, second] = given;
  const size = (value: unknown): number => (typeof value === "number" ? value : Number(value));
  if (method === "repeat") return !(receiver.length * size(first) <= MAX_FOLD_TEXT);
  if (method === "padStart" || method === "padEnd") return !(size(first) <= MAX_FOLD_TEXT);
  if (method === "replace" || method === "replaceAll") return (receiver.length + 1) * (String(second ?? "").length + 1) > MAX_FOLD_TEXT * 4;
  return false;
}

/**
 * Any number of `element`, each after `separator` but the first, none too (FIX-152 round 6): what a loop's or a
 * callback's sum, a `reduce` or a join of elements in an order or a count the reader does not know may spell.
 */
export function repeated(element: SpelledName, separator: SpelledName = textName("")): SpelledName {
  const more: SpelledName = { kind: "choice", of: [] };
  (more as { of: SpelledName[] }).of.push(element, { kind: "join", parts: [more, separator, element] });
  return { kind: "choice", of: [textName(""), more] };
}

/**
 * What a name's graph holds, as bits (FIX-152 round 6): a decoding's marks, a part past a bound, a part that is not
 * the script's own text, one not read at run time, a known text, a choice the reader is still filling. Each name of a
 * graph is read once (its strongly connected parts together: a variable that grows holds itself), and kept for every
 * later question where nothing it holds is still being filled, so the questions below cost the graph once in all.
 */
const HOLDS_MARK_TEXT = 1;
const HOLDS_MARK_UNKNOWN = 2;
const HOLDS_UNREAD = 4;
const NOT_OWN = 8;
const NOT_RUNTIME = 16;
const HOLDS_TEXT = 32;
const IN_PROGRESS = 64;
const HOLDS_MARK_MIXED = 128;
const graphBits = new WeakMap<SpelledName, number>();
function leafBits(name: SpelledName): number {
  if (name.kind === "text") return NOT_RUNTIME | (name.text !== "" ? HOLDS_TEXT : 0);
  if (name === OWN_PART || name === JSON_PART) return NOT_RUNTIME;
  if (name === TELL_PART || name === DECODED_OPEN) return NOT_OWN | NOT_RUNTIME;
  if (name.kind === "unknown") return NOT_OWN;
  if (name === MARK_TEXT) return HOLDS_MARK_TEXT | NOT_RUNTIME | HOLDS_TEXT;
  if (name === MARK_UNKNOWN) return HOLDS_MARK_UNKNOWN | NOT_OWN | NOT_RUNTIME;
  if (name === MARK_MIXED) return HOLDS_MARK_MIXED | NOT_OWN | NOT_RUNTIME | HOLDS_TEXT;
  if (name === MARK_SHORT) return NOT_RUNTIME | HOLDS_TEXT;
  if (name === UNREAD_NAME) return HOLDS_UNREAD | NOT_OWN | NOT_RUNTIME | HOLDS_TEXT;
  return NOT_OWN | NOT_RUNTIME;
}
const partsOf = (name: SpelledName): readonly SpelledName[] => (name.kind === "join" ? name.parts : name.kind === "choice" ? name.of : []);
function bitsOf(root: SpelledName): number {
  if (root.kind !== "join" && root.kind !== "choice") return leafBits(root);
  const known = graphBits.get(root);
  if (known !== undefined) return known;
  // Tarjan's strongly connected parts, by a stack of frames: no depth.
  const order = new Map<SpelledName, number>();
  const low = new Map<SpelledName, number>();
  const bits = new Map<SpelledName, number>();
  const open: SpelledName[] = [];
  const onOpen = new Set<SpelledName>();
  const frames: Array<{ name: SpelledName; parts: readonly SpelledName[]; next: number }> = [];
  const enter = (name: SpelledName): void => {
    order.set(name, order.size);
    low.set(name, order.size - 1);
    bits.set(name, name.kind === "choice" && name.of.length === 0 ? IN_PROGRESS : 0);
    open.push(name);
    onOpen.add(name);
    frames.push({ name, parts: partsOf(name), next: 0 });
  };
  enter(root);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const { name } = frame;
    if (frame.next < frame.parts.length) {
      const part = frame.parts[frame.next++]!;
      const kept = part.kind === "join" || part.kind === "choice" ? graphBits.get(part) : leafBits(part);
      if (kept !== undefined) bits.set(name, bits.get(name)! | kept);
      else if (!order.has(part)) enter(part);
      else if (onOpen.has(part)) {
        low.set(name, Math.min(low.get(name)!, order.get(part)!));
        bits.set(name, bits.get(name)! | bits.get(part)!);
      } else bits.set(name, bits.get(name)! | bits.get(part)!);
      continue;
    }
    frames.pop();
    if (low.get(name) === order.get(name)) {
      const members: SpelledName[] = [];
      let all = 0;
      for (;;) {
        const member = open.pop()!;
        onOpen.delete(member);
        members.push(member);
        all |= bits.get(member)!;
        if (member === name) break;
      }
      for (const member of members) {
        bits.set(member, all);
        if (!(all & IN_PROGRESS)) graphBits.set(member, all);
      }
    }
    const parent = frames[frames.length - 1];
    if (parent) {
      low.set(parent.name, Math.min(low.get(parent.name)!, low.get(name)!));
      bits.set(parent.name, bits.get(parent.name)! | bits.get(name)!);
    }
  }
  return bits.get(root)!;
}

/** Whether a name holds a choice the reader is still filling (one that holds itself, read while it is read). */
export function inProgress(root: SpelledName): boolean {
  return (bitsOf(root) & IN_PROGRESS) !== 0;
}

/** Whether a name holds a known text, or the script's text the reader cannot fold, or a part past a bound. */
export function holdsText(root: SpelledName): boolean {
  return (bitsOf(root) & HOLDS_TEXT) !== 0;
}

/**
 * Whether every part of a name is the script's own text (FIX-152 round 4): a text, the script's own text the reader
 * cannot spell (OWN_PART) or a decoding of it the reader cannot fold (MARK_TEXT), in joins and choices of them. A part
 * read at run time, one the reader cannot tell from such a read, or a part past a bound: not (the reader cannot tell).
 * A choice the reader is still filling (one that holds itself) adds nothing here.
 */
export function ownText(root: SpelledName): boolean {
  return (bitsOf(root) & NOT_OWN) === 0;
}

/** Whether a name holds the mark `mark` (MARK_TEXT, MARK_UNKNOWN) or a part past a bound (UNREAD_NAME). */
export function holdsMark(root: SpelledName, mark: SpelledName): boolean {
  const bit =
    mark === MARK_TEXT
      ? HOLDS_MARK_TEXT
      : mark === MARK_UNKNOWN
        ? HOLDS_MARK_UNKNOWN
        : mark === MARK_MIXED
          ? HOLDS_MARK_MIXED
          : mark === UNREAD_NAME
            ? HOLDS_UNREAD
            : undefined;
  if (bit === undefined) throw new Error("holdsMark: not a mark the graph's bits keep");
  return (bitsOf(root) & bit) !== 0;
}

/**
 * Whether every part of a name is unknown: read at run time (FIX-152 round 4), not the script's own text the reader
 * cannot spell nor a part it cannot tell from a read. With a choice the reader is still filling: not.
 */
export function allUnknown(root: SpelledName): boolean {
  return (bitsOf(root) & (NOT_RUNTIME | IN_PROGRESS)) === 0;
}

/**
 * What a value computed from others the reader does not spell (an operator's, a character's, a slice's, a number's)
 * may be (FIX-152 round 6): a decoding's mark where one of them holds one, else the script's own text where every one
 * is, else one the reader cannot tell from a read (a part past a bound too).
 */
export function derivedName(names: readonly SpelledName[]): SpelledName {
  let bits = 0;
  for (const name of names) bits |= bitsOf(name);
  if (bits & HOLDS_MARK_TEXT) return MARK_TEXT;
  if (bits & HOLDS_MARK_MIXED) return MARK_MIXED;
  if (bits & HOLDS_MARK_UNKNOWN) return MARK_UNKNOWN;
  return bits & NOT_OWN ? TELL_PART : OWN_PART;
}

/** Levels of a name rebuilt at most by mapMarks: past it a part is unread (fail closed). */
const MAX_MAP_DEPTH = 512;
const choiceOf = (of: SpelledName[]): SpelledName => (of.length === 1 ? of[0]! : { kind: "choice", of });
/** The choices of a name read at most as texts (B-019's bound on a choice). */
const MAX_TEXTS = 16;

/**
 * The texts a name may be, where each part is known: a text, a join of known parts (each of their texts in turn), a
 * choice of known names; at most MAX_TEXTS of them, else undefined, as for a name with a part no check reads.
 */
export function textsOf(root: SpelledName): string[] | undefined {
  const memo = new Map<SpelledName, string[] | undefined>();
  const texts = (name: SpelledName, depth: number): string[] | undefined => {
    if (name.kind === "text") return [name.text];
    // A choice the reader is still filling may hold any text yet.
    if ((name.kind !== "join" && name.kind !== "choice") || (name.kind === "choice" && name.of.length === 0) || depth > MAX_MAP_DEPTH) return undefined;
    if (memo.has(name)) return memo.get(name);
    memo.set(name, undefined);
    let out: string[] | undefined = name.kind === "join" ? [""] : [];
    for (const part of name.kind === "join" ? name.parts : name.of) {
      const own = texts(part, depth + 1);
      if (own === undefined) {
        out = undefined;
        break;
      }
      out = name.kind === "join" ? out.flatMap((before) => own.map((text) => before + text)) : [...new Set([...out, ...own])];
      if (out.length > MAX_TEXTS) {
        out = undefined;
        break;
      }
    }
    memo.set(name, out);
    return out;
  };
  return texts(root, 0);
}

/** The names of a graph splitFragments reads, at most: past it what it gives is unread (fail closed). */
const MAX_FRAGMENT_NAMES = 4096;
/**
 * What a part of a text split by one of `separators` may be, where the text is a graph the reader does not spell whole
 * (FIX-152 round 6): a known text's parts; a choice's, each branch's; a join's, any sequence of the fragments of the
 * texts under it, each split by each separator, and of its parts that are no text, as a part between two separators
 * may span several of them; a part that is no text, itself. With no separator, a part of a value taken apart some other
 * way (a destructuring pattern): a text whole, a join's any sequence of its texts and other parts. Past
 * MAX_FRAGMENT_NAMES names, unread (fail closed); undefined for a graph that holds a choice the reader is still filling
 * (the caller reads it so).
 */
export function splitFragments(root: SpelledName, separators: readonly string[]): SpelledName | undefined {
  let budget = MAX_FRAGMENT_NAMES;
  let filling = false;
  const fragmentsOf = (text: string): string[] => (separators.length === 0 ? [text] : [...new Set(separators.flatMap((separator) => text.split(separator)))]);
  const joinParts = (join: SpelledName): SpelledName => {
    const texts = new Set<string>();
    const others = new Set<SpelledName>();
    const seen = new Set<SpelledName>();
    const left: SpelledName[] = [join];
    while (left.length > 0) {
      if (--budget < 0) return UNREAD_NAME;
      const name = left.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      if (name.kind === "text") for (const fragment of fragmentsOf(name.text)) texts.add(fragment);
      else if (name.kind === "join") left.push(...name.parts);
      else if (name.kind === "choice") {
        if (name.of.length === 0) filling = true;
        left.push(...name.of);
      } else others.add(name);
    }
    const of = [...[...texts].map(textName), ...others];
    return repeated(of.length === 0 ? textName("") : choiceOf(of));
  };
  const memo = new Map<SpelledName, SpelledName>();
  const pending: Array<[readonly SpelledName[], SpelledName[]]> = [];
  const parts = (name: SpelledName): SpelledName => {
    const known = memo.get(name);
    if (known) return known;
    let out: SpelledName;
    if (name.kind === "text") out = choiceOf(fragmentsOf(name.text).map(textName));
    else if (name.kind === "join") out = joinParts(name);
    else if (name.kind === "choice") {
      if (name.of.length === 0) {
        filling = true;
        return name;
      }
      const of: SpelledName[] = [];
      out = { kind: "choice", of };
      pending.push([name.of, of]);
    } else out = name;
    memo.set(name, out);
    return out;
  };
  const out = parts(root);
  while (pending.length > 0) {
    const [branches, into] = pending.pop()!;
    for (const one of branches) {
      if (--budget < 0) return UNREAD_NAME;
      into.push(parts(one));
    }
  }
  return filling ? undefined : out;
}

/**
 * What a decoder makes of an input read for it (FIX-152 rounds 3 to 6), on both paths: a known text decoded (a
 * decoder no reader folds, a decryption or XML parsing, makes MARK_TEXT of it), a value read at run time unknown, the
 * script's own text the reader cannot spell MARK_TEXT, a part it cannot tell from a read MARK_UNKNOWN, each choice
 * apart, a join of run-time parts alone unknown, a mark as it is; any other join MARK_TEXT where every part is the
 * script's own text (ownText), else MARK_UNKNOWN: a join that holds a run-time read, or a part the reader cannot tell
 * from one, is one it cannot tell (the text test's every target, in a script of the class through another form), and
 * so is a part past a bound. A choice the reader is still filling is the script's own text (it holds itself).
 */
export function decodedInput(decoding: TextDecoding | undefined, input: SpelledName): SpelledName {
  // Each name of the input's graph decoded once: a choice may hold one name many times (review round 4), or itself (a
  // variable that grows, round 6), whose decoding then holds its own. A choice's decoding is made before its branches
  // are, by a stack: a graph of choices inside one another is no deeper than one.
  const memo = new Map<SpelledName, SpelledName>();
  const pending: Array<[readonly SpelledName[], SpelledName[]]> = [];
  const decode = (name: SpelledName): SpelledName => {
    const known = memo.get(name);
    if (known) return known;
    let out: SpelledName;
    if (name === FUNCTION_TEXT) out = MARK_TEXT;
    else if (name.kind === "text") {
      const texts = decoding === undefined ? null : decoding(name.text);
      out =
        texts === undefined
          ? UNKNOWN_NAME
          : texts === null
            ? MARK_TEXT
            : texts.length === 0
              ? UNKNOWN_NAME
              : choiceOf(texts.slice(0, MAX_DECODED).map(textName));
    } else if (name === OWN_PART) out = MARK_TEXT;
    else if (name === TELL_PART || name === DECODED_OPEN) out = MARK_UNKNOWN;
    else if (name.kind === "unknown") out = UNKNOWN_NAME;
    else if (name.kind === "choice") {
      if (name.of.length === 0) return MARK_TEXT;
      const of: SpelledName[] = [];
      out = { kind: "choice", of };
      pending.push([name.of, of]);
    } else if (name.kind === "join" && allUnknown(name)) out = UNKNOWN_NAME;
    else if (MARKS.has(name)) out = name;
    else if (ownText(name)) out = MARK_TEXT;
    else out = name.kind === "join" ? mixedDecoding(decoding, name) : MARK_UNKNOWN;
    memo.set(name, out);
    return out;
  };
  const out = decode(input);
  while (pending.length > 0) {
    const [branches, into] = pending.pop()!;
    for (const one of branches) into.push(decode(one));
  }
  return out;
}

/** The alternatives of a decoder's input read apart at most (mixedDecoding); past it, one the reader cannot tell. */
const MAX_ALTERNATIVES = 128;
/**
 * A join of the script's own text and a part it does not know, decoded (FIX-292 round 3, the lead's call of 05:02,
 * 2026-12-18): each alternative of it apart (alternativesOf), so the script's own text one way through its choices keeps
 * its decoding beside a value read at run time another way gives. An alternative of the script's own known texts alone
 * decodes as that text does, one of its own text it cannot spell is MARK_TEXT; one with a value read at run time beside
 * the script's own text in it is MARK_MIXED (the lead's call on decodings: at least the straddle's X), one with no own
 * text one the reader cannot tell (MARK_UNKNOWN), and so is the whole join where its alternatives cannot be read apart
 * (past MAX_ALTERNATIVES, or a join that holds itself), MARK_MIXED where it holds the script's own text.
 */
function mixedDecoding(decoding: TextDecoding | undefined, join: SpelledName): SpelledName {
  const alternatives = alternativesOf(join);
  if (alternatives === undefined) return holdsText(join) ? MARK_MIXED : MARK_UNKNOWN;
  const out: SpelledName[] = [];
  const add = (name: SpelledName): void => {
    if (!out.includes(name)) out.push(name);
  };
  for (const leaves of alternatives) {
    // A text the decoder refuses here is one the reader cannot tell: the alternatives join the script's parts in more
    // orders than the script may (a list's any number of elements), and the join as a whole was one it cannot tell.
    const exact = (text: string): SpelledName => {
      const decoded = decodedText(decoding, text);
      return decoded === MARK_TEXT ? MARK_UNKNOWN : decoded;
    };
    if (leaves.length === 0) add(exact(""));
    else if (leaves.length === 1 && leaves[0]!.kind === "text" && leaves[0] !== FUNCTION_TEXT) add(exact(leaves[0]!.text));
    else if (leaves.every((leaf) => ownText(leaf))) add(MARK_TEXT);
    else if (leaves.every((leaf) => leaf.kind === "unknown" && allUnknown(leaf))) add(UNKNOWN_NAME);
    else add(leaves.some((leaf) => holdsText(leaf)) ? MARK_MIXED : MARK_UNKNOWN);
  }
  return out.length === 1 ? out[0]! : { kind: "choice", of: out };
}
/** A known text decoded, as decodedInput decodes one. */
function decodedText(decoding: TextDecoding | undefined, text: string): SpelledName {
  const texts = decoding === undefined ? null : decoding(text);
  if (texts === undefined) return UNKNOWN_NAME;
  if (texts === null) return MARK_TEXT;
  if (texts.length === 0) return UNKNOWN_NAME;
  return texts.length === 1 ? textName(texts[0]!) : { kind: "choice", of: texts.slice(0, MAX_DECODED).map(textName) };
}
/**
 * The alternatives of a name (mixedDecoding): each the sequence of its leaves one way through its choices, adjacent
 * known texts merged (a function's text is no known text here: it decodes apart); a name that holds itself stands as
 * one leaf where it recurs (an alternative that holds it is read whole, as decodedInput reads such a name). Undefined
 * past MAX_ALTERNATIVES, or for a name that holds a choice the reader is still filling.
 */
function alternativesOf(root: SpelledName): SpelledName[][] | undefined {
  const memo = new Map<SpelledName, SpelledName[][] | null>();
  // Each alternative once: a known text by its text, any other leaf by itself.
  const ids = new Map<SpelledName, number>();
  const keyOf = (leaves: readonly SpelledName[]): string =>
    leaves
      .map((leaf) => {
        if (leaf.kind === "text" && leaf !== FUNCTION_TEXT) return `t${leaf.text.length}:${leaf.text}`;
        let id = ids.get(leaf);
        if (id === undefined) ids.set(leaf, (id = ids.size));
        return `o${id}`;
      })
      .join("|");
  const unique = (all: SpelledName[][]): SpelledName[][] => {
    const seen = new Set<string>();
    return all.filter((leaves) => {
      const key = keyOf(leaves);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const merged = (a: readonly SpelledName[], b: readonly SpelledName[]): SpelledName[] => {
    const last = a[a.length - 1];
    const first = b[0];
    if (last?.kind === "text" && first?.kind === "text" && last !== FUNCTION_TEXT && first !== FUNCTION_TEXT)
      return [...a.slice(0, -1), textName(last.text + first.text), ...b.slice(1)];
    return [...a, ...b];
  };
  const of = (name: SpelledName): SpelledName[][] | undefined => {
    if (name.kind === "text") return [name.text === "" && name !== FUNCTION_TEXT ? [] : [name]];
    if (name.kind !== "join" && name.kind !== "choice") return [[name]];
    const known = memo.get(name);
    if (known === null) return [[name]];
    if (known !== undefined) return known;
    if (name.kind === "choice" && name.of.length === 0) return undefined;
    memo.set(name, null);
    let out: SpelledName[][];
    if (name.kind === "choice") {
      out = [];
      for (const branch of name.of) {
        const inner = of(branch);
        if (inner === undefined) return undefined;
        out = unique([...out, ...inner]);
        if (out.length > MAX_ALTERNATIVES) return undefined;
      }
    } else {
      out = [[]];
      for (const part of name.parts) {
        const inner = of(part);
        if (inner === undefined) return undefined;
        const next: SpelledName[][] = [];
        for (const before of out)
          for (const after of inner) {
            next.push(merged(before, after));
            if (next.length > MAX_ALTERNATIVES * MAX_ALTERNATIVES) return undefined;
          }
        out = unique(next);
        if (out.length > MAX_ALTERNATIVES) return undefined;
      }
    }
    memo.set(name, out);
    return out;
  };
  return of(root);
}

/**
 * The escapes of a decoder that keeps a text's letters as they stand (letterRuns): the engine's URL decoders and
 * `unescape`, the system API's URL decoder (`+` a space), JSON's string escapes, HTML's character references; or none,
 * for an encoding the reader folds part by part (a URL's, JSON's), whose runs are its input's as they stand.
 */
export type LetterEscapes = "uri" | "uriComponent" | "unescape" | "plus" | "json" | "html" | "none";
/**
 * A character of an own text's decoding that a part beside it may change (letterRuns): an escape the text begins at
 * its end, or one a part before it may begin and the text's first characters end. No name character.
 */
const CUT = "\u0000";
/** An escape a text begins at its end and a part after it ends, by the decoder's escapes (letterRuns). */
const CUT_ENDS: Readonly<Record<LetterEscapes, RegExp>> = {
  uri: /(?:%[\da-fA-F]{0,1}|(?:%[c-fC-F][\da-fA-F](?:%[89abAB][\da-fA-F])*))$/,
  uriComponent: /(?:%[\da-fA-F]{0,1}|(?:%[c-fC-F][\da-fA-F](?:%[89abAB][\da-fA-F])*))$/,
  plus: /(?:%[\da-fA-F]{0,1}|(?:%[c-fC-F][\da-fA-F](?:%[89abAB][\da-fA-F])*))$/,
  unescape: /%(?:[\da-fA-F]?|u[\da-fA-F]{0,3})$/,
  json: /\\(?:u[\da-fA-F]{0,3})?$/,
  html: /&(?:#[\d]{0,7}|#[xX][\da-fA-F]{0,6}|[A-Za-z]{0,5})$/,
  none: /(?!)/,
};
/** The characters of an own text's start an escape a part before it begins may take, at most, by the decoder's escapes. */
const CUT_STARTS: Readonly<Record<LetterEscapes, RegExp>> = {
  uri: /^(?:[\da-fA-F]{1,2}|(?:%[89abAB][\da-fA-F])+)/,
  uriComponent: /^(?:[\da-fA-F]{1,2}|(?:%[89abAB][\da-fA-F])+)/,
  plus: /^(?:[\da-fA-F]{1,2}|(?:%[89abAB][\da-fA-F])+)/,
  unescape: /^(?:u?[\da-fA-F]{1,4})/,
  json: /^(?:u?[\da-fA-F]{1,4}|["\\/bfnrtu])/,
  html: /^(?:#?[xX]?[\dA-Za-z]{0,7};)/,
  none: /(?!)/,
};
/** A known text's decoding where it stands whole, by the decoder's escapes; undefined where the decoder throws on it. */
function lettersOf(text: string, escapes: LetterEscapes): string | undefined {
  try {
    switch (escapes) {
      case "uri":
        return decodeURI(text);
      case "uriComponent":
        return decodeURIComponent(text);
      case "plus":
        return decodeURIComponent(text.replace(/\+/g, " "));
      case "unescape":
        return unescape(text);
      case "html":
        return htmlText(text)![0]!;
      case "none":
        return text;
      case "json":
        // A fragment of a JSON text: its string escapes decoded, its other characters as they stand (none of JSON's
        // marks is a name character, so a run stays apart from what stands across one in any parse of the whole).
        return text.replace(/\\(?:u([\da-fA-F]{4})|(["\\/bfnrt])|([\s\S]))/g, (_, hex?: string, one?: string, other?: string) => {
          if (other !== undefined) throw new Error("a broken escape");
          return hex !== undefined ? String.fromCharCode(parseInt(hex, 16)) : (JSON.parse(`"\\${one}"`) as string);
        });
    }
  } catch {
    return undefined;
  }
}
/** The runs letterRuns keeps of one decoder's input, at most: past it, the caller fails closed. */
const MAX_LETTER_RUNS = 256;
/**
 * The runs of a switch method's name (switchRun) a decoding that keeps a text's letters (a URL's, HTML's, JSON's) makes
 * of the script's own known texts in its input beside parts it does not know (FIX-292 round 3, a fold with a hole):
 * each alternative of the input apart (alternativesOf), each known text decoded where it stands, so an escape it
 * spells (`%73et…`) is read as the letter it makes; a part beside it, and an escape it begins at its end or that a part
 * before it may end with its first characters (CUT), may stand beside a run, which is then open on that side. A run
 * with a name character's neighbour on neither side open stands whole (`"date"` in a JSON text, `Set ` before a value):
 * kept where it is a whole name of a switch method (`whole`), else no part of one. Each run with `open` on each open
 * side. Undefined past MAX_ALTERNATIVES or MAX_LETTER_RUNS (the caller fails closed).
 */
export function letterRuns(input: SpelledName, escapes: LetterEscapes, open: SpelledName, whole: (text: string) => boolean): SpelledName[] | undefined {
  const alternatives = alternativesOf(input);
  if (alternatives === undefined) return undefined;
  const out = new Map<string, SpelledName>();
  const keep = (decoded: string): boolean => {
    for (const match of decoded.matchAll(NAME_RUN)) {
      const run = match[0];
      const start = match.index;
      const end = start + run.length;
      const left = start > 0 && decoded[start - 1] === CUT;
      const right = end < decoded.length && decoded[end] === CUT;
      if (!switchRun(run) || (!left && !right && !whole(run))) continue;
      const key = `${left ? 1 : 0}${right ? 1 : 0}${run}`;
      if (out.has(key)) continue;
      if (out.size >= MAX_LETTER_RUNS) return false;
      const parts = [...(left ? [open] : []), textName(run), ...(right ? [open] : [])];
      out.set(key, parts.length === 1 ? parts[0]! : { kind: "join", parts });
    }
    return true;
  };
  for (const leaves of alternatives)
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i]!;
      if (leaf.kind !== "text" || leaf === FUNCTION_TEXT) continue;
      const before = i > 0;
      const after = i < leaves.length - 1;
      let text = leaf.text;
      let tail = "";
      const cut = after ? CUT_ENDS[escapes].exec(text) : null;
      if (cut) {
        text = text.slice(0, cut.index);
        tail = CUT;
      }
      // What a part before may take of the text's start: none of it, or each of the characters an escape may end with.
      const starts = [0];
      if (before) {
        const taken = CUT_STARTS[escapes].exec(text)?.[0].length ?? 0;
        for (let k = 1; k <= taken; k++) starts.push(k);
      }
      for (const k of starts) {
        const letters = lettersOf(text.slice(k), escapes);
        if (letters === undefined) continue;
        if (!keep(`${before ? CUT : ""}${letters}${tail}${after && tail === "" ? CUT : ""}`)) return undefined;
      }
    }
  return [...out.values()];
}

/** The texts wholeDecodings reads of one decoder's input, at most: past it, the caller fails closed. */
const MAX_WHOLE_LEAVES = 4096;
/**
 * The whole names of a switch method (`whole`) the script's own known texts in a decoder's input spell decoded alone
 * (FIX-292 round 3, the lead's call of 05:02, 2026-12-18: own text that alone spells a whole switch method's name
 * keeps its form whatever a value read at run time adds), for a decoder that reads its input by groups (base64): each
 * known text of each alternative of the input (alternativesOf; past its bound, each known text of the input's graph),
 * its whole groups decoded at each offset a part before it may leave it at, so a name it spells whole beside a value
 * read at run time is kept, with `open` on both sides. A part of a name it spells is not kept: a decoding with a
 * value read at run time stays one the reader cannot tell (FIX-152's ruling). Undefined past MAX_WHOLE_LEAVES texts
 * (the caller fails closed).
 */
export function wholeDecodings(input: SpelledName, decoding: TextDecoding, open: SpelledName, whole: (text: string) => boolean): SpelledName[] | undefined {
  const texts: Array<[string, boolean]> = [];
  const alternatives = alternativesOf(input);
  if (alternatives !== undefined)
    for (const leaves of alternatives)
      leaves.forEach((leaf, i) => {
        if (leaf.kind === "text" && leaf !== FUNCTION_TEXT) texts.push([leaf.text, i > 0]);
      });
  else {
    const seen = new Set<SpelledName>();
    const left: SpelledName[] = [input];
    while (left.length > 0) {
      const name = left.pop()!;
      if (seen.has(name)) continue;
      if (seen.size >= MAX_WHOLE_LEAVES) return undefined;
      seen.add(name);
      if (name.kind === "text" && name !== FUNCTION_TEXT) texts.push([name.text, true]);
      else if (name.kind === "join") left.push(...name.parts);
      else if (name.kind === "choice") left.push(...name.of);
    }
  }
  const out = new Map<string, SpelledName>();
  const read = new Set<string>();
  for (const [text, shifted] of texts)
    for (let k = 0; k < (shifted ? 4 : 1); k++) {
      const groups = text.slice(k);
      if (read.has(groups)) continue;
      if (read.size >= MAX_WHOLE_LEAVES) return undefined;
      read.add(groups);
      for (const cut of new Set([groups, groups.slice(0, groups.length - (groups.length % 4))])) {
        const decoded = cut === "" ? undefined : decoding(cut);
        for (const one of decoded ?? [])
          for (const match of one.matchAll(NAME_RUN))
            if (!out.has(match[0]) && whole(match[0])) out.set(match[0], { kind: "join", parts: [open, textName(match[0]), open] });
      }
    }
  return [...out.values()];
}

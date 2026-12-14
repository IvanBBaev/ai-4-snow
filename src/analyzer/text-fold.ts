// What the engine and the platform give of known text, for B-018's `javascript:` test (FIX-156,
// ruling A). One fold: the walk (rules/query-script.ts) and the text scan (fallback.ts) read the
// same call forms and hand them here. Pure: no I/O.
//
// The boundary, as SECURITY.md states it:
// - the char-code functions (`String.fromCharCode`, `String.fromCodePoint`) of numbers, and of
//   texts as the newer engine converts them to numbers (`'106'`, `'0x6A'`);
// - the decoders `unescape`, `decodeURI`, `decodeURIComponent`, `gs.base64Decode` and
//   `GlideStringUtil.base64Decode` of a text or a number;
// - the string methods of `STRING_METHODS` on a known text with literal arguments; a case
//   conversion of a text with a dotted or a dotless i, and the locale forms, follow the instance's
//   locale, so their text is built at run time (review round 2).
// Only where the language's specification fixes a fold's text exactly may it lower a part to known
// text that holds no `javascript:`: char codes of numbers, the engine's three decoders, the string
// methods with text and number arguments other than the trims. A text converted to a char code (an
// older engine reads more forms), the platform's base64 decoders (a model of theirs, unobserved: B-139),
// a replace by a pattern (the engines' case folding differs) and a trim (their white space differs)
// only raise: their text counts where it holds `javascript:`, and is text built at run time
// otherwise (`exact`, review round 3). Every fold takes the characters it reads from one budget a
// script before any test or conversion, and those it gives after; one that may give more than it
// reads is bounded before it runs. So a script's folds cost no more than its size (`FoldBudget`,
// review round 4). What the callers read as such a call, and anything else that computes text (a
// loop, a list reversed, a radix, arithmetic), is in SECURITY.md
// (FIX-NEW-query-keyword-computed-spelling).

/** The functions that build text from char codes: each argument is converted to a number. */
const CHAR_CODE_FUNCTIONS: ReadonlySet<string> = new Set(["String.fromCharCode", "String.fromCodePoint"]);

/** The functions that decode the text of their first argument, and whether the language's specification fixes what they give. */
const DECODERS: ReadonlyMap<string, { decode: (text: string) => string; exact: boolean }> = new Map([
  ["unescape", { decode: unescapeText, exact: true }],
  ["decodeURI", { decode: decodeURI, exact: true }],
  ["decodeURIComponent", { decode: decodeURIComponent, exact: true }],
  ["gs.base64Decode", { decode: base64Text, exact: false }],
  ["GlideStringUtil.base64Decode", { decode: base64Text, exact: false }],
]);

/** Every function {@link foldCall} works out, by its name without the global object. */
export const FOLDED_FUNCTIONS: ReadonlySet<string> = new Set([...CHAR_CODE_FUNCTIONS, ...DECODERS.keys()]);

/**
 * The names a script reads the global object by. A function read through one may be another
 * object's member (`this` in a function, the global scope's own names), so its text counts only
 * where it gives `javascript:`, and is text built at run time otherwise.
 */
export const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["global", "globalThis", "this"]);

/** The function of {@link FOLDED_FUNCTIONS} a callee's names (`['global', 'unescape']`) name, and whether through the global object; undefined for any other callee. */
export function foldedFunction(names: readonly string[]): { name: string; throughGlobal: boolean } | undefined {
  let from = 0;
  while (from < names.length - 1 && GLOBAL_OBJECTS.has(names[from]!)) from++;
  const name = names.slice(from).join(".");
  return FOLDED_FUNCTIONS.has(name) ? { name, throughGlobal: from > 0 } : undefined;
}

/** An argument of a folded call or a string method, as the callers read it: a text, a number or a pattern. */
export type FoldArgument = string | number | RegExp;

/**
 * A fold's text, and whether it is `exact`: the language's specification fixes it, so it may lower
 * a part to known text. One that is not counts only where it holds `javascript:` (review round 3).
 */
export interface Folded {
  readonly text: string;
  readonly exact: boolean;
}

/** As many characters as the never list reads of a script's value scripts (query-body.ts `MAX_QUERY_BODY_TEXT`): the text all of a script's folds give, in all. */
export const MAX_FOLDED_TEXT = 65_536;
/** The steps of one search, a text's length times its pattern's, and of all of a script's searches. */
export const MAX_FOLD_SEARCH = 1 << 20;
export const MAX_FOLD_SEARCHES = 1 << 22;

/** What a script's folds may still give and search; past either, a fold gives text built at run time (review round 3). */
export interface FoldBudget {
  text: number;
  search: number;
}

export const foldBudget = (): FoldBudget => ({ text: MAX_FOLDED_TEXT, search: MAX_FOLD_SEARCHES });

/** Takes `length` characters of the budget's text, where they are left. */
const spend = (budget: FoldBudget, length: number): boolean => {
  if (length > budget.text) return false;
  budget.text -= length;
  return true;
};

/** The characters a fold reads of its arguments: a text's, a pattern's, one for a number. */
const argumentsLength = (args: readonly FoldArgument[]): number =>
  args.reduce<number>((sum, arg) => sum + (typeof arg === "string" ? arg.length : arg instanceof RegExp ? arg.source.length : 1), 0);

/**
 * A pattern the fold applies: one with no quantifier, no alternation and no backreference, whose
 * match takes steps linear in its length at each place of the text, so that no script stalls the
 * analyzer. Any other pattern gives text built at run time (review rounds 2 and 3).
 */
export const FOLDED_PATTERN = /^(?:[^*+?{|\\]|\\[^1-9k])*$/;

/** A numeric literal as the engine reads it, with nothing after it (no member read): decimal, hexadecimal, octal or binary. */
export const NUMERIC_LITERAL = /^(?:0[xX][\da-fA-F]+|0[oO][0-7]+|0[bB][01]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)$/;

/** The number a {@link NUMERIC_LITERAL} gives: a legacy octal literal (`017`) is octal, as the engine reads it. */
export function numericValue(literal: string): number {
  return /^0[0-7]+$/.test(literal) ? parseInt(literal, 8) : Number(literal);
}

/**
 * What a function of {@link FOLDED_FUNCTIONS} gives for `args`; undefined where it gives no text (it throws), takes a pattern, or the budget is spent.
 * The arguments' characters are taken from the budget before any work, and the text it gives after (review round 4).
 */
export function foldCall(name: string, args: readonly FoldArgument[], budget: FoldBudget): Folded | undefined {
  if (!spend(budget, argumentsLength(args))) return undefined;
  try {
    if (CHAR_CODE_FUNCTIONS.has(name)) {
      if (args.some((arg) => arg instanceof RegExp)) return undefined;
      // A text as the newer engine converts it (`'106'`, `' 0x6A '`; `'6A'` gives NaN, so U+0000), which an older one may read otherwise.
      const codes = args.map((arg) => Number(arg));
      const text = name === "String.fromCharCode" ? String.fromCharCode(...codes) : String.fromCodePoint(...codes);
      return spend(budget, text.length) ? { text, exact: args.every((arg) => typeof arg === "number") } : undefined;
    }
    const decoder = DECODERS.get(name);
    const first = args[0];
    if (decoder === undefined || first === undefined || first instanceof RegExp) return undefined;
    // A decoder gives no more characters than it reads.
    const text = decoder.decode(String(first));
    return spend(budget, text.length) ? { text, exact: decoder.exact } : undefined;
  } catch {
    // A code past the Unicode range, a malformed `%`: the engine throws, and no text comes of it.
  }
  return undefined;
}

/** String methods of the engine's whose text the analyzer works out from a known text and literal arguments. */
export const STRING_METHODS: ReadonlySet<string> = new Set([
  "replace",
  "replaceAll",
  "toLowerCase",
  "toUpperCase",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "trim",
  "trimStart",
  "trimEnd",
  "slice",
  "substring",
  "substr",
  "concat",
  "repeat",
  "padStart",
  "padEnd",
  "charAt",
  "normalize",
]);

/** A dotted capital I or a dotless small i, which a Turkish or an Azeri locale converts otherwise. */
const LOCALE_I = /[\u0130\u0131]/;

/**
 * What a string method of {@link STRING_METHODS} gives for a text and literal arguments; undefined
 * where the analyzer does not work it out or the budget is spent. The locale forms, and a case
 * conversion of a text with a dotted or a dotless i, follow the instance's locale (and an older
 * engine's plain ones do too): undefined, text built at run time (review round 2). A replace by a
 * pattern and a trim are not exact (review round 3). The receiver's and the arguments' characters
 * are taken from the budget before any test or conversion, and a method that may give more than
 * it reads is bounded before it runs, so that no call costs more than the budget it takes (review
 * round 4).
 */
export function foldStringMethod(text: string, method: string, args: readonly FoldArgument[], budget: FoldBudget): Folded | undefined {
  if (!spend(budget, text.length + argumentsLength(args))) return undefined;
  const str = (i: number): string | undefined => (typeof args[i] === "string" ? (args[i] as string) : undefined);
  const num = (i: number): number | undefined => (typeof args[i] === "number" ? (args[i] as number) : args[i] === undefined ? undefined : NaN);
  const done = (result: string | undefined, exact = true): Folded | undefined =>
    result !== undefined && spend(budget, result.length) ? { text: result, exact } : undefined;
  try {
    switch (method) {
      case "replace":
      case "replaceAll": {
        const pattern = args[0];
        const replacement = str(1);
        if (replacement === undefined || pattern === undefined || typeof pattern === "number") return undefined;
        // A search costs the text's length times the pattern's, within one bound a call and one a script.
        const steps = text.length * Math.max(1, typeof pattern === "string" ? pattern.length : pattern.source.length);
        if (steps > MAX_FOLD_SEARCH || steps > budget.search) return undefined;
        // What it gives: each match's replacement, whose every `$` may bring the whole text in (`$'`, `` $` ``, `$&`, a group).
        const all = method === "replaceAll" || (pattern instanceof RegExp && pattern.global);
        const matches = !all ? 1 : typeof pattern === "string" && pattern.length > 0 ? Math.floor(text.length / pattern.length) : text.length + 1;
        const dollars = replacement.split("$").length - 1;
        if (text.length + matches * (replacement.length + dollars * text.length) > budget.text) return undefined;
        budget.search -= steps;
        if (typeof pattern === "string") return done(replaced(text, pattern, replacement, method === "replaceAll"));
        if (method === "replaceAll" && !pattern.global) return undefined;
        return done(text.replace(pattern, replacement), false);
      }
      case "toLowerCase":
        return LOCALE_I.test(text) ? undefined : done(text.toLowerCase());
      case "toUpperCase":
        return LOCALE_I.test(text) ? undefined : done(text.toUpperCase());
      case "toLocaleLowerCase":
      case "toLocaleUpperCase":
        return undefined;
      case "trim":
        return done(text.trim(), false);
      case "trimStart":
        return done(text.trimStart(), false);
      case "trimEnd":
        return done(text.trimEnd(), false);
      case "slice":
      case "substring":
      case "substr": {
        const [from, to] = [num(0), num(1)];
        if (Number.isNaN(from) || Number.isNaN(to)) return undefined;
        return done(method === "slice" ? text.slice(from, to) : method === "substring" ? text.substring(from ?? 0, to) : text.substr(from ?? 0, to));
      }
      case "concat": {
        if (!args.every((a) => typeof a === "string" || typeof a === "number")) return undefined;
        const parts = args.map(String);
        if (parts.reduce((sum, part) => sum + part.length, text.length) > budget.text) return undefined;
        return done(text.concat(...parts));
      }
      case "repeat": {
        const count = num(0);
        if (count === undefined || !Number.isInteger(count) || count < 0 || count * text.length > budget.text) return undefined;
        return done(text.repeat(count));
      }
      case "padStart":
      case "padEnd": {
        const length = num(0);
        if (length === undefined || !Number.isInteger(length) || length > budget.text) return undefined;
        const fill = args[1];
        if (fill instanceof RegExp) return undefined;
        const padding = fill === undefined ? undefined : String(fill);
        return done(method === "padStart" ? text.padStart(length, padding) : text.padEnd(length, padding));
      }
      case "charAt": {
        const at = num(0);
        return Number.isNaN(at) ? undefined : done(text.charAt(at ?? 0));
      }
      case "normalize":
        if (args[0] !== undefined && typeof args[0] !== "string") return undefined;
        return done(text.normalize(str(0) as "NFC" | undefined));
    }
  } catch {
    // An argument the engine refuses (a negative count, a form `normalize` does not know): no text.
  }
  return undefined;
}

/**
 * What a text's `split` then the list's `join` give for literal arguments (`'g~s'.split('~').join('')`,
 * FIX-156 review round 13's finding 3): the text's pieces joined by the join's separator (`,` where it
 * gives none); undefined where the analyzer does not work it out or the budget is spent. A split by
 * a pattern costs as a replace by it does, and is not exact.
 */
export function foldSplitJoin(text: string, split: readonly FoldArgument[], join: readonly FoldArgument[], budget: FoldBudget): Folded | undefined {
  if (!spend(budget, text.length + argumentsLength(split) + argumentsLength(join))) return undefined;
  const [separator, limit] = split;
  if (split.length > 2 || join.length > 1 || (limit !== undefined && typeof limit !== "number") || typeof separator === "number") return undefined;
  const glue = join[0] === undefined ? "," : typeof join[0] === "string" ? join[0] : typeof join[0] === "number" ? String(join[0]) : undefined;
  if (glue === undefined) return undefined;
  if (separator instanceof RegExp) {
    const steps = text.length * Math.max(1, separator.source.length);
    if (steps > MAX_FOLD_SEARCH || steps > budget.search) return undefined;
    budget.search -= steps;
  }
  // Capturing groups add pieces, including empty ones. Bound the split itself,
  // then charge all characters and separators before allocating the joined text.
  try {
    const count = limit === undefined ? MAX_FOLDED_TEXT + 1 : Math.min(limit >>> 0, MAX_FOLDED_TEXT + 1);
    const pieces = count === 0 ? [] : separator === undefined ? [text] : text.split(separator, count);
    if (pieces.length > MAX_FOLDED_TEXT) return undefined;
    let length = Math.max(0, pieces.length - 1) * glue.length;
    for (const piece of pieces) length += piece?.length ?? 0;
    if (!spend(budget, length)) return undefined;
    return { text: pieces.join(glue), exact: !(separator instanceof RegExp) };
  } catch {
    return undefined;
  }
}

/**
 * A replace of a text pattern, as the language specifies it: the first match only, or all of them,
 * with the replacement's `$$`, `$&`, `` $` `` and `$'`; undefined where the replacement names a
 * group (`$1`, `$<…>`), which a text pattern has none of, but the engines read otherwise.
 */
function replaced(text: string, pattern: string, replacement: string, all: boolean): string | undefined {
  if (/\$(?:\d|<)/.test(replacement)) return undefined;
  return all ? text.replaceAll(pattern, replacement) : text.replace(pattern, replacement);
}

/** `unescape` as the engine applies it: `%XX` and `%uXXXX`. */
export function unescapeText(text: string): string {
  return text.replace(/%u([0-9a-fA-F]{4})|%([0-9a-fA-F]{2})/g, (_, u: string | undefined, x: string | undefined) => String.fromCharCode(parseInt(u ?? x!, 16)));
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * A base64 text decoded as UTF-8, leniently: the URL-safe letters count too, and any other
 * character, padding included, is passed over, so a decoder that stops earlier gives no more.
 */
function base64Text(text: string): string {
  const bytes: number[] = [];
  let bits = 0;
  let count = 0;
  for (const char of text) {
    const at = char === "-" ? 62 : char === "_" ? 63 : BASE64.indexOf(char);
    if (at < 0) continue;
    bits = ((bits << 6) | at) & 0xffffff;
    count += 6;
    if (count >= 8) {
      count -= 8;
      bytes.push((bits >> count) & 0xff);
    }
  }
  return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
}

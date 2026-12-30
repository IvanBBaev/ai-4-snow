// Which huge tables a script that does not parse reads with a time window (FIX-125). Pure: no I/O.
//
// PERF-HUGE-TABLE needs the AST to read a query's filter, so for such a script the text scan
// (fallback.ts) asks here, for each literal that names a huge table, whether every query on it has
// a window the scan can tie to it. It says yes only for the plain forms below; for anything else it
// says no, and the table is reported (fail closed).
//
//   - A record made in place (`new GlideRecord('syslog')`, also GlideRecordSecure, GlideAggregate
//     and `A4S.table(…)`; where the helper may be any name, also its call through an alias of `A4S`, a
//     destructuring or a key in brackets that nothing else may give a value, FIX-224) as the value of a variable that nothing else writes. A window is an
//     addQuery() or addEncodedQuery() on that variable in a statement of its own, below the record.
//     Every query of the record, and every use that hands it on, stands below the window, inside the
//     window's block and in the same function; no other condition may add an alternative to it.
//   - `A4S.count('syslog', '<window>')`.
//   - A GlideQuery whose chain has a where() with a window before it reads, or that a variable
//     holds, each use of which has one.
//   - The name in a variable that nothing else writes and that only such calls take.
//
// A window is a lower bound on `sys_created_on` with a value (perf.ts `namesWindow`, `boundsRows`),
// in every alternative the scan reads (`addOrCondition`). Which bounds count is the parsed rule's
// question, and the answer is the same here (FIX-128; OD-75 E15-Q3): one that keeps the older rows
// does not. A value the language gives as none (`''`, `null`, `void 0`, `[]`, in
// parentheses, beside comments) is no value. No variable is read: what one holds is taken for a
// value, and a field, an operator or an encoded query in one is no window.
//
// Names are read as written, so the scan ties nothing in a script with a `with`, a class, `eval`,
// `arguments`, a function without a block (`function (x) x * 2`, `x => x`), a generator expression,
// a closing bracket without a partner, or text the masker or the scan may misread (`isMisread`);
// nor a variable that stands below an opening one without a partner.

import { stripGlobal } from "./api.js";
import type { StringLiteral } from "./fallback.js";
import { boundsRows, GLIDE_QUERY_READS, mayAddAlternative, namesWindow } from "./rules/perf.js";
import { UNKNOWN_OPERAND } from "./rules/records.js";
import { DECLARES, HEADS, literalText, OPERATORS, STARTS, type ScanText, type Word } from "./scan-text.js";

const WINDOW_FIELD = "sys_created_on";
const RECORDS: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideAggregate"]);
/** What a record's use does to its rows or its filter, however it is taken; any other member is the record's own. */
const CONDITIONS: ReadonlySet<string> = new Set(["addQuery", "addEncodedQuery"]);
const QUERIES: ReadonlySet<string> = new Set([
  "query",
  "_query",
  "get",
  "_get",
  "getRowCount",
  "deleteMultiple",
  "updateMultiple",
  "addOrCondition",
  "valueOf",
]);
const READS: ReadonlySet<string> = new Set([...GLIDE_QUERY_READS, "deleteMultiple", "updateMultiple", "updateAll", "deleteAll"]);
/** Words that are no value. */
const NO_VALUE: ReadonlySet<string> = new Set(["null", "undefined", "NaN"]);
/** Names of the global object, whose members undeclared variables are. */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["this", "global", "globalThis"]);
/** A variable is written after it: an assignment, `++`, or a loop's head. */
const WRITTEN_AFTER = /^(?:(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=(?![=>])|\+\+|--|(?:in|of)(?![\p{ID_Continue}$]))/u;
/** Functions around one another that a name is followed out of, at most; past it nothing is tied. */
const MAX_FUNCTIONS = 64;
/** Expressions inside one another whose text is read, at most; past it the scan does not know it. */
const MAX_TEXT_DEPTH = 64;
/** Words before `(…) {` that take no parameters, where they stand for themselves (`isControl`). */
const CONTROLS: ReadonlySet<string> = new Set(["if", "for", "each", "while", "switch", "with", "catch", "let"]);
/** Words before a block. */
const BLOCK_WORDS: ReadonlySet<string> = new Set(["else", "do", "try", "finally"]);
/** Names that reach a variable in a way the text does not show; `arguments` also as a member (`f.arguments`). */
const UNREADABLE: ReadonlySet<string> = new Set(["with", "class", "eval", "arguments"]);
/** Words that are an operator or a name, by what is around them. */
const CONTEXTUAL: ReadonlySet<string> = new Set(["yield", "await", "of", "let"]);
/** A number's own dot, then a name, a slash or a `<`: `1.` and then `return` is no member, and `1./2` a division. */
const NUMBER_DOT = /(?<![\p{ID_Continue}$]|[0-9_]\.)\d[\d_]*\.\s*[\p{ID_Start}$_/<]/u;

/**
 * True when an operator, a comment, a literal or a name of the script may be read in two ways, so
 * that the masked text may not be what runs. Read from the start: what stands before the first such
 * place is read right, so that place is found. The query-script scan reads no operator of such a
 * text as one (fallback.ts, FIX-156 review round 1).
 */
export function isMisread({ text: m, wordFrom, wordTo, literalAt, lastChar, openOf, brokenBetween }: ScanText): boolean {
  // `<!--` and `-->` start a comment. The platform drops a format character wherever it stands.
  if (/<!--|-->|\p{Cf}/u.test(m) || NUMBER_DOT.test(m)) return true;
  /** What stands before the place: the end of an operand, a place where one may start, or what may be either. */
  let before: "end" | "start" | "either" = "start";
  for (let at = 0; at < m.length; at++) {
    const c = m[at]!;
    if (/\s/.test(c)) continue;
    const word = wordFrom.get(at);
    // After a name a line may end a statement, or not: `var a`, then `/b/.test(c)`.
    if ((c === "/" || c === "<") && wordTo.has(lastChar[at]! + 1) && brokenBetween(lastChar[at]!, at)) return true;
    if (word) {
      const isName = m[lastChar[at]!] === ".";
      if (CONTEXTUAL.has(word.text) || (isName && OPERATORS.has(word.text)) || (isName && STARTS.has(word.text))) before = "either";
      else before = OPERATORS.has(word.text) || STARTS.has(word.text) ? "start" : "end";
      at = word.end - 1;
    } else if (c === "'" || c === '"') {
      const literal = literalAt.get(at);
      // A quote that no other one closes.
      if (!literal) return true;
      at = literal.end - 1;
      before = "end";
    } else if (c === "*" && /[.@:]/.test(m[lastChar[at]!] ?? "")) {
      // E4X: `x.*`, `x.@*` and `ns::*` are names, so a slash after one divides.
      return true;
    } else if (c === "`") before = literalAt.has(at) ? "start" : "end";
    else if (c === "<") {
      if (before !== "end") return true;
      while (m[at + 1] === "<" || m[at + 1] === "=") at++;
      before = "start";
    } else if (c === "/") {
      if (before === "either") return true;
      if (before === "end") before = "start";
      else {
        // A regular expression: the mask leaves its two slashes and nothing between them.
        const end = m.indexOf("/", at + 1);
        if (end < 0 || m.slice(at + 1, end).trim() !== "") return true;
        at = end;
        before = "end";
      }
    } else if (c === ")") {
      const name = wordTo.get(lastChar[openOf.get(at) ?? 0]! + 1);
      before = name && CONTROLS.has(name.text) ? "either" : "end";
    } else if (c === "]") before = "end";
    else if (c === "}") before = "either";
    else if ((c === "+" || c === "-") && m[at + 1] === c) {
      if (m[scanPast(m, at + 2)] === "/") return true;
      at++;
      before = "end";
    } else before = "start";
  }
  return false;
}

/** The first character from `at` that is no space. */
function scanPast(m: string, at: number): number {
  while (at < m.length && /\s/.test(m[at]!)) at++;
  return at;
}

type Span = readonly [from: number, to: number];

/** A variable's use: where its name starts and ends. */
type Use = Word;

interface Variable {
  uses: Use[];
  /** Nothing in the text but its uses may reach it: it is declared, and not with the global object's members. */
  own: boolean;
}

/** Tells for a literal that is a huge table's name whether each query on the table has a window; `raw`: no function is around the script. */
export function windowedTables(
  scan: ScanText,
  options: { raw?: boolean; opaque: boolean; helper?: (name: string) => boolean },
): (literal: StringLiteral) => boolean {
  const { text: m, words, wordFrom, wordTo, literalAt, lastChar, skip, closeOf, openOf, around, outer, switches, labels, wordBefore } = scan;
  const n = m.length;

  const isMember = (word: Word): boolean => m[lastChar[word.start]!] === "." && m[lastChar[word.start]! - 1] !== ".";

  // The functions: the brackets of their parameters and of their bodies. `isBare`: one has no block, or the scan cannot tell.
  const functions = new Set<number>();
  let isBare = false;
  /** The `(` after a getter's or a setter's name. */
  const accessors = new Set<number>();
  for (const word of words) {
    if (isMember(word)) continue;
    const next = skip(word.end);
    if (word.text === "get" || word.text === "set") {
      const key = wordFrom.get(next) ?? literalAt.get(next);
      const paren = key && skip(key.end);
      if (m[next] === "[" || (key && m[paren!] !== "(")) isBare = true;
      else if (key) accessors.add(paren!);
    } else if (word.text === "let" && m[next] === "(") isBare = true;
    // `(x for (x in y))`
    else if (word.text === "for" && around.get(word.start)! >= 0 && m[around.get(word.start)!] !== "{") isBare = true;
  }
  const isFunctionHead = (open: number): boolean => scan.isFunctionHead(open) || accessors.has(open);
  /** The `{` at `open` starts a block, and no object. */
  const isBlock = (open: number): boolean => {
    const before = lastChar[open]!;
    if (before < 0 || ");{}".includes(m[before]!) || labels.has(before) || (m[before] === ">" && m[before - 1] === "=")) return true;
    return BLOCK_WORDS.has(wordBefore(open) ?? "");
  };
  /** The word before the `(` at `open` is `if`, `while` and the like, and not a function or a method of that name. */
  const isControl = (open: number): boolean => {
    const name = wordTo.get(lastChar[open]! + 1);
    if (!name || !CONTROLS.has(name.text) || isMember(name) || isFunctionHead(open)) return false;
    if (name.text === "each") return wordBefore(name.start) === "for";
    const before = lastChar[name.start]!;
    if (m[before] === "," || m[before] === "*") return false;
    if (m[before] === "{" && !isBlock(before)) isBare = true;
    return true;
  };
  for (const [open, close] of closeOf) {
    const after = skip(close + 1);
    const isArrow = m[after] === "=" && m[after + 1] === ">";
    if (m[open] === "(" && (isFunctionHead(open) || isArrow)) {
      functions.add(open);
      if (m[isArrow ? skip(after + 2) : after] !== "{") isBare = true;
    }
    if (m[open] !== "{") continue;
    const before = lastChar[open]!;
    const head = m[before] === ")" ? openOf.get(before) : undefined;
    if (head !== undefined) {
      if (isControl(head)) continue;
      functions.add(head).add(open);
      // `f(gr)` before a block on the next line is a call, or a method's head.
      if (!isFunctionHead(head) && scan.brokenBetween(before, open)) isBare = true;
    } else if (m[before] === ">" && m[before - 1] === "=") {
      functions.add(open);
      // `x => {…}`: the parameter is not in brackets.
      if (m[lastChar[before - 1]!] !== ")") isBare = true;
    }
  }
  /** The text of each literal of the script, a template's in parts. */
  const texts = [...literalAt.values()].flatMap((literal) => ("value" in literal ? [literal.value] : literal.quasis));
  const isUnreadable =
    words.some((word) => UNREADABLE.has(word.text) && (!isMember(word) || word.text === "arguments")) ||
    texts.some((text) => text === "arguments" || text === "eval");
  if (options.opaque || scan.stray || isBare || isUnreadable || isMisread(scan)) return () => false;

  /** The innermost function of each bracket: itself, the function's around it, or -1. Brackets come in the order they open. */
  const functionOf = new Map<number, number>([[-1, -1]]);
  const depthOf = new Map<number, number>([[-1, 0]]);
  for (const open of [...outer.keys()].sort((a, b) => a - b)) {
    const up = functionOf.get(outer.get(open)!)!;
    functionOf.set(open, functions.has(open) ? open : up);
    if (functions.has(open)) depthOf.set(open, depthOf.get(up)! + 1);
  }
  const parentOf = (fn: number): number => functionOf.get(outer.get(fn)!)!;
  const inFunction = (word: Word): number => functionOf.get(around.get(word.start)!)!;
  /** A parameter's name: the first word after the `(` or a `,` of a function's parameters. */
  const isParameter = (word: Word): boolean => {
    const at = around.get(word.start)!;
    return functions.has(at) && m[at] === "(" && (lastChar[word.start] === at || m[lastChar[word.start]!] === ",") && /[,)=]/.test(m[skip(word.end)] ?? "");
  };

  // Each name's variables, by the function that declares it: `var v`, `let` or `const` in no inner block, or a parameter, whose
  // function is its body's. A name declared otherwise is taken for one of the whole text: its uses elsewhere count too.
  const declared = new Map<number, Set<string>>();
  const declare = (fn: number, name: string): void => {
    const names = declared.get(fn) ?? new Set<string>();
    declared.set(fn, names.add(name));
  };
  for (const word of words) {
    if (isParameter(word)) {
      const head = around.get(word.start)!;
      const after = skip(closeOf.get(head)! + 1);
      declare(m[after] === "{" ? after : skip(after + 2), word.text);
    } else if (DECLARES.has(wordBefore(word.start) ?? "") && (wordBefore(word.start) === "var" || around.get(word.start) === inFunction(word)))
      declare(inFunction(word), word.text);
  }
  const ownerOf = (word: Word): number => {
    let fn = inFunction(word);
    if (depthOf.get(fn)! > MAX_FUNCTIONS) return NaN;
    while (fn !== -1 && !declared.get(fn)?.has(word.text)) fn = parentOf(fn);
    return fn;
  };
  const namesGlobal = words.some((word) => GLOBAL_OBJECTS.has(word.text) && !isMember(word) && !leadsToGlobal(word));
  /** `global.GlideRecord` names the platform's class, not a variable of the script. */
  function leadsToGlobal(word: Word): boolean {
    const member = scan.memberAfter(word.end);
    return word.text === "global" && member?.name !== undefined && stripGlobal(`global.${member.name}`) === member.name && /^[A-Z]/.test(member.name);
  }
  const variables = new Map<string, Variable>();
  const keyOf = (word: Word): string => `${ownerOf(word)} ${word.text}`;
  for (const word of words) {
    if (isMember(word) || isParameter(word)) continue;
    const key = keyOf(word);
    const owner = ownerOf(word);
    const variable = variables.get(key) ?? {
      uses: [],
      own: !Number.isNaN(owner) && ((owner !== -1 || options.raw !== true) && declared.get(owner)?.has(word.text) ? true : !namesGlobal),
    };
    variables.set(key, variable);
    variable.uses.push(word);
  }

  /** `[from, to)` without the space and the parentheses around it. */
  const trim = ([from, to]: Span): Span => {
    let [a, b] = [skip(from), to];
    for (;;) {
      a = skip(a);
      b = lastChar[b]! + 1;
      if (a >= b || m[a] !== "(" || closeOf.get(a) !== b - 1) return [a, Math.max(a, b)];
      a++;
      b--;
    }
  };
  /** `[from, to)` cut at each `separator` outside brackets; undefined when the text between holds a character of `stop`, `in` or `instanceof` there. */
  const split = ([from, to]: Span, separator: string, stop?: RegExp): Span[] | undefined => {
    const parts: Span[] = [];
    let start = from;
    for (let at = from; at < to; at++) {
      const literal = literalAt.get(at);
      const word = wordFrom.get(at);
      if (literal) at = literal.end - 1;
      else if (word) {
        if (stop && (word.text === "in" || word.text === "instanceof") && !isMember(word)) return undefined;
        at = word.end - 1;
      } else if (closeOf.has(at)) at = closeOf.get(at)!;
      else if (m[at] === separator) {
        parts.push([start, at]);
        start = at + 1;
      } else if (stop?.test(m[at]!)) return undefined;
    }
    parts.push([start, to]);
    return parts;
  };
  /** The arguments of the call at `paren`; undefined for a spread one, or a call that does not close. */
  const argumentsAt = (paren: number): Span[] | undefined => {
    const to = closeOf.get(paren);
    if (to === undefined) return undefined;
    if (skip(paren + 1) === to) return [];
    const args = split([paren + 1, to], ",")!;
    return args.some(([from]) => m.startsWith("...", skip(from))) ? undefined : args;
  };
  /** The text of an expression: its literals, also joined by `+`, in a template or a list, and UNKNOWN_OPERAND for what the scan does not read. */
  const textOf = (span: Span, depth = 0): string => {
    if (depth > MAX_TEXT_DEPTH) return UNKNOWN_OPERAND;
    const [from, to] = trim(span);
    if (from >= to) return "";
    const word = wordFrom.get(from);
    if (word?.text === "void") return "";
    if (word?.end === to) return NO_VALUE.has(word.text) ? "" : UNKNOWN_OPERAND;
    const literal = literalAt.get(from);
    if (literal?.end === to) {
      if ("value" in literal) return literal.value;
      return literal.quasis.map((quasi, i) => (i === 0 ? quasi : textOf([literal.holes[i - 1]!.start, literal.holes[i - 1]!.end], depth + 1) + quasi)).join("");
    }
    // A list as text: its items, joined by commas.
    if (m[from] === "[" && closeOf.get(from) === to - 1)
      return split([from + 1, to - 1], ",")!
        .map((item) => textOf(item, depth + 1))
        .join(",");
    // The last item of `(a, b)` is its value.
    const items = split([from, to], ",")!;
    if (items.length > 1) return textOf(items[items.length - 1]!, depth + 1);
    // So is what an assignment gives.
    if (word && scan.assignedAt(skip(word.end))) return textOf([skip(word.end) + 1, to], depth + 1);
    const operands = split([from, to], "+", /[?:|&=<>!~^%*/-]/);
    if (!operands || operands.length === 1 || operands.some(([a, b]) => skip(a) >= b)) return UNKNOWN_OPERAND;
    return operands.map((operand) => textOf(operand, depth + 1)).join("");
  };
  const isEncodedWindow = (query: Span | undefined): boolean => query !== undefined && namesWindow(textOf(query));
  /** The arguments of a condition are a window: an encoded one, or the field, an operator that is a lower bound and a value. */
  const isWindow = (args: Span[] | undefined, encoded: boolean): boolean => {
    if (args?.length === 1) return encoded && isEncodedWindow(args[0]);
    if (args?.length !== 3) return false;
    return textOf(args[0]!) === WINDOW_FIELD && boundsRows(textOf(args[1]!)) && textOf(args[2]!).trim() !== "";
  };
  /** The call a literal stands in as the first argument: what it calls, where that starts and the call's `(`. */
  const callOf = ([start, end]: Span): { name: string; made: boolean; start: number; paren: number } | undefined => {
    const paren = lastChar[start]!;
    if (m[paren] !== "(" || !closeOf.has(paren) || !",)".includes(m[skip(end)] ?? " ")) return undefined;
    const names: string[] = [];
    let at = lastChar[paren]!;
    let first = paren;
    // `A4S['table'](…)`: the helper by a key in brackets, where it may be any name (FIX-224).
    const open = options.helper !== undefined && m[at] === "]" ? openOf.get(at) : undefined;
    const key = open === undefined ? undefined : literalAt.get(skip(open + 1));
    if (open !== undefined && key && literalText(key) === "table" && skip(key.end) === at) {
      names.push("table");
      at = lastChar[open]!;
      if (!wordTo.has(at + 1)) return undefined;
    }
    for (let word = wordTo.get(at + 1); word && names.length < 4; word = wordTo.get(at + 1)) {
      names.unshift(word.text);
      first = word.start;
      at = lastChar[word.start]!;
      if (m[at] !== ".") break;
      at = lastChar[at]!;
    }
    if (names.length === 0 || m[at] === ".") return undefined;
    const made = wordBefore(first) === "new";
    return { name: stripGlobal(names.join(".")), made, start: made ? wordTo.get(lastChar[first]! + 1)!.start : first, paren };
  };
  /** The word a value is assigned to, when the value that starts at `start` is all of it that stands there. */
  const assignedTo = (start: number): Word | undefined => {
    const at = lastChar[start]!;
    if (m[at] !== "=" || !scan.assignedAt(at)) return undefined;
    const word = wordTo.get(lastChar[at]! + 1);
    return word && !isMember(word) ? word : undefined;
  };
  /** The variable a name is a use of; undefined for a parameter in its function's head, also one with a default value. */
  const variableOf = (word: Word): Variable | undefined => variables.get(keyOf(word));
  const isWritten = (use: Use): boolean => {
    const before = lastChar[use.start]!;
    return WRITTEN_AFTER.test(m.slice(skip(use.end), skip(use.end) + 12)) || ((m[before] === "+" || m[before] === "-") && m[before - 1] === m[before]);
  };
  /** `var v;`, or `var v,`: no value is given. */
  const isDeclaration = (use: Use): boolean => wordBefore(use.start) === "var" && !isWritten(use);
  /** The `[` and `{` of patterns that are assigned or looped over, which may write the names in them. */
  const patterns = new Set<number>();
  for (const [open, within] of outer) {
    if (m[open] === "(") continue;
    const before = lastChar[open]!;
    const name = wordTo.get(before + 1)?.text;
    const isKey = m[open] === "[" && (name ? !DECLARES.has(name) && !OPERATORS.has(name) && !STARTS.has(name) : ")]".includes(m[before] ?? " "));
    const after = skip((closeOf.get(open) ?? n) + 1);
    const loop = wordFrom.get(after)?.text;
    if (patterns.has(within) || (!isKey && (scan.assignedAt(after) || loop === "in" || loop === "of"))) patterns.add(open);
  }
  const writeCounts = new Map<Variable, number>();
  /** The assignment is the variable's only write, and the text shows each use of it. */
  const isOnlyWrite = (variable: Variable | undefined): variable is Variable => {
    if (!variable) return false;
    if (!writeCounts.has(variable)) writeCounts.set(variable, variable.uses.filter((use) => isWritten(use) || patterns.has(around.get(use.start)!)).length);
    // What stands below a bracket that does not close belongs to no block the scan can tell.
    return variable.own && writeCounts.get(variable) === 1 && variable.uses[variable.uses.length - 1]!.start < scan.unclosed;
  };
  let handed: boolean | undefined;
  /** Code that gets a record may add an alternative to its conditions: the script has a text of one, an encoded query the scan cannot read, or the name of a condition's method in a string. */
  const handsAlternative = (): boolean =>
    (handed ??=
      texts.some((text) => text !== "" && (mayAddAlternative(text) || CONDITIONS.has(text))) ||
      words.some((word) => {
        if (!isMember(word) || !CONDITIONS.has(word.text)) return false;
        const args = argumentsAt(skip(word.end));
        return !args || ((word.text === "addEncodedQuery" || args.length === 1) && mayAddAlternative(textOf(args[0] ?? [n, n])));
      }));

  /** A condition call on a record: its arguments' window, and where the statement it is ends. */
  const conditionAt = (use: Use): { window: boolean; safe: boolean; end: number } | undefined => {
    const member = scan.memberAfter(use.end);
    if (!member || member.name === undefined || !CONDITIONS.has(member.name)) return undefined;
    const paren = skip(member.end);
    if (m[paren] !== "(") return { window: false, safe: false, end: n };
    const args = argumentsAt(paren);
    const encoded = member.name === "addEncodedQuery" || args?.length === 1;
    const safe = args !== undefined && (!encoded || (args.length === 1 && (isEncodedWindow(args[0]) || !mayAddAlternative(textOf(args[0]!)))));
    let window = isWindow(args, encoded) && (member.name === "addQuery" || args?.length === 1);
    let end = (closeOf.get(paren) ?? n) + 1;
    // `.addOrCondition(…)` on the window gives an alternative, which must be one too.
    for (let next = scan.memberAfter(end); next; next = scan.memberAfter(end)) {
      const or = skip(next.end);
      if (next.name !== "addOrCondition" || m[or] !== "(") return { window: false, safe, end };
      window &&= isWindow(argumentsAt(or), false);
      end = (closeOf.get(or) ?? n) + 1;
    }
    return { window, safe, end };
  };
  /** The statement that starts with `use` runs whenever the block around it runs to that place. */
  const isOwnStatement = (use: Use): boolean => {
    if (!scan.starts(use.start) || STARTS.has(wordBefore(use.start) ?? "")) return false;
    const before = lastChar[use.start]!;
    const head = m[before] === ")" ? openOf.get(before) : undefined;
    return head === undefined || !HEADS.has(wordBefore(head) ?? "");
  };
  /** A block of plain statements, or the script itself: what stands in it runs in the order of the text. */
  const isStraight = (block: number): boolean => block < 0 || (m[block] === "{" && !switches.has(block));

  /** Each query of the record that `made` gives to the variable `name` has a window. */
  const isRecordWindowed = (name: Word, end: number): boolean => {
    const variable = variableOf(name);
    if (!isOnlyWrite(variable) || !(scan.ends(end) || m[skip(end)] === ",")) return false;
    // The variable belongs to one run of the function that makes the record.
    const fn = inFunction(name);
    if (fn !== ownerOf(name)) return false;
    const windows: Array<{ end: number; close: number }> = [];
    let [first, last] = [n, -1];
    for (const use of variable.uses) {
      if (use === name || isDeclaration(use)) continue;
      const condition = conditionAt(use);
      if (condition) {
        if (!condition.safe) return false;
        const block = around.get(use.start)!;
        if (condition.window && use.start > name.start && isStraight(block) && isOwnStatement(use))
          windows.push({ end: condition.end, close: block < 0 ? n : closeOf.get(block)! });
        continue;
      }
      const member = scan.memberAfter(use.end);
      if (member?.name !== undefined && !QUERIES.has(member.name)) continue;
      // An alternative to a condition the scan does not see; handed on, the record may get one to the window there.
      if (inFunction(use) !== fn || (member ? member.name === "addOrCondition" : handsAlternative())) return false;
      first = Math.min(first, use.start);
      last = Math.max(last, use.start);
    }
    return windows.some(({ end, close }) => first >= end && last < close);
  };

  // orWhere(), orWhereNull() and orWhereNotNull().
  const orWhere = words.some((word) => word.text.startsWith("orWhere")) || texts.some((text) => text.includes("orWhere"));
  /** What the members chained from `end` do: a window before any read, or a query without one that goes on. */
  const chainFrom = (end: number, windowed: boolean): "windowed" | "open" | "unknown" => {
    let window = windowed;
    let at = end;
    for (let member = scan.memberAfter(at); member; member = scan.memberAfter(at)) {
      const paren = skip(member.end);
      if (member.name === undefined || m[paren] !== "(") return "unknown";
      if (READS.has(member.name)) return window ? "windowed" : "unknown";
      if (member.name === "where") window ||= isWindow(argumentsAt(paren), false);
      at = (closeOf.get(paren) ?? n) + 1;
    }
    return window ? "windowed" : "open";
  };
  /** Each read of a GlideQuery that a call gives has a window; its variable's uses may add it. */
  const isQueryWindowed = (start: number, end: number, windowed: boolean): boolean => {
    // An alternative to a where() is not told from one to the window.
    if (orWhere) return false;
    const chain = chainFrom(end, windowed);
    if (chain !== "open") return chain === "windowed";
    const name = assignedTo(start);
    const variable = name && variableOf(name);
    if (!isOnlyWrite(variable)) return false;
    return variable.uses.every((use) => use === name || isDeclaration(use) || chainFrom(use.end, false) === "windowed");
  };

  /** A call of the helper through an alias (`api.table`), a key or a destructuring (`table`), which fallback.ts tells (FIX-224). */
  const helperForm = (name: string): boolean => options.helper?.(name) === true;
  /** The call that takes the name at `span` queries its table only with a window; undefined when it is no call that names a table. */
  const isCallWindowed = (span: Span): boolean | undefined => {
    const call = callOf(span);
    if (!call) return undefined;
    const end = closeOf.get(call.paren)! + 1;
    if ((call.made && RECORDS.has(call.name)) || call.name === "A4S.table" || (helperForm(call.name) && !call.made)) {
      const name = assignedTo(call.start);
      return name !== undefined && isRecordWindowed(name, end);
    }
    if (call.name === "A4S.count") return isEncodedWindow(argumentsAt(call.paren)?.[1]);
    if (call.made && call.name === "GlideQuery") return isQueryWindowed(call.start, end, false);
    if (call.name === "GlideQuery.parse") return isQueryWindowed(call.start, end, isEncodedWindow(argumentsAt(call.paren)?.[1]));
    return undefined;
  };

  return ({ start, end }) => {
    const call = isCallWindowed([start, end]);
    if (call !== undefined) return call;
    // `var table = 'syslog';`
    const name = assignedTo(start);
    const variable = name && (scan.ends(end) || m[skip(end)] === ",") ? variableOf(name) : undefined;
    if (!isOnlyWrite(variable)) return false;
    return variable.uses.every((use) => use === name || isDeclaration(use) || isCallWindowed([use.start, use.end]) === true);
  };
}

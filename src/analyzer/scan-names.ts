// What the table arguments of a script that does not parse may spell (FIX-065). Pure: no I/O.
//
// The text scan (fallback.ts) judges such a script from its masked text. This reader takes each
// table argument there as a name in parts (spelled.ts), as rules/never.ts takes one from the AST:
// literals, templates and `+` joined, the branches of `?:`, `||`, `&&` and `??` as a choice, and a
// variable as the choice of all its values, itself among them when it grows. Variables of one name
// are one variable. It may hold text given elsewhere too when it stands in a `with` block, or
// outside the blocks that declare it without a statement that gives it a value before any use.
//
// It fails closed in two ways. What is computed (a call, a member, a number, a parameter) is
// unknown: any text. What the reader cannot place (an unmatched bracket, nesting past
// MAX_NESTING, a variable written under an escaped name) is unread: it counts as listed. Every
// table below is filled in one pass, and each value is read once, up to the next assignment.

import type { MaskedSource } from "./fallback.js";
import { UNKNOWN_NAME, UNREAD_NAME, textName, type SpelledName } from "./spelled.js";

/** Expressions inside one another read at most; a deeper one is unread. */
const MAX_NESTING = 200;

const ID = "[\\p{ID_Start}$_][\\p{ID_Continue}$\\u200c\\u200d]*";
const NOT_IN_WORD = "(?<![\\p{ID_Continue}$\\u200c\\u200d.])";
/** An assignment's operator: `=` or a compound one, not `==` or `=>`. */
const ASSIGNS = "(\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])";
const ASSIGNS_AT = new RegExp(ASSIGNS, "y");
/** `t = …` and `t += …`: the name is in group 1, the operator in group 2. */
const WRITE = new RegExp(`${NOT_IN_WORD}(${ID})\\s*${ASSIGNS}`, "gu");
/** `(t) = …`: the operator is in group 1. */
const WRITE_IN_PARENTHESES = new RegExp(`\\)\\s*${ASSIGNS}`, "gu");
/** A declaration, up to its first name or pattern; its word is in group 1. */
const DECLARATION = new RegExp(`${NOT_IN_WORD}(var|let|const)(?:\\s+(?=${ID})|\\s*(?=[[{]))`, "gu");
const WITH = new RegExp(`${NOT_IN_WORD}with\\s*(?=\\()`, "gu");
const COUNTED = new RegExp(`(?:\\+\\+|--)\\s*(${ID})|${NOT_IN_WORD}(${ID})\\s*(?:\\+\\+|--)`, "gu");
const LOOPED = new RegExp(`${NOT_IN_WORD}for\\s*(?:each\\s*|await\\s*)?\\(\\s*(?:(?:var|let|const)\\s+)?(${ID})\\s+(?:in|of)(?![\\p{ID_Continue}$])`, "gu");
const ARROW_PARAMETER = new RegExp(`${NOT_IN_WORD}(${ID})\\s*=>`, "gu");
const WORD_AT = /[\p{ID_Continue}$‌‍]+/uy;
const WORDS = new RegExp(ID, "gu");
/** Words before `(…) {` that take no parameters. */
const STATEMENTS: ReadonlySet<string> = new Set(["if", "for", "while", "switch", "with"]);
/** Words a pattern may follow without a space (`var{t}=o`), where a name makes the bracket a member. */
const BEFORE_PATTERN: ReadonlySet<string> = new Set([
  "var",
  "let",
  "const",
  "of",
  "in",
  "return",
  "else",
  "do",
  "case",
  "default",
  "throw",
  "yield",
  "await",
  "void",
  "typeof",
  "delete",
  "instanceof",
]);
/** Words that need an operand after them: no line break ends an expression there. */
const OPERATOR_WORDS: ReadonlySet<string> = new Set(["in", "instanceof", "typeof", "void", "delete", "new"]);
const BINARY_WORD_AT = /(?:in|instanceof)(?![\p{ID_Continue}$])/uy;
/** Words that start an operand and are never a variable. */
const UNARY: ReadonlySet<string> = new Set(["new", "typeof", "void", "delete"]);
const LOGICAL: ReadonlySet<string> = new Set(["&&", "||", "??"]);

const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);
const isBreak = (c: string): boolean => c === "\n" || c === "\r" || c === " " || c === " ";
const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\w$\\\u0080-￿]/.test(c) && !isSpace(c);
const joinOf = (parts: SpelledName[]): SpelledName => (parts.length === 1 ? parts[0]! : { kind: "join", parts });
const choiceOf = (of: SpelledName[]): SpelledName => (of.length === 1 ? of[0]! : { kind: "choice", of });

interface Read {
  name: SpelledName;
  /** Offset just past what was read. */
  end: number;
  /** A variable alone, also in parentheses. */
  variable?: boolean;
}

/** A value the caller reads itself where it starts (FIX-152: a decoder's or a character-code call), with where it ends. */
export type ScannedFold = (offset: number) => { name: SpelledName; end: number } | undefined;

/**
 * The names the expressions at the offsets `starts` of a masked script may spell; `fold` reads the
 * operands it knows (the never check's table reading passes none).
 */
export function scannedNames({ text: m, strings, templates }: MaskedSource, starts: readonly number[], fold?: ScannedFold): SpelledName[] {
  if (starts.length === 0) return [];
  const n = m.length;
  const literalEnd = new Map([...strings, ...templates].map((literal) => [literal.start, Math.min(literal.end, n)]));
  const stringAt = new Map(strings.map((s) => [s.start, s]));
  const templateAt = new Map(templates.map((t) => [t.start, t]));
  const wordAt = (k: number): string | undefined => {
    WORD_AT.lastIndex = k;
    return WORD_AT.exec(m)?.[0];
  };

  // The next character that is no space, and the one before, for each offset.
  const nextChar = new Int32Array(n + 1).fill(n);
  const lastChar = new Int32Array(n + 1).fill(-1);
  for (let at = 0; at < n; at++) lastChar[at + 1] = isSpace(m[at]) ? lastChar[at]! : at;
  for (let at = n - 1; at >= 0; at--) nextChar[at] = isSpace(m[at]) ? nextChar[at + 1]! : at;
  const skip = (k: number): number => nextChar[Math.min(k, n)]!;
  /** The word that ends at `k`, cut to its last 17 characters; none for a member (`.in`). */
  const wordEndingAt = (k: number): string => {
    let start = k + 1;
    while (start > 0 && k - start < 16 && isWordChar(m[start - 1])) start--;
    return m[start - 1] === "." ? "" : m.slice(start, k + 1);
  };
  /** `?.`, and not the `?` of `a ?.5 : b`. */
  const optionalAt = (k: number): boolean => m[k] === "?" && m[k + 1] === "." && !/\d/.test(m[k + 2] ?? "");
  // For each `+` or `-`, whether it stands second in its pair: `a+++b` is `a++ + b`.
  const second = new Uint8Array(n + 1);
  for (let at = 1; at < n; at++) if ((m[at] === "+" || m[at] === "-") && m[at - 1] === m[at] && !second[at - 1]) second[at] = 1;
  /** `++` or `--` starts at `k`. */
  const countsAt = (k: number): boolean => second[k + 1] === 1 && !second[k];

  /** The `(` at `k` opens the head of a statement (`if (`, `for each (`). */
  function headAt(k: number): boolean {
    const last = lastChar[k]!;
    const word = wordEndingAt(last);
    if (word === "each" || word === "await") return wordEndingAt(lastChar[last - word.length + 1]!) === "for";
    return STATEMENTS.has(word);
  }
  /** The `(` at `k` holds the parameters of a `function`, named or not. */
  function takesParameters(k: number): boolean {
    const last = lastChar[k]!;
    if (wordEndingAt(last) === "function" || m[last] === "*") return true;
    let start = last + 1;
    while (start > 0 && isWordChar(m[start - 1])) start--;
    const before = lastChar[start]!;
    return m[before] === "*" || wordEndingAt(before) === "function";
  }
  /** The bracket at `k` opens the body of a function, or a class's `static` block. */
  function opensBody(k: number): boolean {
    const last = lastChar[k]!;
    if (m[k] !== "{" || last < 1) return false;
    if (m[last] !== ")") return (m[last] === ">" && m[last - 1] === "=") || wordEndingAt(last) === "static";
    const head = openOf[last]!;
    return head >= 0 && !headAt(head) && wordEndingAt(lastChar[head]!) !== "catch";
  }

  // The matching bracket of each bracket; the text's end (or -1) when there is none.
  const closeOf = new Int32Array(n + 1).fill(n);
  const openOf = new Int32Array(n).fill(-1);
  // The innermost bracket open at each offset, and the innermost one that opens a function's body.
  const within = new Int32Array(n + 1).fill(-1);
  const bodyOf = new Int32Array(n + 1).fill(-1);
  const body = new Uint8Array(n);
  const open: number[] = [];
  for (let at = 0; at < n; at++) {
    const c = m[at]!;
    const around = open[open.length - 1] ?? -1;
    within[at] = around;
    bodyOf[at] = around < 0 ? -1 : body[around] ? around : bodyOf[around]!;
    if (c === "(" || c === "[" || c === "{") {
      open.push(at);
      if (opensBody(at)) body[at] = 1;
    } else if ((c === ")" || c === "]" || c === "}") && open.length > 0) {
      const start = open.pop()!;
      closeOf[start] = at;
      openOf[at] = start;
    }
  }

  const endsOperand = (k: number): boolean => (isWordChar(m[k]) ? !OPERATOR_WORDS.has(wordEndingAt(k)) : k >= 0 && ")]}'\"`".includes(m[k]!));
  /** The `i++` or `i--` of an operand ends at `k`. */
  const postfixAt = (k: number): boolean => k > 0 && second[k] === 1 && endsOperand(lastChar[k - 1]!);
  /** True when the line break at `at` ends the expression: an operand ends before it and another token starts after it. */
  const breakEnds = (at: number): boolean => {
    const last = lastChar[at]!;
    const next = nextChar[at]!;
    const counted = postfixAt(last);
    if (!counted && !endsOperand(last)) return false;
    const after = m[next];
    if (countsAt(next)) return true;
    // Nothing can be called or read of `i++`, so a bracket after it starts a statement too.
    if (counted && "([`".includes(after ?? "(")) return true;
    if (!(isWordChar(after) || "{'\"!~".includes(after ?? "'")) || (after === "!" && m[next + 1] === "=")) return false;
    BINARY_WORD_AT.lastIndex = next;
    return !BINARY_WORD_AT.test(m);
  };

  /**
   * Where an operand read from each offset ends: at the next `+`, `,`, `;`, `?`, `:`, `|`, `&`, an
   * assignment's `=`, a closing bracket or a line break that ends the expression, outside brackets.
   */
  const operandEnd = new Int32Array(n + 1).fill(n);
  for (let at = n - 1; at >= 0; at--) {
    const c = m[at]!;
    const literal = literalEnd.get(at);
    if (literal !== undefined && literal > at) operandEnd[at] = operandEnd[literal]!;
    else if (c === "(" || c === "[" || c === "{") operandEnd[at] = operandEnd[Math.min(closeOf[at]! + 1, n)]!;
    else {
      const stops =
        ",;:|&)]}".includes(c) ||
        (c === "?" && !optionalAt(at)) ||
        (c === "+" && !second[at] && !countsAt(at) && m[at + 1] !== "=") ||
        (c === "=" && m[at + 1] !== "=" && m[at + 1] !== ">" && !"=!<>".includes(m[at - 1] ?? " ")) ||
        (isBreak(c) && breakEnds(at));
      operandEnd[at] = stops ? at : operandEnd[at + 1]!;
    }
  }

  // Every write of a variable: the values it is given or grows by, and the names something the
  // reader does not read may write.
  const writes = new Map<string, Array<{ from: number; at: number; operator: string | undefined }>>();
  const written = (name: string, match: RegExpExecArray, operator: string | undefined): void => {
    const sites = writes.get(name) ?? [];
    sites.push({ from: match.index, at: skip(match.index + match[0].length), operator });
    writes.set(name, sites);
  };
  for (const match of m.matchAll(WRITE)) written(match[1]!, match, match[2]);
  for (const match of m.matchAll(WRITE_IN_PARENTHESES)) {
    let close = match.index;
    let start = skip(openOf[close]! + 1);
    while (m[start] === "(" && closeOf[start] === lastChar[close]) {
      close = closeOf[start]!;
      start = skip(start + 1);
    }
    const name = wordAt(start);
    if (name !== undefined && skip(start + name.length) === close) written(name, match, match[1]);
  }
  // The names the script declares: the first of each declaration, and those after its commas.
  // Each with the block it is declared in: the function's body for `var`, else the innermost block.
  const declarations = new Map<string, Array<[from: number, to: number]>>();
  const passed = new Uint8Array(n + 1);
  for (const match of m.matchAll(DECLARATION)) {
    const names: string[] = [];
    let stop: number;
    for (let at = match.index + match[0].length; ;) {
      const name = wordAt(at);
      if (name !== undefined) names.push(name);
      stop = operandEnd[at]!;
      while (stop < n && "=+?:|&".includes(m[stop]!) && !passed[stop]) {
        passed[stop] = 1;
        stop = operandEnd[stop + 1]!;
      }
      if (m[stop] !== "," || passed[stop]) break;
      passed[stop] = 1;
      at = skip(stop + 1);
    }
    const around = within[match.index]!;
    const head = m[around] === "(";
    const block = match[1] === "var" ? bodyOf[match.index]! : around;
    let to = block < 0 ? n : closeOf[block]!;
    // A `let` in the head of a loop is known in its body too.
    if (head && block === around && m[skip(to + 1)] === "{") to = closeOf[skip(to + 1)]!;
    // After `for (var a in b, …` there are no more names.
    for (const name of head && m[stop] !== ";" ? names.slice(0, 1) : names) {
      const blocks = declarations.get(name) ?? [];
      blocks.push([block, to]);
      declarations.set(name, blocks);
    }
  }
  // Where each name stands, members (`o.t`) and keys (`{ t: 1 }`) aside.
  const uses = new Map<string, number[]>();
  for (const match of m.matchAll(WORDS)) {
    const last = lastChar[match.index]!;
    if (m[last] === "." && m[last - 1] !== ".") continue;
    if ((m[last] === "{" || m[last] === ",") && m[skip(match.index + match[0].length)] === ":") continue;
    const places = uses.get(match[0]);
    if (places) places.push(match.index);
    else uses.set(match[0], [match.index]);
  }
  /** Every use of the name is inside a block that declares it. */
  const declared = (name: string): boolean => {
    const blocks = [...(declarations.get(name) ?? [])].sort((a, b) => a[0] - b[0]);
    let next = 0;
    let to = -1;
    const places = uses.get(name) ?? [];
    if (places.length === 0) return false;
    return places.every((at) => {
      while (next < blocks.length && blocks[next]![0] <= at) to = Math.max(to, blocks[next++]![1]);
      return at <= to;
    });
  };
  /** The assignment at `from`, whose value ends at `end`, is a statement right in a function's body or the script's, before any other use of the name. */
  const startsAt = (name: string, from: number, end: number): boolean => {
    const places = uses.get(name);
    if (!places) return false;
    const body = within[from]!;
    if (places[0] !== from || (places[1] ?? n) < end || body !== bodyOf[from] || (body >= 0 && places[places.length - 1]! > closeOf[body]!)) return false;
    const last = lastChar[from]!;
    if (last === body || ";}".includes(m[last]!)) return true;
    // Else the line before must end there, and be no head the assignment is the body of.
    if (!/[\n\r\u2028\u2029]/.test(m.slice(last + 1, from))) return false;
    if (m[last] === ")") return openOf[last]! >= 0 && !headAt(openOf[last]!) && !takesParameters(openOf[last]!);
    return postfixAt(last) || (endsOperand(last) && !["else", "do"].includes(wordEndingAt(last)));
  };
  // The names inside `with` blocks: any of them may be a member of the block's object.
  const inWith = new Set<string>();
  let withEnd = 0;
  for (const match of m.matchAll(WITH)) {
    const body = skip(closeOf[match.index + match[0].length]! + 1);
    // Without braces its end is not looked for: up to the end of the block around it.
    const around = within[match.index]!;
    const end = m[body] === "{" ? closeOf[body]! : around < 0 ? n : closeOf[around]!;
    if (end <= withEnd) continue;
    for (const name of m.slice(Math.max(match.index, withEnd), end).matchAll(WORDS)) inWith.add(name[0]);
    withEnd = end;
  }
  const otherwise = new Set<string>();
  for (const pattern of [COUNTED, LOOPED, ARROW_PARAMETER])
    for (const match of m.matchAll(pattern)) for (const name of match.slice(1)) if (name !== undefined) otherwise.add(name);
  // Parameters (`(…) {`, `(…) =>`), and the patterns before `=`, `in` and `of`: every name inside.
  /** The `[` or `{` at `k` reads a member of what stands right before it. */
  const memberAt = (k: number): boolean => {
    if (m[k - 1] === ")") return !(openOf[k - 1]! >= 0 && headAt(openOf[k - 1]!));
    return m[k - 1] === "]" || (isWordChar(m[k - 1]) && !BEFORE_PATTERN.has(wordEndingAt(k - 1)));
  };
  let covered = 0;
  for (let at = 0; at < n; at++) {
    const c = m[at];
    if (c !== "(" && c !== "[" && c !== "{") continue;
    const close = closeOf[at]!;
    const after = skip(close + 1);
    ASSIGNS_AT.lastIndex = after;
    const word = wordAt(after);
    const writesNames =
      c === "("
        ? (m[after] === "{" && !headAt(at)) || (m[after] === "=" && m[after + 1] === ">")
        : !memberAt(at) && (ASSIGNS_AT.test(m) || word === "in" || word === "of");
    if (!writesNames || close <= covered) continue;
    const from = Math.max(at, covered);
    for (const match of m.slice(from, close).matchAll(WORDS)) otherwise.add(match[0]);
    covered = close;
  }
  // An escape in a name (`\u0074 = …`) may write any variable under a name the reader does not match.
  const escapes = m.includes("\\u");

  const variables = new Map<string, SpelledName>();
  const todo: Array<() => void> = [];
  function variable(name: string): SpelledName {
    const known = variables.get(name);
    if (known) return known;
    const of: SpelledName[] = [];
    const made: SpelledName = { kind: "choice", of };
    variables.set(name, made);
    todo.push(() => {
      const sites = writes.get(name) ?? [];
      let started = false;
      for (const { from, at, operator } of sites) {
        if (operator === undefined || LOGICAL.has(operator)) {
          const { name: value, end } = expression(at);
          of.push(value);
          started ||= operator === undefined && startsAt(name, from, end);
        } else of.push(operator === "+" ? joinOf([made, expression(at).name]) : UNKNOWN_NAME);
      }
      const setElsewhere =
        inWith.has(name) ||
        !(started || declared(name) || (sites.length === 1 && !declarations.has(name) && of[0]!.kind === "text" && uses.get(name)?.[0] === sites[0]!.from));
      if (setElsewhere || otherwise.has(name) || sites.every((site) => site.operator === "+")) of.push(UNKNOWN_NAME);
      if (escapes) of.push(UNREAD_NAME);
    });
    return made;
  }

  /** A literal, a template, parentheses or a variable, without the members read of it. */
  function primary(k: number): Read {
    const folded = fold?.(k);
    if (folded) return { name: folded.name, end: Math.min(folded.end, n) };
    const literal = stringAt.get(k);
    if (literal) return { name: textName(literal.value), end: literal.end };
    const template = templateAt.get(k);
    if (template) {
      const parts = [textName(template.quasis[0] ?? "")];
      template.holes.forEach((hole, i) => {
        const inner = expression(skip(hole.start));
        parts.push(skip(inner.end) >= hole.end ? inner.name : UNREAD_NAME, textName(template.quasis[i + 1] ?? ""));
      });
      return { name: joinOf(parts), end: template.end };
    }
    if (m[k] === "(") {
      const end = Math.min(closeOf[k]! + 1, n);
      for (let at = k; ;) {
        const inner = expression(skip(at + 1));
        const next = skip(inner.end);
        // `(a, b)` is its last expression; `(t += s)` is what the variable may hold.
        if (m[next] === "," && next < end) at = next;
        else if (next === closeOf[k]) return { name: inner.name, end, variable: inner.variable === true };
        else return { name: inner.variable ? inner.name : UNREAD_NAME, end };
      }
    }
    if (m[k] === "\\") return { name: UNREAD_NAME, end: operandEnd[k]! };
    const word = wordAt(k);
    if (word === undefined) return { name: UNKNOWN_NAME, end: operandEnd[Math.min(k, n)]! };
    const end = k + word.length;
    if (UNARY.has(word)) return { name: UNKNOWN_NAME, end: operandEnd[skip(end)]! };
    return /^\d/.test(word) ? { name: UNKNOWN_NAME, end } : { name: variable(word), end, variable: true };
  }

  /** An operand: a primary, or a value computed from one (`'a'.concat(b)`, `f(x)`, `t[0]`). */
  function operand(k: number): Read {
    const read = primary(k);
    const next = skip(read.end);
    const member = ".([`".includes(m[next] ?? " ") || optionalAt(next);
    if (!member || operandEnd[Math.min(read.end, n)]! < next) return read;
    return { name: read.variable ? UNKNOWN_NAME : choiceOf([read.name, UNKNOWN_NAME]), end: operandEnd[next]! };
  }

  /** Operands joined by `+`; any other operator makes them unknown besides. Ends before `?`, `||`, `&&`, `??` or the expression's end. */
  function sum(k: number): Read {
    let parts: SpelledName[] = [];
    let computed = false;
    for (let at = k; ;) {
      const read = operand(at);
      parts.push(read.name);
      let end = read.end;
      for (;;) {
        const next = skip(end);
        if (next >= n || ",;:)]}".includes(m[next]!) || operandEnd[Math.min(end, n)]! < next) {
          return { name: joinOf(parts), end, variable: parts.length === 1 && read.variable === true };
        }
        const pair = m.slice(next, next + 2);
        if (countsAt(next)) {
          parts[parts.length - 1] = UNKNOWN_NAME;
          end = next + 2;
          continue;
        }
        if (pair === "=>") return { name: UNKNOWN_NAME, end: expression(skip(next + 2)).end };
        if (pair[0] === "+" && pair[1] !== "+" && pair[1] !== "=") {
          at = skip(next + 1);
          break;
        }
        ASSIGNS_AT.lastIndex = next;
        const assignment = ASSIGNS_AT.exec(m);
        if (assignment) {
          // Only one operand can be a target: the reader ran past the end of what stands before it.
          if (parts.length > 1 || computed) return { name: UNREAD_NAME, end };
          // A variable holds what it is assigned; the value of any other target is read on.
          if (read.variable) return { name: read.name, end, variable: true };
          const value = expression(skip(next + assignment[0].length));
          if (assignment[1] === undefined) return value;
          return { name: assignment[1] === "+" ? joinOf([UNKNOWN_NAME, value.name]) : choiceOf([UNKNOWN_NAME, value.name]), end: value.end };
        }
        if (pair[0] === "?" || LOGICAL.has(pair)) return { name: joinOf(parts), end };
        parts = [choiceOf([joinOf(parts), UNKNOWN_NAME])];
        computed = true;
        end = operandEnd[Math.min(next + 1, n)]!;
      }
    }
  }

  let nesting = 0;
  /** The expression at `k`. */
  function expression(k: number): Read {
    if (nesting >= MAX_NESTING) return { name: UNREAD_NAME, end: k };
    nesting++;
    try {
      const branches: SpelledName[] = [];
      let read = sum(k);
      let values = [read.name];
      for (;;) {
        const next = skip(read.end);
        const pair = operandEnd[Math.min(read.end, n)]! < next ? "" : m.slice(next, next + 2);
        if (LOGICAL.has(pair)) {
          read = sum(skip(next + 2));
          values.push(read.name);
        } else if (pair[0] === "?") {
          const consequent = expression(skip(next + 1));
          const colon = skip(consequent.end);
          branches.push(consequent.name);
          if (m[colon] !== ":") return { name: choiceOf([...branches, UNREAD_NAME]), end: colon };
          read = sum(skip(colon + 1));
          values = [read.name];
        } else {
          const variable = branches.length === 0 && values.length === 1 && read.variable === true;
          return { name: choiceOf([...branches, ...values]), end: read.end, variable };
        }
      }
    } finally {
      nesting--;
    }
  }

  const names = starts.map((at) => expression(at).name);
  while (todo.length > 0) todo.pop()!();
  return names;
}

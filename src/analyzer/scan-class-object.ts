// Where a class and its objects go in a script that does not parse (FIX-114). Pure: no I/O.
//
// The text scan (fallback.ts) types a receiver by `new Class(…)` in front of the member, and by a
// plain variable given such a value. A call matcher of the never list that takes every method of a
// class needs more than that: through an alias, a helper's parameter or a `with`, the scan sees a
// method's name on a value it cannot type, and no name tells it the class. So the scan asks this
// module for the places where the class, or a variable that holds an object of it, is used in any
// way not listed here, and counts each as a call of any method (fail closed).
//
// The listed uses: a member read by `.` where the scan's own typing gives the class (the caller's
// `receiverIs`), `new Class(…)` as the whole value of a plain variable the scan types (the
// caller's `holds`) in a statement or a declaration, `typeof Class`, `x instanceof Class`, and, of
// such a variable, an assignment to it, its declaration, a comparison, `!`, `&&` after it,
// `typeof` and `if (v)` or `while (v)`.
//
// What it does not see: the class or the variable reached without its name standing in the text as a
// word, as one string or as literals joined by `+`: a name built at run time, or a walk over the
// members of the object that holds it.

import type { MaskedSource } from "./fallback.js";

const WORD = /(?:[\p{ID_Continue}$\u200c\u200d]|\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\}))+/gu;
const WORD_AT = new RegExp(WORD.source, "uy");
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const DECLARES: ReadonlySet<string> = new Set(["var", "let", "const"]);
/** Words before the class or a variable that hand no object on. */
const TESTS: ReadonlySet<string> = new Set(["typeof", "instanceof"]);
/** Words a statement may stand right after. */
const STARTS: ReadonlySet<string> = new Set([...DECLARES, "else", "do"]);
/** Words a block may stand right after. */
const BEFORE_BLOCK: ReadonlySet<string> = new Set(["else", "do", "try", "finally", "catch"]);
/** Words that go on with the expression before them, on the next line too. */
const GOES_ON: ReadonlySet<string> = new Set(["in", "instanceof"]);
/** Words that end a declaration without a `;` before them, or take a value: a comma after one separates no declared names. */
const ENDS_DECLARATION: ReadonlySet<string> = new Set(
  "return throw case default yield await if for while do else switch with try catch finally break continue function class new typeof void delete in of".split(
    " ",
  ),
);
/** The words of {@link ENDS_DECLARATION} an initializer may hold (`var a = new B(), c`, `var f = function () {}, g`). */
const IN_INITIALIZER: ReadonlySet<string> = new Set(["function", "class", "new", "typeof", "void", "delete", "in", "of"]);
/** The heads in parentheses a statement may stand right after. */
const STATEMENT_HEADS: ReadonlySet<string> = new Set(["if", "for", "while"]);
const FOR: ReadonlySet<string> = new Set(["for"]);
const CONDITION_HEADS: ReadonlySet<string> = new Set(["if", "while"]);
/** The heads in parentheses of a block that is no function's body. */
const BLOCK_HEADS: ReadonlySet<string> = new Set([...STATEMENT_HEADS, "with", "switch", "catch"]);
/** Words before `(…)`, or before the name in front of it, after which a `{` may open an object or a class. */
const NO_BODY: ReadonlySet<string> = new Set(["let", "extends", "new"]);

export interface ClassObjectScan {
  /** The text as the scan masks it. */
  readonly masked: MaskedSource;
  /** The class, lower case, as the never list names it. */
  readonly cls: string;
  /** The values of string literals joined by `+`. */
  readonly joined: readonly string[];
  /** Decodes the escapes of an identifier. */
  readonly decode: (raw: string) => string;
  /** Whether the scan types the receiver of the member whose `.` (or `?.`) stands at an offset as the class. */
  readonly receiverIs: (dot: number) => boolean;
  /** Whether the scan types a variable as one that may hold an object of the class. */
  readonly holds: (variable: string) => boolean;
}

/** The offsets where the class or an object of it is used in a way this module does not list, in source order. */
export function unfollowedClass({ masked, cls, joined, decode, receiverIs, holds }: ClassObjectScan): number[] {
  const { text: m, strings, templates } = masked;
  const skip = (k: number): number => {
    while (k < m.length && /\s/.test(m[k]!)) k++;
    return k;
  };
  const back = (k: number): number => {
    while (k >= 0 && /\s/.test(m[k]!)) k--;
    return k;
  };
  const isClass = (text: string): boolean => text.trim().toLowerCase() === cls;

  // One pass: each word with the bracket it stands directly in and whether a comma there separates
  // the names of a declaration, and the pairs of brackets.
  interface Word {
    readonly name: string;
    readonly start: number;
    readonly end: number;
    readonly open: number | undefined;
    readonly declaring: boolean;
  }
  const words: Word[] = [];
  /** The index of the word whose last character stands at an offset. */
  const wordEnding = new Map<number, number>();
  /** The bracket a bracket stands directly in. */
  const outerOf = new Map<number, number | undefined>();
  const closeOf = new Map<number, number>();
  const openOf = new Map<number, number>();
  const levels: Array<{ open: number | undefined; declaring: boolean }> = [{ open: undefined, declaring: false }];
  let read = 0;
  const readTo = (end: number): void => {
    for (; read < end; read++) {
      const c = m[read]!;
      if (c === "(" || c === "[" || c === "{") {
        outerOf.set(read, levels[levels.length - 1]!.open);
        levels.push({ open: read, declaring: false });
      } else if (c === ";") levels[levels.length - 1]!.declaring = false;
      else if ((c === ")" || c === "]" || c === "}") && levels.length > 1) {
        const open = levels.pop()!.open!;
        closeOf.set(open, read);
        openOf.set(read, open);
      }
    }
  };
  /** The word that ends right before offset `k`, with nothing but space between them. */
  const wordTo = (k: number): string | undefined => {
    const i = wordEnding.get(back(k - 1));
    return i === undefined ? undefined : words[i]!.name;
  };
  const wordBefore = (i: number): string | undefined => wordTo(words[i]!.start);
  const isMember = (i: number): boolean => {
    const before = back(words[i]!.start - 1);
    return m[before] === "." && m[before - 1] !== ".";
  };
  /** Whether the word that ends right before offset `k` is one of `names`, and no member's name. */
  const isKeywordTo = (k: number, names: ReadonlySet<string>): boolean => {
    const i = wordEnding.get(back(k - 1));
    return i !== undefined && names.has(words[i]!.name) && !isMember(i);
  };
  /** Whether the `(` at offset `paren` opens the head of one of `names`; `each` counts only as `for each`. */
  const isHead = (paren: number, names: ReadonlySet<string>): boolean => {
    const i = wordEnding.get(back(paren - 1));
    if (i === undefined || isMember(i)) return false;
    return words[i]!.name === "each" ? names.has("for") && isKeywordTo(words[i]!.start, FOR) : names.has(words[i]!.name);
  };
  /** Whether the `{` after the `(…)` that opens at `paren` opens a block: a function's body, or, outside an expression, that of a head. */
  const isBodyOf = (paren: number, isInExpression: boolean): boolean => {
    if (isHead(paren, BLOCK_HEADS)) return !isInExpression;
    const i = wordEnding.get(back(paren - 1));
    return i !== undefined && !isMember(i) && !NO_BODY.has(words[i]!.name) && !isKeywordTo(words[i]!.start, NO_BODY);
  };
  /** Whether what stands directly in the bracket `open` is a statement: the script's own level or a block, as far as its start shows one. */
  const inStatements = (open: number | undefined): boolean => {
    if (open === undefined) return true;
    if (m[open] !== "{") return false;
    const before = back(open - 1);
    if (m[before] === ">" && m[before - 1] === "=") return true;
    const outer = outerOf.get(open);
    const isInExpression = outer !== undefined && (m[outer] !== "{" || m[outer - 1] === "$");
    if (m[before] === ")") {
      const paren = openOf.get(before);
      return paren !== undefined && isBodyOf(paren, isInExpression);
    }
    return !isInExpression && (before < 0 || /[;{}]/.test(m[before]!) || isKeywordTo(open, BEFORE_BLOCK));
  };
  /** Whether `var`, `let` or `const` directly in the bracket `open`, with offset `next` after it, declares names: where a statement or a `for` head stands, before a name or a pattern. */
  const declares = (open: number | undefined, next: number): boolean => {
    WORD_AT.lastIndex = next;
    if (m[next] !== "{" && m[next] !== "[" && !WORD_AT.test(m)) return false;
    return inStatements(open) || (open !== undefined && m[open] === "(" && isHead(open, FOR));
  };

  for (const match of m.matchAll(WORD)) {
    readTo(match.index);
    const name = decode(match[0]);
    const level = levels[levels.length - 1]!;
    const isMemberName = m[back(match.index - 1)] === ".";
    if (DECLARES.has(name)) level.declaring = !isMemberName && declares(level.open, skip(match.index + match[0].length));
    else if (!isMemberName && ENDS_DECLARATION.has(name) && !IN_INITIALIZER.has(name)) level.declaring = false;
    wordEnding.set(match.index + match[0].length - 1, words.length);
    words.push({ name, start: match.index, end: match.index + match[0].length, open: level.open, declaring: level.declaring });
  }
  readTo(m.length);

  const isDot = (k: number): boolean => (m[k] === "." && m[k + 1] !== ".") || (m[k] === "?" && m[k + 1] === ".");
  /** The value that ends before offset `k` is indexed, called or a tag there. */
  const isTaken = (k: number): boolean => m[k] === "[" || m[k] === "(" || m[k] === "`";
  /** Whether an expression ends at offset `end` with its statement, its declaration or its line. */
  const endsStatement = (end: number): boolean => {
    const k = skip(end);
    if (k >= m.length || m[k] === ";" || m[k] === "," || m[k] === "}") return true;
    if (!LINE_BREAK.test(m.slice(end, k))) return false;
    WORD_AT.lastIndex = k;
    const next = WORD_AT.exec(m)?.[0];
    return next !== undefined && !GOES_ON.has(next);
  };
  /** Whether the assignment whose name is the word `i` stands as a statement or in a declaration, so that nothing takes its value. */
  const startsStatement = (i: number): boolean => {
    const { start, open, declaring } = words[i]!;
    const lead = back(start - 1);
    if (m[lead] === ",") return declaring;
    const before = wordBefore(i);
    if (before !== undefined && DECLARES.has(before)) return true;
    if (!inStatements(open)) return false;
    if (lead < 0 || /[;{}]/.test(m[lead]!)) return true;
    if (m[lead] === ")") {
      const paren = openOf.get(lead);
      return paren !== undefined && isHead(paren, STATEMENT_HEADS);
    }
    if (before !== undefined && STARTS.has(before)) return true;
    const isNewLine = LINE_BREAK.test(m.slice(lead + 1, start));
    return isNewLine && (before !== undefined ? !ENDS_DECLARATION.has(before) && !GOES_ON.has(before) : /[\]'"`]/.test(m[lead]!));
  };

  const out: number[] = [];
  // The class: where it is named, and the variables that hold an object of it.
  const held = new Set<string>();
  const classUse = (i: number): boolean => {
    const word = words[i]!;
    const after = skip(word.end);
    // `Class.method`, `Class.prototype.method`.
    if (isDot(after)) {
      const member = words[i + 1];
      if (member?.name !== "prototype") return receiverIs(after);
      const next = skip(member.end);
      return isDot(next) && receiverIs(next);
    }
    // `global.Class`, the one namespace the scan's typing leaves out of a name.
    let first = i;
    if (isMember(i)) {
      if (i === 0 || words[i - 1]!.name !== "global" || isMember(i - 1)) return false;
      first = i - 1;
    }
    const before = wordBefore(first);
    if (before !== "new") return TESTS.has(before ?? "") && !isTaken(after);
    const close = m[after] === "(" ? closeOf.get(after) : undefined;
    if (close === undefined) return false;
    const next = skip(close + 1);
    if (isDot(next)) return receiverIs(next);
    const equals = back(words[first - 1]!.start - 1);
    if (m[equals] !== "=" || first < 2) return false;
    const target = first - 2;
    if (back(equals - 1) !== words[target]!.end - 1 || isMember(target)) return false;
    if (!startsStatement(target) || !endsStatement(close + 1) || !holds(words[target]!.name)) return false;
    held.add(words[target]!.name);
    return true;
  };
  // The class's own name: a local may be named like it in another case (`glideUpdateManager2`).
  words.forEach((word, i) => {
    if (/^[A-Z]/.test(word.name) && isClass(word.name) && !classUse(i)) out.push(word.start);
  });
  // The class by a computed name (`global['Class']`, `global['Cl' + 'ass']`).
  for (const s of strings) if (isClass(s.value)) out.push(s.start);
  for (const t of templates) if (t.quasis.length === 1 && isClass(t.quasis[0]!)) out.push(t.start);
  if (joined.some(isClass)) out.push(0);
  if (held.size === 0) return out.sort((a, b) => a - b);

  // The variables: a name counts wherever it stands, also as a member or a key (the global object's
  // member of that name is the variable, and a pattern takes it by its key).
  const heldUse = (i: number): boolean => {
    const word = words[i]!;
    if (isMember(i)) return false;
    const after = skip(word.end);
    const next = m[after];
    if (isDot(after)) return receiverIs(after);
    if (isTaken(after)) return false;
    if ((next === "=" && m[after + 1] !== ">") || (next === "!" && m[after + 1] === "=") || (next === "&" && m[after + 1] === "&")) return true;
    const prior = back(word.start - 1);
    const before = wordBefore(i) ?? "";
    if (m[prior] === "!" || TESTS.has(before) || (m[prior] === "=" && (m[prior - 1] === "=" || m[prior - 1] === "!"))) return true;
    // A declaration: `var v;`, `var v, w;`, `var w = 1, v;`.
    if ((DECLARES.has(before) || (m[prior] === "," && word.declaring)) && endsStatement(word.end)) return true;
    // `if (v)`, `while (v)`.
    return m[prior] === "(" && next === ")" && isHead(prior, CONDITION_HEADS);
  };
  words.forEach((word, i) => {
    if (held.has(word.name) && !heldUse(i)) out.push(word.start);
  });
  for (const s of strings) if (held.has(s.value)) out.push(s.start);
  for (const t of templates) if (t.quasis.length === 1 && held.has(t.quasis[0]!)) out.push(t.start);
  for (const value of joined) if (held.has(value)) out.push(0);
  return out.sort((a, b) => a - b);
}

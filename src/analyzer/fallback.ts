// Fallback scanner for scripts acorn cannot parse, and the analyzer's fail-closed path
// (reviews/07 §5.4). Pure: no I/O.
//
// The scanner blanks comments and the contents of string, template and regex literals
// with spaces of equal length, keeping line breaks, so every offset, line and column of
// the masked text is the one of the user's file. It then matches the method and global
// names of the effect catalogue on the masked text and reports the same safety rule IDs
// as the AST rules, with `confidence: "medium"`. The response still blocks on ES-SYNTAX,
// but the agent learns the write intent in the same round.
//
// Every step is linear in the script length. Where the masking cannot tell what a broken
// construct means, it masks less, never more (fail closed): an unterminated block comment,
// string or regex ends at its line break, and when a template literal never closes, every
// template from that one on ends at its line break.
//
// Receivers are typed only by `x = new Class(…)` assignments and by catalogued global
// names; any other receiver is looked up by the bare method name, as in api.ts. ECMAScript
// built-ins (`Object.create`, `JSON.parse`) have no effects.

import { CATALOGUE, knownClass, lookupBareMethod, lookupMethod, serverGlobal, stripGlobal, tableEffects, type ArgCondition } from "./api.js";
import type { PolicyFinding, RuleDef } from "./policy/prerun.js";
import { printPathFinding, printPathMember, SCOPE_MEMBERS, scopeMemberFinding, WRAPPER_INTERNALS, wrapperInternalFinding } from "./rules/correctness.js";
import type { Source } from "./source.js";
import { DEFAULT_ES_LEVEL, ENGINE_VERSION, type Analysis, type AnalyzeOptions, type Finding } from "./types.js";

export const ANALYZER_INTERNAL = "ANALYZER-INTERNAL";

/** Rules this module emits besides the catalogue's safety rules. */
export const FALLBACK_RULES: readonly RuleDef[] = [{ id: ANALYZER_INTERNAL, tier: "R", suppressible: false }];

export interface StringLiteral {
  /** Offset of the opening quote. */
  start: number;
  /** Offset just past the closing quote. */
  end: number;
  /** The contents with escapes decoded. */
  value: string;
}

export interface MaskedSource {
  /** As long as the input: comments and literal contents are spaces, line breaks are kept. */
  text: string;
  /** The terminated `'…'` and `"…"` literals, in source order. */
  strings: StringLiteral[];
}

// ---------------------------------------------------------------------------------------
// Masking

const REGEX_KEYWORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const isLineBreak = (c: string | undefined): boolean => c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);
const isWordChar = (c: string): boolean => /[\w$\\]/.test(c) || (c.charCodeAt(0) >= 0x80 && !/\s/.test(c));

/** Blanks comments and literal contents with equal-length spaces; see the module comment. */
export function maskSource(text: string): MaskedSource {
  const first = mask(text, Infinity);
  const { unterminatedTemplate, ...masked } = first.unterminatedTemplate === undefined ? first : mask(text, first.unterminatedTemplate);
  return masked;
}

/** One masking pass. Templates that start at or after `lineBoundFrom` end at their line break. */
function mask(text: string, lineBoundFrom: number): MaskedSource & { unterminatedTemplate?: number } {
  const n = text.length;
  const out = text.split("");
  const strings: StringLiteral[] = [];
  const blank = (from: number, to: number): void => {
    for (let k = from; k < Math.min(to, n); k++) if (!isLineBreak(text[k])) out[k] = " ";
  };
  const lineEnd = (from: number): number => {
    let k = from;
    while (k < n && !isLineBreak(text[k])) k++;
    return k;
  };
  // Open template literals; `depth` counts the braces inside the current `${…}`.
  const templates: Array<{ start: number; depth: number }> = [];
  let inTemplate = false;
  // The last significant token, for the regex-or-division choice: "" at the start, "w:<word>",
  // or a punctuator; a literal counts as ")".
  let prev = "";
  // The next "*/" at or after some earlier search start; -1 when there is none.
  let commentClose = -2;
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    if (inTemplate) {
      const top = templates[templates.length - 1]!;
      if (c === "`" || (isLineBreak(c) && top.start >= lineBoundFrom)) {
        templates.pop();
        inTemplate = false;
        prev = ")";
        if (c === "`") i++;
      } else if (c === "$" && text[i + 1] === "{") {
        top.depth = 0;
        inTemplate = false;
        prev = "{";
        i += 2;
      } else {
        const width = c === "\\" ? 2 : 1;
        blank(i, i + width);
        i += width;
      }
      continue;
    }
    if (isSpace(c)) {
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      const end = lineEnd(i);
      blank(i, end);
      i = end;
    } else if (c === "/" && text[i + 1] === "*") {
      if (commentClose !== -1 && commentClose < i + 2) commentClose = text.indexOf("*/", i + 2);
      const end = commentClose === -1 ? lineEnd(i) : commentClose + 2;
      blank(i, end);
      i = end;
    } else if (c === "/" && regexAllowed(prev)) {
      const end = regexEnd(text, i);
      if (end !== undefined) blank(i + 1, end - 1);
      prev = end === undefined ? "/" : ")";
      i = end ?? i + 1;
    } else if (c === "'" || c === '"') {
      let k = i + 1;
      while (k < n && text[k] !== c && text[k] !== "\n" && text[k] !== "\r") k += text[k] === "\\" ? 2 : 1;
      const closed = k < n && text[k] === c;
      blank(i + 1, k);
      if (closed) strings.push({ start: i, end: k + 1, value: decodeEscapes(text.slice(i + 1, k)) });
      prev = ")";
      i = closed ? k + 1 : Math.min(k, n);
    } else if (c === "`") {
      templates.push({ start: i, depth: 0 });
      inTemplate = true;
      i++;
    } else if (c === "{" || c === "}") {
      const top = templates[templates.length - 1];
      if (c === "}" && top && top.depth === 0) inTemplate = true;
      else if (top) top.depth += c === "{" ? 1 : -1;
      prev = c;
      i++;
    } else if (isWordChar(c)) {
      let k = i + 1;
      while (k < n && isWordChar(text[k]!)) k++;
      prev = `w:${text.slice(i, k)}`;
      i = k;
    } else {
      prev = c;
      i++;
    }
  }
  return { text: out.join(""), strings, ...(templates.length > 0 ? { unterminatedTemplate: templates[0]!.start } : {}) };
}

function regexAllowed(prev: string): boolean {
  if (prev.startsWith("w:")) return REGEX_KEYWORDS.has(prev.slice(2));
  return prev !== ")" && prev !== "]";
}

/** The offset just past the closing `/` of a regex literal at `start`; undefined when it does not close on its line. */
function regexEnd(text: string, start: number): number | undefined {
  let inClass = false;
  for (let k = start + 1; k < text.length; k++) {
    const c = text[k];
    if (isLineBreak(c)) return undefined;
    if (c === "\\") {
      if (isLineBreak(text[k + 1])) return undefined;
      k++;
    } else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return k + 1;
  }
  return undefined;
}

const ESCAPE = /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[^])/g;
const SIMPLE_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };

/** Decodes the escapes of a string literal or an identifier (`\u0065val` is `eval`). */
function decodeEscapes(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(ESCAPE, (_, e: string) => {
    if (e.startsWith("u{")) return String.fromCodePoint(Math.min(parseInt(e.slice(2, -1), 16), 0x10ffff));
    if ((e.startsWith("u") || e.startsWith("x")) && e.length > 1) return String.fromCharCode(parseInt(e.slice(1), 16));
    return SIMPLE_ESCAPES[e] ?? (isLineBreak(e) ? "" : e);
  });
}

// ---------------------------------------------------------------------------------------
// Matching the effect catalogue on the masked text

const WORD = /(?:[\p{ID_Continue}$\u200c\u200d]|\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\}))+/gu;
const WORD_AT = new RegExp(WORD.source, "uy");
const ASSIGNMENT = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=(?![=>])\s*(?:new\s+([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(\s*)?/g;
/** Longest member chain followed; longer chains are untyped receivers. */
const MAX_CHAIN = 8;
/** Distinct typed receivers kept per variable; past it the variable is also untyped. */
const MAX_RECEIVERS = 8;

interface Receiver {
  /** The class or global; absent when not known. */
  name?: string;
  table: string | null;
}

interface Hit {
  offset: number;
  rule: string;
  what: string;
  effects: string[];
}

/** The safety findings of an unparseable script, in source order. */
export function fallbackFindings(source: Source, options: { raw?: boolean } = {}): Finding[] {
  const { text: m, strings } = maskSource(source.text);
  const stringAt = new Map(strings.map((s) => [s.start, s]));
  const skip = (k: number): number => {
    while (k < m.length && isSpace(m[k])) k++;
    return k;
  };
  const back = (k: number): number => {
    while (k >= 0 && isSpace(m[k])) k--;
    return k;
  };
  const wordAt = (k: number): string | undefined => {
    WORD_AT.lastIndex = k;
    return WORD_AT.exec(m)?.[0];
  };

  // Receivers typed by assignments: `gr = new GlideRecord('incident')`. Any other assignment
  // makes the variable untyped too.
  const variables = new Map<string, Map<string, Receiver>>();
  for (const match of m.matchAll(ASSIGNMENT)) {
    const receivers = variables.get(match[1]!) ?? new Map<string, Receiver>();
    const receiver: Receiver =
      match[2] === undefined ? { table: null } : { name: stripGlobal(match[2].replace(/\s+/g, "")), table: literalArg(match.index + match[0].length) ?? null };
    if (receivers.size < MAX_RECEIVERS) receivers.set(`${receiver.name ?? ""}|${receiver.table ?? ""}`, receiver);
    else receivers.set("|", { table: null });
    variables.set(match[1]!, receivers);
  }

  /** The string value of the argument at `k`, when it is a literal followed by `,` or `)`. */
  function literalArg(k: number): string | undefined {
    const s = stringAt.get(k);
    const after = s && m[skip(s.end)];
    return after === "," || after === ")" ? s!.value : undefined;
  }

  /** The dotted name that ends just before offset `dot` (`sn_fd.FlowAPI` in `sn_fd.FlowAPI.startFlow`). */
  function receiverBefore(dot: number): string | undefined {
    const names: string[] = [];
    let k = back(dot - 1);
    while (names.length < MAX_CHAIN) {
      let start = k + 1;
      while (start > 0 && isWordChar(m[start - 1]!)) start--;
      const word = start <= k ? m.slice(start, k + 1) : "";
      if (word === "" || /^\d/.test(word)) return undefined;
      names.unshift(decodeEscapes(word));
      const before = back(start - 1);
      if (m[before] !== "." || m[before - 1] === ".") return names.join(".");
      k = back(before - (m[before - 1] === "?" ? 2 : 1));
    }
    return undefined;
  }

  function receiversOf(name: string | undefined): Receiver[] {
    if (name === undefined) return [{ table: null }];
    const assigned = name.includes(".") ? undefined : variables.get(name);
    if (assigned) return [...assigned.values()];
    if (serverGlobal(name.split(".")[0]!)?.id === "ecmascript") return [];
    return [{ name: stripGlobal(name), table: null }];
  }

  function holds(condition: ArgCondition | undefined, paren: number | undefined): boolean {
    if (!condition || paren === undefined || condition.arg !== 0) return true;
    const arg = skip(paren + 1);
    if (condition.equals !== undefined) {
      const word = wordAt(arg);
      const after = word === undefined ? undefined : m[skip(arg + word.length)];
      if ((word !== "true" && word !== "false") || (after !== "," && after !== ")")) return true;
      return (word === "true") === condition.equals;
    }
    return !(condition.constant === false && literalArg(arg) !== undefined);
  }

  const hits = new Map<string, Hit>();
  const hit = (offset: number, rule: string, what: string, effect: string): void => {
    const found = hits.get(`${offset}|${rule}`);
    if (!found) hits.set(`${offset}|${rule}`, { offset, rule, what, effects: [effect] });
    else if (!found.effects.includes(effect)) found.effects.push(effect);
  };

  /** A call of `method` at `offset`; `paren` is its `(` when the arguments can be read. */
  function methodCall(offset: number, method: string, receiver: string | undefined, paren: number | undefined): void {
    for (const r of receiversOf(receiver)) {
      let entries = r.name ? lookupMethod(r.name, method) : [];
      if (entries.length === 0 && !(r.name && knownClass(r.name))) entries = lookupBareMethod(method);
      for (const entry of entries) {
        if (!holds(entry.when, paren)) continue;
        if (entry.rule) hit(offset, entry.rule, `${method}()`, entry.effect);
        if (!entry.dml || r.table === null) continue;
        for (const t of tableEffects(r.table)) for (const rule of t.rules) hit(offset, rule, `${method}() on ${r.table}`, t.effect);
      }
    }
  }

  /** The `(` of a call through `x.m(…)`, `x.m.call(…)` or `x.m.apply(…)`; undefined for no call. */
  function callAfter(end: number): { paren?: number } | undefined {
    const k = skip(end);
    if (m[k] === "(") return { paren: k };
    if (m[k] !== ".") return undefined;
    const w = skip(k + 1);
    const word = wordAt(w);
    return (word === "call" || word === "apply") && m[skip(w + word.length)] === "(" ? {} : undefined;
  }

  // The wrapper's internals, named anywhere outside comments and literals, and the Rhino members
  // that reach them (`.__parent__`, `.__proto__`, a read of `.caller`) (B-227): a certain block.
  const internals: PolicyFinding[] = [];
  const internal = (offset: number, finding: (position: { line: number; column: number }, snippet: string) => PolicyFinding): void => {
    const { line, column } = source.positionAt(offset);
    if (!internals.some((f) => f.line === line)) internals.push(finding({ line, column }, source.snippet(line, column)));
  };
  const assigned = (end: number): boolean => m[skip(end)] === "=" && m[skip(end) + 1] !== "=";

  /** A receiver as printPathMember reads it: `this` for the global object, `this.JSON` as `JSON`. */
  const ownerName = (receiver: string | undefined): string | undefined =>
    receiver === "this" || receiver === "globalThis" || receiver === "global" ? "this" : receiver?.replace(/^(?:this|globalThis|global)\./, "");

  /** The dotted name that starts at offset `k` (`Object.prototype` in `(Object.prototype, …`) and the offset after it. */
  function chainAt(k: number): { name: string; end: number } | undefined {
    const names: string[] = [];
    let at = skip(k);
    for (;;) {
      const word = wordAt(at);
      if (word === undefined || /^\d/.test(word)) return undefined;
      names.push(decodeEscapes(word));
      const next = skip(at + word.length);
      if (m[next] !== "." || m[next + 1] === ".") return { name: names.join("."), end: next };
      at = skip(next + 1);
    }
  }

  /** The offset of the bracket that closes the one at `open` (the end of the text when none does). */
  function closing(open: number): number {
    let depth = 0;
    for (let k = open; k < m.length; k++) {
      if ("([{".includes(m[k]!)) depth++;
      else if (")]}".includes(m[k]!) && --depth === 0) return k;
    }
    return m.length;
  }

  /**
   * A change of the wrapper's print path (B-227), named by the word at `start`: `JSON = …`,
   * `JSON.stringify = …`, `Object.prototype.toJSON = …`, `gs.print = …`, `x.__defineGetter__('toJSON', …)`,
   * `Object.defineProperty(JSON, 'stringify', …)`, `Object.defineProperties` or `Object.assign` that
   * names one (any word or literal of the call, fail closed).
   */
  function printPathWrite(start: number, end: number, name: string, isMember: boolean, before: number): void {
    const found = (what: string | undefined, through?: string): void => {
      if (what) internal(start, (at, snippet) => printPathFinding(what, at, snippet, through));
    };
    if (!isMember) {
      if (name === "JSON" && assigned(end)) found("JSON");
      return;
    }
    const owner = ownerName(receiverBefore(m[before - 1] === "?" ? before - 1 : before));
    if (owner === undefined) return;
    if (assigned(end)) return found(printPathMember(owner, name));
    const paren = skip(end);
    if (m[paren] !== "(") return;
    if (name === "__defineGetter__" || name === "__defineSetter__") {
      const literal = stringAt.get(skip(paren + 1));
      return found(literal && printPathMember(owner, literal.value), name);
    }
    const fn = `${owner}.${name}`;
    const target = chainAt(paren + 1);
    const targetOwner = ownerName(target?.name);
    if (!target || targetOwner === undefined) return;
    if (fn === "Object.defineProperty" || fn === "Reflect.defineProperty") {
      const comma = skip(target.end);
      const literal = m[comma] === "," ? stringAt.get(skip(comma + 1)) : undefined;
      return found(literal && printPathMember(targetOwner, literal.value), fn);
    }
    if (fn !== "Object.defineProperties" && fn !== "Object.assign") return;
    const close = closing(paren);
    const names = [
      ...[...m.slice(target.end, close).matchAll(WORD)].map((w) => decodeEscapes(w[0])),
      ...strings.filter((lit) => lit.start > target.end && lit.start < close).map((lit) => lit.value),
    ];
    found(
      names.map((n) => printPathMember(targetOwner, n)).find((w) => w !== undefined),
      fn,
    );
  }
  for (const match of m.matchAll(WORD)) {
    const start = match.index;
    const raw = match[0];
    if (/^\d/.test(raw)) continue;
    const name = decodeEscapes(raw);
    const before = back(start - 1);
    const isMember = m[before] === "." && m[before - 1] !== ".";
    if (!isMember && !options.raw && WRAPPER_INTERNALS.includes(name)) internal(start, (at, snippet) => wrapperInternalFinding(name, at, snippet));
    if (!options.raw && SCOPE_MEMBERS.has(name) && (name !== "caller" || (isMember && !assigned(start + raw.length)))) {
      internal(start, (at, snippet) => scopeMemberFinding(name, at, snippet));
    }
    if (!options.raw) printPathWrite(start, start + raw.length, name, isMember, before);
    if (isMember) {
      const call = callAfter(start + raw.length);
      if (!call) continue;
      const dot = m[before - 1] === "?" ? before - 1 : before;
      methodCall(start, name, receiverBefore(dot), call.paren);
      continue;
    }
    // A global reference: every prefix of the member chain it starts (`Packages`, `sn_ws.RESTMessageV2`).
    const names = [name];
    let k = skip(start + raw.length);
    while (names.length < MAX_CHAIN && m[k] === "." && m[k + 1] !== ".") {
      const w = skip(k + 1);
      const word = wordAt(w);
      if (word === undefined || /^\d/.test(word)) break;
      names.push(decodeEscapes(word));
      k = skip(w + word.length);
    }
    for (let len = 1; len <= names.length; len++) {
      const full = stripGlobal(names.slice(0, len).join("."));
      for (const entry of CATALOGUE.globals) if (entry.name === full && entry.rule) hit(start, entry.rule, full, entry.effect);
    }
  }

  // Computed calls with a literal name: `gr['deleteRecord']()`; a scope member by a literal name.
  for (const s of strings) {
    const open = back(s.start - 1);
    const close = skip(s.end);
    if (m[open] !== "[" || m[close] !== "]" || !/^[\w$]+$/.test(s.value)) continue;
    if (!options.raw && SCOPE_MEMBERS.has(s.value)) internal(s.start, (at, snippet) => scopeMemberFinding(s.value, at, snippet));
    const owner = options.raw || !assigned(close + 1) ? undefined : ownerName(receiverBefore(open));
    const what = owner === undefined ? undefined : printPathMember(owner, s.value);
    if (what) internal(s.start, (at, snippet) => printPathFinding(what, at, snippet));
    const call = callAfter(close + 1);
    if (call) methodCall(s.start, s.value, receiverBefore(open), call.paren);
  }

  return [
    ...internals.sort((a, b) => a.line - b.line || a.column - b.column),
    ...[...hits.values()]
      .sort((a, b) => a.offset - b.offset)
      .map((h): Finding => {
        const { line, column } = source.positionAt(h.offset);
        return {
          rule: h.rule,
          action: "block",
          resolve: "approve",
          line,
          column,
          snippet: source.snippet(line, column),
          message: `${h.what}: ${h.effects.join("; or ")}. The script does not parse, so a text scan found this; ` + "fix the syntax for an exact check.",
          confidence: "medium",
        };
      }),
  ];
}

// ---------------------------------------------------------------------------------------
// Fail closed

/** The finding for a crash of the analyzer: block, and only the user can approve sending. */
export function internalFinding(error: unknown): Finding {
  return {
    rule: ANALYZER_INTERNAL,
    action: "block",
    resolve: "approve",
    line: 0,
    column: 0,
    snippet: "",
    message:
      `The analyzer failed on this script (${errorMessage(error)}), so the script was not checked. ` +
      "This is a bug in ai-4-snow, not in the script. Show the script to the user before sending it unchecked.",
    unlock: "--force --write",
  };
}

/**
 * Runs `analyze` and turns any exception into an ANALYZER-INTERNAL analysis, with the
 * fallback scan's findings when that scan still works. `internalError` carries the stack
 * for the history entry.
 */
export function analyzeFailClosed(source: Source, options: AnalyzeOptions, analyze: () => Analysis): Analysis {
  try {
    return analyze();
  } catch (error) {
    let findings: Finding[] = [];
    try {
      findings = fallbackFindings(source, { raw: options.raw });
    } catch {
      // The internal finding alone still blocks.
    }
    return {
      engine: ENGINE_VERSION,
      target: { es: options.es ?? DEFAULT_ES_LEVEL },
      parsed: false,
      findings: [internalFinding(error), ...findings],
      internalError: {
        message: errorMessage(error),
        ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
      },
    };
  }
}

function errorMessage(error: unknown): string {
  try {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  } catch {
    return "unknown error";
  }
}

// EXEC-UNMODELED in a script only the text scan judges (FIX-152; fallback.ts). Pure: no I/O.
//
// The scan reads the masked text (literals and comments blanked), so it finds the class's forms
// that its text shows (rules/unmodeled.ts lists the class): `with`; `Reflect`, `Proxy`, the
// descriptor and prototype APIs and the legacy accessors by name, `.constructor` and those names in
// a bracket's literal, and `Object` taken as a value; `Object.assign`, `Object.values`,
// `Object.entries`, `Object.create` of anything but `null` and `Object(x)` (it cannot tell the
// script's own data, so each counts); a spread or rest; a destructuring pattern, a declaration's, an
// assignment's, a default's or a function's or a catch's parameter (but a flat object pattern on the
// wrapper's own `A4S`, whose write helpers the scan reads); a getter or a
// setter; `JSON.stringify` (also through a group or a variable that may hold JSON) given a second
// argument that may be a function; a thrown value that is no `new`, literal or caught value; a write
// of a name the script does not declare, of a member of a global, of the global object or a top-level
// `this`, of a member under a shared name, on a group that may hold a shared value, or of a prototype
// other than the script's own class's, or one given what is not its own (the platform's class helper
// over a closed or catalogued class too); the global object (a `this` outside a method) or a
// built-in's prototype anywhere but as a member's receiver, `typeof`'s operand or a write's target;
// a capitalised class-word member; a call matcher's method name kept in a container (an element, a
// value, any key, a class's member after the first too), read with the scan's join reader and its
// folds of decodings (scanFolds: the engine's, JSON.parse's and the platform's decoders); on a
// `--raw` run, the global object's member by a top-level name or a computed one. Code the scan does
// not see is, as on the walk, a global no catalogue knows and each of Java's ways (FIX-159's one set,
// java-roots.ts); what Java gives is no run-time read. Where it is in doubt
// it counts the form (fail closed): the scan never lifts a finding of the walk, as no walk ran.

import { closedClass, knownClass, serverGlobal } from "./api.js";
import type { MaskedSource } from "./fallback.js";
import { JAVA_ROOTS } from "./java-roots.js";
import { neverCallHit } from "../never/index.js";
import { neverClassWordMember } from "./rules/never.js";
import { scannedNames } from "./scan-names.js";
import { UNKNOWN_NAME, UNREAD_NAME, textName, type SpelledName } from "./spelled.js";
import {
  BOOLEAN_METHODS,
  BOOLEAN_TEXT,
  CHARACTER_METHODS,
  DECODED_OPEN,
  ELEMENT_CALLBACKS as ELEMENT_CALLBACK_METHODS,
  FILLING_METHODS as FILLING,
  FOLD_METHODS,
  MARKS,
  JSON_PART,
  MARK_SHORT,
  MARK_TEXT,
  MARK_UNKNOWN,
  NULL_TEXT,
  NUMBER_METHODS,
  NUMBER_TEXT,
  READING_FUNCTIONS as READING_PATHS,
  SHORTEST_SWITCH,
  TEXT_METHODS,
  UNDEFINED_TEXT,
  base64Text,
  characterBound,
  containerNames,
  decodedInput,
  allUnknown,
  holdsText,
  inProgress,
  engineDecoding,
  foldTextCall,
  htmlText,
  jsonStrings,
  letterRuns,
  decodedRuns,
  groupTexts,
  maySpellSwitchMethod,
  mixedOnly,
  mixedSilentView,
  ownText,
  radixText,
  repeated,
  rewriteLeaves,
  switchRuns,
  textView,
  textsOf,
  urlText,
  type FoldValue,
  type LetterEscapes,
  type TextDecoding,
} from "./never-text.js";

/** A form the scan found: where, and in a few words; the script's own text it may spell there, for the text test. */
export interface ScannedForm {
  readonly offset: number;
  readonly what: string;
  readonly spelling?: SpelledName;
  /**
   * A container form that only decodings the script's own text and a value read at run time both reach make (the
   * lead's call on decodings, mixedOnly): where every form is one, the text test reads such a decoding as no text.
   */
  readonly mixed?: true;
}

/** Characters of the text read back from an offset, at most, to find what encloses it. */
const MAX_BACK = 4096;
/** A compound assignment's operator at an offset (`+=`, `||=`, …), not a comparison. */
const COMPOUND_OPERATOR = /^(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?![=>])/;
/** The runs of a switch method's name one value keeps from the places it may come from, at most (never-text's own bound): past it, any text. */
const MAX_RUNS_KEPT = 256;
/**
 * A value read at run time as a whole, which the scan proves (runtimeText: a run's parameter, a platform object's read):
 * an unknown part the script's own text does not reach (FIX-292 round 3), apart from one the scan cannot read.
 */
const RUNTIME_NAME: SpelledName = Object.freeze({ kind: "unknown" });
/** The names unreadParts reads in one scan, at most: past it, a reading not yet read is taken to hold one (fail closed). */
const MAX_UNREAD_NAMES = 1 << 20;
/**
 * Whether a reading holds an unknown part that is no value read at run time the scan proves (RUNTIME_NAME): each name
 * of the readings one scan asks about read once for all of them (Tarjan's components, as never-text's runsIn reads
 * runs), so readings inside one another (`a=[a=[…`) cost no more than their names.
 */
function unreadParts(): (root: SpelledName) => boolean {
  const memo = new Map<SpelledName, boolean>();
  let work = 0;
  return (root) => {
    const known = memo.get(root);
    if (known !== undefined) return known;
    const order = new Map<SpelledName, number>();
    const low = new Map<SpelledName, number>();
    const unread = new Set<SpelledName>();
    const open: SpelledName[] = [];
    const onOpen = new Set<SpelledName>();
    const frames: Array<{ name: SpelledName; parts: readonly SpelledName[]; next: number }> = [];
    const enter = (name: SpelledName): void => {
      work++;
      order.set(name, order.size);
      low.set(name, order.get(name)!);
      open.push(name);
      onOpen.add(name);
      // A part beside a decoding's own run (DECODED_OPEN) is the value read at run time beside it: the run is read.
      if (name.kind === "unknown" && name !== RUNTIME_NAME && name !== DECODED_OPEN) unread.add(name);
      frames.push({ name, parts: name.kind === "join" ? name.parts : name.kind === "choice" ? name.of : [], next: 0 });
    };
    enter(root);
    while (frames.length > 0) {
      if (work > MAX_UNREAD_NAMES) return true;
      const frame = frames[frames.length - 1]!;
      if (frame.next < frame.parts.length) {
        const part = frame.parts[frame.next++]!;
        const read = memo.get(part);
        if (read !== undefined) {
          if (read) unread.add(frame.name);
        } else if (!order.has(part)) enter(part);
        else if (onOpen.has(part)) low.set(frame.name, Math.min(low.get(frame.name)!, order.get(part)!));
        continue;
      }
      frames.pop();
      const name = frame.name;
      if (low.get(name) === order.get(name)) {
        const members: SpelledName[] = [];
        let any = false;
        for (;;) {
          const member = open.pop()!;
          onOpen.delete(member);
          members.push(member);
          if (unread.has(member)) any = true;
          if (member === name) break;
        }
        for (const member of members) memo.set(member, any);
      }
      const parent = frames[frames.length - 1];
      if (parent) {
        low.set(parent.name, Math.min(low.get(parent.name)!, low.get(name)!));
        if (memo.get(name) ?? unread.has(name)) unread.add(parent.name);
      }
    }
    return memo.get(root)!;
  };
}

const WORDISH = /[\w$]/;
const REFLECTIVE =
  /(?<![\w$])(?:Reflect|Proxy|getOwnPropertyDescriptors?|definePropert(?:y|ies)|setPrototypeOf|getPrototypeOf|getOwnPropertySymbols|__proto__|__defineGetter__|__defineSetter__|__lookupGetter__|__lookupSetter__)(?![\w$])/g;
const REFLECTIVE_NAMES: ReadonlySet<string> = new Set([
  "constructor",
  "__proto__",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
  "getPrototypeOf",
  "Reflect",
  "Proxy",
]);
const CONSTRUCTOR = /\.\s*constructor(?![\w$])/g;
const OBJECT_VALUE = /(?<![\w$.])Object(?![\w$])(?!\s*(?:\.\s*[A-Za-z_$]|\())/g;
const OBJECT_COPY = /(?<![\w$.])Object\s*\.\s*(assign|values|entries)(?![\w$])/g;
const OBJECT_CREATE = /(?<![\w$.])Object\s*\.\s*create\s*\(\s*/g;
const OBJECT_CALL = /(?<![\w$.])(?:new\s+)?Object\s*\(\s*(?!\))/g;
const SPREAD = /\.\.\./g;
const PATTERN = /(?<![\w$.])(?:var|let|const)\s*[{[]/g;
/** A flat object pattern taken from the wrapper's own `A4S`, whose members the scan knows (its write helpers are writes). */
const WRAPPER_PATTERN = /^(?:var|let|const)\s*\{[^{}[\]()=]*\}\s*=\s*A4S\s*(?:;|\n|$)/;
const ACCESSOR = /[{,]\s*(?:get|set)\s+[\w$]+\s*\(/g;
/** A member call `stringify(`, whose receiver the code tells: JSON, a group that holds it, a variable written with it. */
const STRINGIFY = /\.\s*stringify\s*\(/g;
const JSON_WORD = /(?<![\w$.])JSON(?![\w$])/;
const THROW = /(?<![\w$.])throw\s+/g;
const WITH = /(?<![\w$.])with\s*\(/g;
/** A bracketed key read at most this long: the scan stays linear (a longer one is not read as a write). */
const MAX_KEY = 256;
/** `X.prototype =`, `X.prototype.m =`, `X.prototype[k] =`: one white-space run before the operator, so that none is split two ways. */
const PROTOTYPE_WRITE = new RegExp(
  `(?<![\\w$])([\\w$]+)\\s*\\.\\s*prototype(?![\\w$])\\s*(?:(?:\\.\\s*[\\w$]+|\\[[^\\]\\n]{0,${MAX_KEY}}\\])\\s*)?(?:(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])|\\+\\+|--)`,
  "g",
);
/** An assignment's operator, `++` or `--`. */
const WRITES = "(?:(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])|\\+\\+|--)";
/** A member chain after a name: `.a`, `['a']`, `[k]`. */
const CHAIN = `(?:\\s*\\.\\s*[\\w$]+|\\s*\\[[^\\]\\n]{0,${MAX_KEY}}\\])+`;
/**
 * A name not right after a word's character, nor after a dot and white space (a member's, in a chain spaced after its
 * dots): the identifier's start is tested first, so the look back runs once a name (FIX-152 round 3: linear).
 */
const FREE = "(?=[A-Za-z_$])(?<![\\w$.])(?<!\\.\\s*)";
const GLOBAL_OBJECT_WRITE = new RegExp(`${FREE}(global|globalThis|this)${CHAIN}\\s*${WRITES}`, "g");
const GLOBAL_OBJECT_READ = /(?<![\w$.])(global|globalThis|this)\s*(\.\s*[\w$]+|\[)/g;
/** The global object, or a global's prototype, as a value of its own. */
const GLOBAL_OBJECT_VALUE = /(?<![\w$.])(?:global|globalThis|this|([A-Za-z_$][\w$]*)\s*\.\s*prototype)(?![\w$])/g;
/** A member written by its name: `.name =`, `.name++`. */
const NAMED_MEMBER_WRITE = new RegExp(`\\.\\s*([A-Za-z_$][\\w$]*)\\s*${WRITES}`, "g");
/** A function run with another `this`: a member chain (with calls in it) that ends with `.call(`, `.apply(` or `.bind(`; the chain's first name is group 1. */
const RUN_CALL = /(?=[A-Za-z_$])(?<![\w$.])(?<!\.\s*)(?:new\s+)?([A-Za-z_$][\w$]*)((?:\s*\.\s*[\w$]+|\s*\([^()\n]{0,256}\))*)\s*\.\s*(?:call|apply|bind)\s*\(/g;
/** An array method that takes the `this` of its callback as its second argument. */
const THIS_ARG_CALL = /\.\s*(?:forEach|map|filter|some|every|find|findIndex|findLast|findLastIndex|flatMap)\s*\(/g;
/** A second argument that is the script's own data, or the `this` of the function it stands in. */
const PLAIN_THIS_ARG = /^(?:this\b|null\b|undefined\b|true\b|false\b|['"`\d[{-])/;
/** A member written by a bracketed key: the name is group 1, the key group 2. */
const COMPUTED_WRITE = new RegExp(`(?<![\\w$.])([A-Za-z_$][\\w$]*)\\s*\\[([^\\]\\n]{0,${MAX_KEY}})\\]\\s*${WRITES}`, "g");
/** A variable written with `new` of a constructor, and the constructor's first name. */
const NEW_INSTANCE = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=\s*new\s+([A-Za-z_$][\w$]*)/g;
/** The words before a `(` that opens a statement's head or a group read where it stands, not a call's arguments. */
const STATEMENT_HEADS: ReadonlySet<string> = new Set(["if", "while", "switch", "for", "with", "catch", "typeof", "void"]);
/** A member written after a `)`: of a call's value or a group's, which the code tells apart. */
const GROUP_MEMBER_WRITE = new RegExp(
  `\\)\\s*(?:\\.\\s*[\\w$]+|\\[[^\\]\\n]{0,256}\\])\\s*(?:(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>])|\\+\\+|--)`,
  "g",
);
/** A value a prototype of the script's own class may be given, by its first characters: a function, a literal, an object of its own class (group 1), the platform's class helper. */
const OWN_PROTOTYPE_VALUE =
  /^\s*(?:function\b|class\b|\{|\[|['"`\d]|-\s*\d|(?:null|undefined|true|false)\b|Object\s*\.\s*create\s*\(|Class\s*\.\s*create\s*\(|new\s+([A-Za-z_$][\w$]*)\s*\()/;
/** A value the script's own class is made of, by its first characters: a function, a literal, the platform's class helper. */
const OWN_CLASS_VALUE = /^\s*(?:function\b|class\b|\{|Class\s*\.\s*create\s*\()/;
/** `Object.extendsObject(base, …)`, with the base's chain in group 1 (the platform's class helper over another class). */
const EXTENDS_OBJECT = /^\s*Object\s*\.\s*extendsObject\s*\(\s*([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*[,)]/;
const MEMBER_WRITE = new RegExp(`${FREE}([A-Za-z_$][\\w$]*)${CHAIN}\\s*${WRITES}`, "g");
const NAME_WRITE = new RegExp(`${FREE}([A-Za-z_$][\\w$]*)\\s*${WRITES}|(?:\\+\\+|--)\\s*([A-Za-z_$][\\w$]*)(?!\\s*[.[])`, "g");
const LOOP_NAME = /(?<![\w$.])for\s*(?:each\s*)?\(\s*([A-Za-z_$][\w$]*)\s+(?:in|of)(?![\w$])/g;
/** `name.method(`: a call the scan may type by the name's assignments. */
const NAMED_CALL = new RegExp(`${FREE}([A-Za-z_$][\\w$]*)\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\(`, "g");
const CLASS_MEMBER = /(?<!\.)\.\s*([A-Z][\w$]*)/g;
/** Words a write of a name stands after without writing a variable of that name. */
const NOT_A_WRITE: ReadonlySet<string> = new Set(["var", "let", "const", "typeof", "return", "case", "new", "delete", "void", "in", "of", "instanceof"]);
/** Methods every object has, which no catalogue lists. */
const OBJECT_METHODS: ReadonlySet<string> = new Set(["hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toString", "toLocaleString", "valueOf"]);
/** The server-global groups whose globals a script shares with the platform and later scripts. */
const SHARED_GROUPS: ReadonlySet<string> = new Set(["ecmascript", "rhino", "platform", "platform-internal"]);
/** A name the platform or the language shares: a closed or catalogued class's, a built-in's or a platform global's. */
const sharedName = (name: string): boolean => {
  if (closedClass(name) || knownClass(name)) return true;
  const group = serverGlobal(name)?.id;
  return group !== undefined && SHARED_GROUPS.has(group);
};

export interface UnmodeledScanInput {
  masked: MaskedSource;
  /** The classes a variable may hold, by the scan's typing (`gr = new GlideRecord(…)`); undefined for one it cannot type. */
  classesOf: (variable: string) => readonly string[] | undefined;
  /** Whether a method of a closed catalogue class is one the API reference does not list and no row names (B-026). */
  unlisted: (cls: string, method: string) => boolean;
  /** The script's own functions, declared by `function` and not written. */
  ownFunctions: ReadonlySet<string>;
  /** The masked text of each value assigned to a variable (`=`, from just after it), by the variable's name. */
  assigned: (variable: string) => readonly string[] | undefined;
  /** Where each value assigned to a variable starts (just after its `=`), by the variable's name. */
  assignedAt?: (variable: string) => readonly number[] | undefined;
  raw: boolean;
}

/** The class's forms a masked script shows, in text order. */
export function unmodeledScan({ masked, ownFunctions, raw, classesOf, unlisted, assigned, assignedAt }: UnmodeledScanInput): ScannedForm[] {
  const { text: m, strings } = masked;
  const declared = declaredNames(m);
  const out: ScannedForm[] = [];
  /** The script's own text the container form's default keeps (folds.reached), for the text test. */
  const spelledTexts: SpelledName[] = [];
  const note = (offset: number, what: string): void => {
    out.push({ offset, what });
  };
  const skip = (k: number): number => {
    while (k < m.length && /\s/.test(m[k]!)) k++;
    return k;
  };
  const back = (k: number): number => {
    while (k >= 0 && /\s/.test(m[k]!)) k--;
    return k;
  };
  /** A name after a dot (`a . b`) is a member, not a free name. */
  const member = (offset: number): boolean => m[back(offset - 1)] === ".";
  const wordBefore = (k: number): string => {
    let end = back(k);
    let start = end;
    while (start >= 0 && WORDISH.test(m[start]!)) start--;
    return m.slice(start + 1, end + 1);
  };
  /** Whether the `(` at `open` opens a group (after an operator or a keyword), not a call's arguments. */
  const groupAt = (open: number): boolean => {
    const head = back(open - 1);
    if (head < 0 || !/[\w$)\]]/.test(m[head]!)) return true;
    const word = wordBefore(head);
    return STATEMENT_HEADS.has(word) || NOT_CALLEE.has(word);
  };

  /** The dotted chain of names that ends just before `k` (`JSON.parse` before its `(`), spaces dropped; empty for none. */
  const chainBefore = (k: number): string => {
    const words: string[] = [];
    let end = back(k - 1);
    for (let steps = 0; steps < 16; steps++) {
      let start = end;
      while (start >= 0 && WORDISH.test(m[start]!)) start--;
      if (start === end) return "";
      words.unshift(m.slice(start + 1, end + 1));
      const dot = back(start);
      if (m[dot] !== ".") return words.join(".");
      end = back(dot - 1);
    }
    return "";
  };
  /** An assigned value's text up to its statement's end; a word the text's cut ends in is no name. */
  const valueText = (text: string): string => {
    const end = text.search(/[;\n]/);
    return end >= 0 ? text.slice(0, end) : text.replace(/(?<![\w$])[\w$]+$/, "");
  };
  /** Whether the receiver of the member whose dot is at `dot` may be JSON: JSON itself, a group that holds it, a variable written with it. */
  const mayBeJson = (dot: number): boolean => {
    const end = back(dot - 1);
    if (m[end] === ")") {
      const open = matchBack(m, end, "(", ")");
      if (open < 0) return true;
      return groupAt(open) && JSON_WORD.test(m.slice(open, end));
    }
    const chain = chainBefore(dot);
    if (/^(?:(?:global|globalThis|this)\.)?JSON$/.test(chain)) return true;
    return declared.has(chain) && (assigned(chain) ?? []).some((text) => JSON_WORD.test(valueText(text)));
  };

  for (const match of m.matchAll(WITH)) note(match.index, "with");
  for (const match of m.matchAll(REFLECTIVE)) note(match.index, match[0]);
  for (const match of m.matchAll(CONSTRUCTOR)) note(match.index, ".constructor");
  for (const s of strings) if (REFLECTIVE_NAMES.has(s.value) && m[back(s.start - 1)] === "[") note(s.start, `['${s.value}']`);
  for (const match of m.matchAll(OBJECT_VALUE)) {
    const before = wordBefore(match.index - 1);
    if (before !== "instanceof" && before !== "typeof") note(match.index, "Object as a value");
  }
  for (const match of m.matchAll(OBJECT_COPY)) note(match.index, `Object.${match[1]}`);
  for (const match of m.matchAll(OBJECT_CREATE)) {
    const at = match.index + match[0].length;
    if (!/^null\s*\)/.test(m.slice(at, at + 16))) note(match.index, "Object.create");
  }
  for (const match of m.matchAll(OBJECT_CALL)) note(match.index, "Object(…)");
  for (const match of m.matchAll(SPREAD)) note(match.index, "a spread or a rest");
  for (const match of m.matchAll(PATTERN)) if (!WRAPPER_PATTERN.test(m.slice(match.index, match.index + MAX_KEY))) note(match.index, "a destructuring pattern");
  // A pattern an assignment writes (`({ [k]: d } = gr)`), a later declarator's, or one a default fills (a parameter's,
  // `function f({ [k]: d } = gr)`, one inside another), and a function's or a catch's parameter pattern: the scan cannot
  // tell their value the script's own data either (review round 7). A member's bracket (`a[i] = v`) is none.
  let bracketOpens: Int32Array | undefined;
  const openingOf = (close: number): number => {
    if (!bracketOpens) {
      bracketOpens = new Int32Array(m.length).fill(-1);
      const stack: number[] = [];
      for (let i = 0; i < m.length; i++) {
        const c = m[i]!;
        if (c === "(" || c === "[" || c === "{") stack.push(i);
        else if ((c === ")" || c === "]" || c === "}") && stack.length > 0) bracketOpens[i] = stack.pop()!;
      }
    }
    return bracketOpens[close]!;
  };
  for (const match of m.matchAll(PATTERN_CLOSE)) {
    const open = openingOf(match.index);
    if (open < 0 || /[\w$)\]]/.test(m[back(open - 1)] ?? "")) continue;
    // A flat object pattern taken from the wrapper's own `A4S`, as a declaration's is.
    if (/^\s*=\s*A4S\s*(?:[;\n)]|$)/.test(m.slice(match.index + 1, match.index + 1 + MAX_KEY)) && !/[{}[\]()=]/.test(m.slice(open + 1, match.index))) continue;
    note(open, "a destructuring pattern");
  }
  for (const match of m.matchAll(PARAMETER_LIST)) {
    const list = match[1] ?? match[2] ?? match[4];
    if (list !== undefined && PARAMETER_PATTERN.test(list)) note(match.index, "a destructuring parameter");
  }
  for (const match of m.matchAll(ACCESSOR)) note(match.index + 1, "a getter or a setter");
  for (const match of m.matchAll(STRINGIFY)) {
    if (!mayBeJson(match.index)) continue;
    const second = secondArgument(m, match.index + match[0].length);
    if (second !== undefined && !/^(?:null|undefined|\[|\d)/.test(second)) note(match.index, "JSON.stringify given a function");
  }
  const caught = new Set<string>();
  for (const match of m.matchAll(/(?<![\w$.])catch\s*\(\s*([A-Za-z_$][\w$]*)/g)) caught.add(match[1]!);
  for (const match of m.matchAll(THROW)) {
    const at = match.index + match[0].length;
    const rest = m.slice(at, at + 64);
    if (/^(?:new\b|['"`\d])/.test(rest)) continue;
    const name = /^([A-Za-z_$][\w$]*)\s*(?:[;})\n]|$)/.exec(rest)?.[1];
    if (name !== undefined && caught.has(name)) continue;
    note(match.index, "throw");
  }

  // Writes: a name the script does not declare, a global's member, the global object's, a prototype.
  const topLevel = topLevelOf(m);
  const methodBody = methodBodyOf(m);
  for (const match of m.matchAll(NAME_WRITE)) {
    const name = match[1] ?? match[2]!;
    const offset = match.index + (match[1] ? 0 : match[0].indexOf(name));
    if (NOT_A_WRITE.has(name) || declared.has(name) || /^\d/.test(name) || member(offset)) continue;
    if (match[1] !== undefined && NOT_A_WRITE.has(wordBefore(offset - 1))) continue;
    note(offset, `${name}, which the script does not declare`);
  }
  for (const match of m.matchAll(LOOP_NAME)) if (!declared.has(match[1]!)) note(match.index, `${match[1]}, which the script does not declare`);
  for (const match of m.matchAll(MEMBER_WRITE)) {
    const name = match[1]!;
    if (declared.has(name) || NOT_A_WRITE.has(name) || name === "this" || name === "arguments" || name === "A4S" || member(match.index)) continue;
    const group = serverGlobal(name)?.id;
    if (group === undefined || SHARED_GROUPS.has(group) || JAVA_ROOTS.has(name)) note(match.index, `a member of ${name}`);
  }
  // A prototype written: a global's (a built-in's, a platform class's), and one of a value the scan cannot tie to the
  // script's own class (a parameter, a call's value); its own class's is its own: a function it declares, or a
  // variable every value of which is a function, a literal or the platform's class helper (FIX-152).
  const ownClasses = new Map<string, boolean>();
  const ownClass = (name: string): boolean => {
    if (ownFunctions.has(name)) return true;
    let own = ownClasses.get(name);
    if (own === undefined) {
      ownClasses.set(name, false);
      const values = declared.has(name) ? (assigned(name) ?? []) : [];
      own = values.length > 0 && values.every((text) => OWN_CLASS_VALUE.test(text) || ownExtension(text));
      ownClasses.set(name, own);
    }
    return own;
  };
  /**
   * `Object.extendsObject(base, …)` over the script's own class, or over a global outside the closed and catalogued
   * classes; over one of those (TableUtils and its drops, GlideQuery and its writes) the class takes their methods.
   */
  const ownExtension = (text: string): boolean => {
    const base = EXTENDS_OBJECT.exec(text)?.[1]?.replace(/\s+/g, "");
    if (base === undefined) return false;
    const path = base.split(".");
    if (path.length > 1 && (path[0] === "global" || path[0] === "globalThis")) path.shift();
    if (declared.has(path[0]!) || ownFunctions.has(path[0]!)) return path.length === 1 && ownClass(path[0]!);
    return !closedClass(path.join(".")) && !knownClass(path.join("."));
  };
  for (const match of m.matchAll(PROTOTYPE_WRITE)) {
    if (!ownClass(match[1]!)) {
      note(match.index, `${match[1]}.prototype written`);
      continue;
    }
    // The script's own class's prototype given what is not its own: its objects answer with that value's members.
    const value = m.slice(match.index + match[0].length, match.index + match[0].length + MAX_KEY);
    const made = OWN_PROTOTYPE_VALUE.exec(value);
    if (ownExtension(value)) continue;
    if (!made || (made[1] !== undefined && !ownFunctions.has(made[1]))) note(match.index, `${match[1]}.prototype given a value that is not the script's own`);
  }
  // A member written under the name of a class, a built-in, a platform global or a prototype, on a value the scan
  // cannot tell from the global object or a prototype (FIX-049's routes: a parameter, a call's value, a container).
  for (const match of m.matchAll(NAMED_MEMBER_WRITE)) {
    const name = match[1]!;
    if (name === "prototype" || !sharedName(name)) continue;
    if (wordBefore(match.index - 1) === "A4S") continue;
    note(match.index, `.${name} written`);
  }
  // The global object (`global`, `globalThis`, a `this` outside a method), or a global's prototype, as a value: the
  // scan does not follow where it goes (FIX-049's routes: a call, a tag, a container, a choice, a logical operator, a
  // variable, a return), so it counts anywhere but as a member's receiver, `typeof`'s operand or a write's target.
  for (const match of m.matchAll(GLOBAL_OBJECT_VALUE)) {
    const owner = match[1];
    const word = owner === undefined ? match[0] : undefined;
    if (member(match.index) || (owner !== undefined ? declared.has(owner) || !sharedName(owner) : declared.has(word!))) continue;
    const next = skip(match.index + match[0].length);
    const after = m[next];
    if (after === "." || after === "[" || (after === "?" && m[next + 1] === ".")) continue;
    if (after === "=" && m[next + 1] !== "=" && m[next + 1] !== ">") continue;
    if (wordBefore(match.index - 1) === "typeof") continue;
    // The `this` of a method is the object it is called on.
    if (word === "this" && methodBody(match.index)) continue;
    note(match.index, `${owner === undefined ? word : `${owner}.prototype`} handed on`);
  }
  // A member written on a group the scan cannot read (`(c ? JSON : o).stringify = f`) that holds a shared name or the global object.
  for (const match of m.matchAll(GROUP_MEMBER_WRITE)) {
    const open = matchBack(m, match.index, "(", ")");
    if (open < 0 || match.index - open > MAX_KEY * 4 || !groupAt(open)) continue;
    for (const word of m.slice(open + 1, match.index).matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)) {
      const name = word[0];
      if (declared.has(name) || !(GLOBAL_WORDS.has(name) || sharedName(name))) continue;
      note(open, `a member written on an expression that may be ${name}`);
      break;
    }
  }
  for (const match of m.matchAll(GLOBAL_OBJECT_WRITE)) {
    if (member(match.index)) continue;
    if (match[1] === "this" ? topLevel(match.index) : !declared.has(match[1]!)) note(match.index, `a member of the global object (${match[1]})`);
  }
  if (raw) {
    for (const match of m.matchAll(GLOBAL_OBJECT_READ)) {
      const [, owner, member] = match;
      if ((owner === "this" && !topLevel(match.index)) || (owner !== "this" && declared.has(owner!))) continue;
      const name = member!.startsWith("[") ? undefined : member!.replace(/^\.\s*/, "");
      if (name === undefined || declared.has(name)) note(match.index, `${name ?? "a member"} through the global object`);
    }
  }

  // A method of a closed catalogue class that the platform's API reference does not list (B-026).
  for (const match of m.matchAll(NAMED_CALL)) {
    const [, variable, method] = match;
    if (member(match.index)) continue;
    if (method === "call" || method === "apply" || method === "bind" || OBJECT_METHODS.has(method!)) continue;
    const classes = variable === "gs" && !declared.has("gs") ? ["gs"] : classesOf(variable!);
    if (classes && classes.length > 0 && classes.some((cls) => unlisted(cls, method!)))
      note(match.index, `${variable}.${method}(), which the API reference does not list`);
  }

  // A capitalised class-word member (FIX-110) of a value that may come from code the analyzer does
  // not see: what a call or a tag gives, a parameter, a global the script does not declare, a
  // variable written with one; not parsed data, a literal, the run's parameters or `this`.
  const dataMemo = new Map<string, boolean>();
  const dataVariable = (name: string, steps: number): boolean => {
    const known = dataMemo.get(name);
    if (known !== undefined) return known;
    dataMemo.set(name, false);
    const values = assigned(name);
    const answer =
      values !== undefined &&
      values.length > 0 &&
      steps < 16 &&
      values.every(
        (value) =>
          DATA_VALUE.test(value) || (/^([A-Za-z_$][\w$]*)\s*(?:[;,)\n]|$)/.test(value) && dataVariable(/^[A-Za-z_$][\w$]*/.exec(value)![0], steps + 1)),
      );
    dataMemo.set(name, answer);
    return answer;
  };
  /** Whether the value a member is read off, ending just before `dot`, may come from code the analyzer does not see. */
  const unseenReceiver = (dot: number): boolean => {
    let at = back(dot - 1);
    for (let steps = 0; steps < 64 && at >= 0; steps++) {
      const c = m[at]!;
      if (c === ")" || c === "`") {
        // What a call or a tag gives: data only from JSON.parse.
        const open = c === ")" ? matchBack(m, at, "(", ")") : m.lastIndexOf("`", at - 1);
        if (open < 0) return true;
        return chainBefore(open) !== "JSON.parse";
      }
      if (c === "]") {
        const open = matchBack(m, at, "[", "]");
        if (open < 0) return true;
        at = back(open - 1);
        continue;
      }
      if (!WORDISH.test(c)) return true;
      let start = at;
      while (start > 0 && WORDISH.test(m[start - 1]!)) start--;
      const word = m.slice(start, at + 1);
      const before = back(start - 1);
      if (m[before] === ".") {
        at = back(before - 1);
        continue;
      }
      if (word === "this" || word === "A4S") return false;
      if (!declared.has(word)) return true;
      return !dataVariable(word, 0);
    }
    return true;
  };
  for (const match of m.matchAll(CLASS_MEMBER)) if (neverClassWordMember(match[1]!) && unseenReceiver(match.index)) note(match.index, `.${match[1]}`);

  // A value from code the scan does not see (a global it does not know, an application's namespace): a function of it
  // run with another `this`; a callback's `this` that is not the script's own data; a member written by a name the scan
  // cannot read on an object such a constructor built (B-035, FIX-110, as the walk reads them).
  const unknownGlobal = (name: string): boolean =>
    !declared.has(name) && name !== "A4S" && name !== "this" && (serverGlobal(name) === undefined || JAVA_ROOTS.has(name));
  /** A free name in a piece of text that the scan does not see: one of its unknown globals. */
  const holdsUnknown = (text: string): boolean => {
    for (const word of text.matchAll(/(?<![\w$.])(?!(?:new|typeof|void|in|of|instanceof|function|this|true|false|null|undefined)\b)([A-Za-z_$][\w$]*)/g))
      if (unknownGlobal(word[1]!)) return true;
    return false;
  };
  /** A name of code the scan does not see, or a variable a value of which may come from it (a choice of them too). */
  const unseenRoots = new Map<string, boolean>();
  const unseenRoot = (name: string): boolean => {
    let answer = unseenRoots.get(name);
    if (answer === undefined)
      unseenRoots.set(name, (answer = unknownGlobal(name) || (declared.has(name) && (assigned(name) ?? []).some((text) => holdsUnknown(valueText(text))))));
    return answer;
  };
  for (const match of m.matchAll(RUN_CALL))
    if (unseenRoot(match[1]!) && !member(match.index)) note(match.index, `${match[1]}…: a function from code the scan does not see, run with another this`);
  // A choice, a logical operator or a comma in parentheses, run with another `this`, that holds such code.
  for (const match of m.matchAll(/\)\s*\.\s*(?:call|apply|bind)\s*\(/g)) {
    const open = matchBack(m, match.index, "(", ")");
    if (open < 0 || match.index - open > 512) continue;
    const head = m[back(open - 1)];
    if (head !== undefined && /[\w$)\]]/.test(head)) continue;
    if (holdsUnknown(m.slice(open + 1, match.index))) note(open, "a function from code the scan does not see, run with another this");
  }
  for (const match of m.matchAll(THIS_ARG_CALL)) {
    const second = secondArgument(m, match.index + match[0].length);
    if (second !== undefined && !PLAIN_THIS_ARG.test(second)) note(match.index, "a callback given a this that is not the script's own data");
  }
  const instances = new Set<string>();
  for (const match of m.matchAll(NEW_INSTANCE)) if (unseenRoot(match[2]!)) instances.add(match[1]!);
  // A variable a value of which may be such an object: `new` of unseen code in a choice, a logical operator, a comma.
  for (const name of declared)
    if ((assigned(name) ?? []).some((text) => [...valueText(text).matchAll(/(?<![\w$.])new\s+([A-Za-z_$][\w$]*)/g)].some((n) => unknownGlobal(n[1]!))))
      instances.add(name);
  if (instances.size > 0) {
    for (const write of m.matchAll(COMPUTED_WRITE)) {
      const name = write[1]!;
      if (!instances.has(name) || member(write.index)) continue;
      const key = write[2]!.trim();
      if (/^(?:\d+|['"`].*['"`])$/.test(key)) continue;
      note(write.index, `a member written by a name the scan cannot read on ${name}, an object of code the scan does not see`);
    }
  }
  const switchMethod = (name: string): boolean => name.length <= 200 && neverCallHit(undefined, name)?.pattern.startsWith("*.") === true;
  // A call matcher's method name kept in a container (FIX-112's container, FIX-152): an array's element, an object's
  // value (or a choice's branch), a key by its name, a string or in brackets, a method's name; each read with the scan's
  // join reader (scan-names.ts) and its folds, so a name built in parts, decoded or held in a variable counts.
  const folds = scanFolds(masked, { classesOf, assigned, assignedAt });
  const stringAt = new Map(strings.map((literal) => [literal.start, literal]));
  const starts: number[] = [];
  const keyWrites: Array<[root: string, open: number]> = [];
  const keys: Array<{ text: string; at: number }> = [];
  const stack: string[] = [];
  /** The brackets that open a class's body, whose members after the first follow a `}` or a `;`. */
  const classBodies = new Set<number>();
  const opens: number[] = [];
  /**
   * The `?` of a choice still waiting for its `:`, at each depth: such a `:` starts a branch, which the join reader
   * reads from the choice's head, so it is no start (FIX-152 round 4: a start at each branch read the rest of a chain
   * of choices, quadratic). No choice spans a `,` or a `;` at its depth, so a count ends there.
   */
  const choices: number[] = [0];
  /** A key at `k` of an object literal or a class: a name or a string before `:` or `(`, after `get`, `set`, `async`, `static` or `*`. */
  const keyAt = (k: number): void => {
    let at = k;
    for (let steps = 0; steps < 3; steps++) {
      const word = /^(?:get|set|async|static)(?=\s+[\w$'"[*])|^\*/.exec(m.slice(at, at + 16));
      if (!word) break;
      at = skip(at + word[0].length);
    }
    const literal = stringAt.get(at);
    const name = literal ? undefined : /^[A-Za-z_$][\w$]*/.exec(m.slice(at, at + MAX_KEY))?.[0];
    const end = literal ? literal.end : name !== undefined ? at + name.length : -1;
    if (end < 0) return;
    const after = m[skip(end)];
    if (after === ":" || after === "(") keys.push({ text: literal ? literal.value : name!, at });
  };
  for (let i = 0; i < m.length; i++) {
    const c = m[i]!;
    if (c === "(" || c === "[" || c === "{") {
      stack.push(c);
      opens.push(i);
      choices.push(0);
      if (c === "[") {
        // A key a member of a variable is written under (`o[k] = v`): read below, with the container's writes.
        const root = chainBefore(i);
        if (root !== "" && !root.includes(".") && declared.has(root)) keyWrites.push([root, i]);
        else starts.push(skip(i + 1));
      } else if (c === "{") {
        if (/(?<![\w$.])class(?:\s+[A-Za-z_$][\w$]*)?(?:\s+extends\s[^{};]{0,200})?\s*$/.test(m.slice(Math.max(0, i - 300), i))) classBodies.add(i);
        keyAt(skip(i + 1));
      }
    } else if (c === ")" || c === "]" || c === "}") {
      stack.pop();
      opens.pop();
      if (choices.length > 1) choices.pop();
      // A class's member after another: past the body of a method, or a field's `;`.
      if (c === "}" && classBodies.has(opens[opens.length - 1] ?? -1)) keyAt(skip(i + 1));
    } else if (c === ";") {
      choices[choices.length - 1] = 0;
      if (classBodies.has(opens[opens.length - 1] ?? -1)) keyAt(skip(i + 1));
    } else if (c === "?" && m[i + 1] !== "?" && m[i - 1] !== "?" && !(m[i + 1] === "." && !/\d/.test(m[i + 2] ?? ""))) choices[choices.length - 1]!++;
    else if (c === ":" && m[i + 1] !== ":") {
      if (choices[choices.length - 1]! > 0) choices[choices.length - 1]!--;
      else starts.push(skip(i + 1));
    } else if (c === ",") {
      choices[choices.length - 1] = 0;
      if (stack[stack.length - 1] !== "(") {
        starts.push(skip(i + 1));
        if (stack[stack.length - 1] === "{") keyAt(skip(i + 1));
      }
    }
  }
  /** A name that holds a platform object: a platform global, a variable written with a catalogued class's object. */
  const platformRoot = (name: string): boolean => {
    const group = serverGlobal(name)?.id;
    if (group !== undefined && group !== "ecmascript") return true;
    return (classesOf(name) ?? []).some((cls) => knownClass(cls) !== undefined || closedClass(cls));
  };
  /** The `)` that closes the call whose `(` is at `open`; the text's end where none does. */
  const closeAt = (open: number): number => {
    for (let i = open + 1, depth = 0; i < m.length; i++) {
      const c = m[i]!;
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) return i;
        depth--;
      }
    }
    return m.length;
  };
  /** Where each argument of the call whose `(` is at `open` starts: after it and each comma outside brackets. */
  const argumentStarts = (open: number): number[] => {
    const out = [open + 1];
    for (let i = open + 1, depth = 0; i < m.length; i++) {
      const c = m[i]!;
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) break;
        depth--;
      } else if (c === "," && depth === 0) out.push(i + 1);
    }
    return m[skip(open + 1)] === ")" ? [] : out;
  };
  // What is written into the script's own container (round 8): a member's value, and its name as a key; what a filling
  // method puts in; a JSON text's container. A container so filled counts where the script hands it on (handedName).
  const kept = new Set<number>();
  const writtenStarts: Array<[root: string, start: number]> = [];
  const writtenKeys: Array<[root: string, at: number, name: string]> = [];
  for (const match of m.matchAll(MEMBER_WRITE)) {
    if (!declared.has(match[1]!) || platformRoot(match[1]!)) continue;
    kept.add(match.index);
    const operator = match[0].length - /(?:(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=|\+\+|--)$/.exec(match[0])![0].length;
    const name = /\.\s*([A-Za-z_$][\w$]*)\s*$/.exec(match[0].slice(0, operator))?.[1];
    if (name !== undefined && switchMethod(name)) writtenKeys.push([match[1]!, match.index, name]);
    if (/^(?:=|&&=|\|\|=|\?\?=)$/.test(match[0].slice(operator))) writtenStarts.push([match[1]!, skip(match.index + match[0].length)]);
  }
  for (const match of m.matchAll(FILLING_CALL)) {
    const chain = chainBefore(match.index);
    const root = chain.split(".")[0]!;
    if (root === "" || !declared.has(root) || platformRoot(root)) continue;
    const open = match.index + match[0].length - 1;
    // A push or an unshift keeps its receiver where it stands (it gives a count), and so does another filling method
    // that is a statement of its own (`m.set(k, v);`): the receiver's name is the chain's only one.
    const rootAt = back(match.index - 1) - root.length + 1;
    if (!chain.includes(".")) {
      const before = back(rootAt - 1);
      const statement = (before < 0 || ";{})".includes(m[before]!)) && /^\s*(?:[;}]|$)/.test(m.slice(closeAt(open) + 1, closeAt(open) + 64));
      if (match[1] === "push" || match[1] === "unshift" || statement) kept.add(rootAt);
    }
    const args = argumentStarts(open);
    const from = match[1] === "splice" ? 2 : 0;
    const to = match[1] === "fill" || match[1] === "add" ? 1 : match[1] === "set" ? 2 : args.length;
    for (const at of args.slice(from, to)) writtenStarts.push([root, skip(at)]);
  }
  /**
   * Whether a variable of the script's own container is handed on (round 8), read script-wide (fail closed): each place
   * its name stands is its declaration or a write of it with a fresh object, list, `Map` or `Set`, a write of a member
   * of it, a `push` or an `unshift` on it, another filling method as a statement of its own, a read of its `length`,
   * or, outside a `--raw` run, the script's top-level `return` of it; any other hands it on, as the walk reads it.
   */
  let places: Map<string, number[]> | undefined;
  const handedMemo = new Map<string, boolean>();
  const handedName = (name: string): boolean => {
    let answer = handedMemo.get(name);
    if (answer !== undefined) return answer;
    if (!places) {
      places = new Map();
      for (const match of m.matchAll(FREE_NAME)) {
        const list = places.get(match[0]);
        if (list) list.push(match.index);
        else places.set(match[0], [match.index]);
      }
    }
    answer = (places.get(name) ?? []).some((at) => {
      if (kept.has(at)) return false;
      const after = m.slice(at + name.length, at + name.length + 64);
      if (/^\s*\.\s*length(?![\w$])/.test(after) || FRESH_WRITE.test(after)) return false;
      const before = m.slice(Math.max(0, at - 16), at);
      if (/(?<![\w$.])(?:var|let|const)\s+$/.test(before) && /^\s*(?:[;,]|$)/.test(after)) return false;
      return raw || !/(?<![\w$.])return\s+$/.test(before) || !/^\s*(?:[;}]|$)/.test(after) || !topLevel(at);
    });
    handedMemo.set(name, answer);
    return answer;
  };
  // A key the script's own container's member is written under (`o[k] = v`) is kept there as a written value is: it
  // counts where the script hands the container on (review round 8), as the walk reads it; a member read by a key, or
  // one of a platform object, is read where it stands.
  for (const [root, open] of keyWrites) {
    const close = closeAt(open);
    if (!platformRoot(root) && /^\s*=(?![=>])/.test(m.slice(close + 1, close + 8))) writtenStarts.push([root, skip(open + 1)]);
    else starts.push(skip(open + 1));
  }
  for (const [root, at, name] of writtenKeys) if (handedName(root)) note(at, `${name} as a key`);
  for (const [root, start] of writtenStarts) if (handedName(root)) starts.push(start);
  // A JSON copy (`JSON.parse(JSON.stringify(x))`, directly or through a variable written only so) holds what x holds,
  // which the container x is reads where it stands.
  const copied = (text: string): boolean => {
    const argument = /^JSON\s*\.\s*parse\s*\(\s*(?:(JSON\s*\.\s*stringify\s*\()|([A-Za-z_$][\w$]*)\s*\))/.exec(text);
    if (!argument) return false;
    if (argument[1]) return true;
    const values = declared.has(argument[2]!) ? assigned(argument[2]!) : undefined;
    return values !== undefined && values.length > 0 && values.every((value) => /^\s*JSON\s*\.\s*stringify\s*\(/.test(value));
  };
  for (const [start, fold] of folds.at)
    if (fold.name.kind !== "text" && /^JSON\s*\.\s*parse\s*\(/.test(m.slice(start, start + 16)) && !copied(m.slice(start, start + MAX_KEY))) starts.push(start);
  // A declaration after a case's or a label's `:` is a statement, which the join reader does not read.
  const read = starts.filter((k) => k < m.length && !"]}),".includes(m[k]!) && !/^(?:var|let|const)(?![\w$])/.test(m.slice(k, k + 6)));
  for (const key of keys) if (switchMethod(key.text)) note(key.at, `${key.text} as a key`);
  // The script's own text the scan cannot spell may be any name (the lead's ruling (A), round 8), and so may a decoding
  // of it it cannot fold (round 4): either makes the script one of the class, whose text test reads it as naming every
  // target. A run-time read, and a decoding the scan cannot tell from one, are ordinary unknowns: they make the form
  // only beside a known part that may complete a switch method's name (containerView).
  // A value the join reader reads with a part it cannot read, which is no value read at run time (RUNTIME_NAME), keeps
  // the script's own text that may reach it (FIX-292 round 3, the scan's default, the lead's call of 05:02, 2026-12-18):
  // the runs of a switch method's name its own text holds there, with any text around them, so the whole-name form
  // and the straddle keep through any route the scan does not follow; for the text test, any of them in any order.
  const unreadPart = unreadParts();
  const scanned = scannedNames(masked, read, (k) => folds.operand(k)).map((name, i) => {
    if (name.kind === "text" || !unreadPart(name)) return name;
    // An object's key, which stands where a value may (`{ k: v }`), is no value: its value is read apart.
    if (/^(?:[A-Za-z_$][\w$]*|\d+)\s*:(?!:)/.test(m.slice(read[i]!, read[i]! + MAX_KEY + 8))) return name;
    const own = folds.reached(read[i]!);
    if (own === undefined) return { kind: "choice", of: [name, UNREAD_NAME] } as SpelledName;
    if (own.length === 0) return name;
    appendSpelling(spelledTexts, repeated({ kind: "choice", of: own }));
    return { kind: "choice", of: [name, repeated({ kind: "choice", of: [UNKNOWN_NAME, ...own] })] } as SpelledName;
  });
  const names = containerNames(scanned);
  const spelledOnly: Array<{ name: SpelledName; raw: SpelledName; at: number }> = [];
  let firm = false;
  names.forEach((name, i) => {
    if (name.kind === "text") {
      if (switchMethod(name.text)) {
        note(read[i]!, `'${name.text}' kept in a container`);
        firm = true;
      }
    } else if (name.kind !== "unknown") spelledOnly.push({ name, raw: scanned[i]!, at: read[i]! });
  });
  if (!firm && spelledOnly.length > 0 && maySpellSwitchMethod(spelledOnly.map((one) => one.name))) {
    const first = spelledOnly.slice(0, 16).find((one) => maySpellSwitchMethod([one.name])) ?? spelledOnly[0]!;
    const mixed = mixedOnly(spelledOnly.map((one) => one.raw));
    out.push({ offset: first.at, what: "a name that may spell a never-list method, kept in a container", ...(mixed ? { mixed: true as const } : {}) });
  }
  out.sort((a, b) => a.offset - b.offset);
  // The script's own text an operand the scan read as a run-time value may hold (FIX-292), for the text test.
  const ownSpellings = [...folds.spellings, ...spelledTexts];
  if (out.length > 0 && ownSpellings.length > 0) out[0] = { ...out[0]!, spelling: { kind: "choice", of: ownSpellings } };
  return out;
}

/** The language's functions that give a number or a truth, by their paths, as `.call` and `.apply` run them (round 8). */
const VALUED_FUNCTIONS =
  /^(?:Math\.[A-Za-z0-9_$]+|Number(?:\.(?:parseInt|parseFloat|isInteger|isFinite|isNaN|isSafeInteger))?|parseInt|parseFloat|isNaN|isFinite|Boolean|Array\.isArray|Date\.(?:parse|UTC|now))$/;
/** The dotted path of names that ends just before `k` (`Math.max` before `.apply`), spaces dropped; empty for none. */
function pathBefore(m: string, k: number): string {
  const words: string[] = [];
  let at = k - 1;
  for (let steps = 0; steps < 16; steps++) {
    while (at >= 0 && /\s/.test(m[at]!)) at--;
    const end = at;
    while (at >= 0 && WORDISH.test(m[at]!)) at--;
    if (at === end) return "";
    words.unshift(m.slice(at + 1, end + 1));
    let dot = at;
    while (dot >= 0 && /\s/.test(m[dot]!)) dot--;
    if (m[dot] !== "." || m[dot - 1] === ".") return words.join(".");
    at = dot - 1;
  }
  return "";
}
/** The numbers a character code read from a list may be, at most (review round 8). */
const MAX_LISTED_CODES = 256;
/** How many times its text the operands of a scan read in all before one is unread (round 8). */
const OPERAND_WORK = 16;
/** A name where it stands as one, not a member's (round 8). */
const FREE_NAME = new RegExp(`${FREE}[A-Za-z_$][\\w$]*`, "g");
/** A write of a fresh object, list, `Map` or `Set` (round 8). */
const FRESH_WRITE = /^\s*=(?!=)\s*(?:\{|\[|new\s+(?:Map|Set|Array|Object)\s*\()/;
/** A filling method's call: its name and its `(` (round 8). */
const FILLING_CALL = /\.\s*(push|unshift|splice|fill|set|add)\s*\(/g;

/** A value written to a variable that is data: parsed JSON, a literal, the run's parameters. */
const DATA_VALUE = /^\s*(?:JSON\s*\.\s*parse\s*\(|[{['"`\d-]|A4S\s*\.\s*params\b|(?:true|false|null|undefined)\b)/;

/** The offset of the `open` bracket that the `close` at `at` closes, within MAX_BACK characters; -1 past them. */
function matchBack(m: string, at: number, open: string, close: string): number {
  let depth = 0;
  for (let i = at; i >= 0 && i > at - MAX_BACK; i--) {
    const c = m[i]!;
    if (c === close) depth++;
    else if (c === open && --depth === 0) return i;
  }
  return -1;
}

/** The second argument of a call whose arguments start at `at`, as text, if it has one at depth 0. */
function secondArgument(m: string, at: number): string | undefined {
  let depth = 0;
  for (let i = at; i < m.length && i < at + 4096; i++) {
    const c = m[i]!;
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return undefined;
      depth--;
    } else if (c === "," && depth === 0) return m.slice(i + 1, i + 64).trimStart();
  }
  return undefined;
}

/**
 * Whether an offset stands outside every function body (`function … { … }`): there `this` is the
 * global object. One pass: a `{` after a `function` head opens a body, every other one a block.
 */
/**
 * Whether an offset stands in the body of a method: a function written as an object literal's value (`name: function`)
 * or a prototype's member (`X.prototype.name = function`), whose `this` is the object it is called on. One pass.
 */
function methodBodyOf(m: string): (offset: number) => boolean {
  const method = new Uint8Array(m.length + 1);
  const braces: Array<boolean | null> = [];
  const bodies: boolean[] = [];
  let pending: boolean | null = null;
  for (let i = 0; i < m.length; i++) {
    const c = m[i]!;
    if (c === "f" && m.startsWith("function", i) && !WORDISH.test(m[i - 1] ?? " ") && !WORDISH.test(m[i + 8] ?? " ")) {
      let b = i - 1;
      while (b >= 0 && /\s/.test(m[b]!)) b--;
      pending =
        m[b] === ":" ||
        (m[b] === "=" && !"=!<>".includes(m[b - 1] ?? " ") && /\.\s*prototype\s*(?:\.\s*[\w$]+|\[[^\]\n]{0,256}\])\s*$/.test(m.slice(Math.max(0, b - 300), b)));
    } else if (c === "{") {
      braces.push(pending);
      if (pending !== null) bodies.push(pending);
      pending = null;
    } else if (c === "}") {
      const was = braces.pop();
      if (was !== null && was !== undefined) bodies.pop();
    }
    method[i] = bodies.length > 0 && bodies[bodies.length - 1] ? 1 : 0;
  }
  return (offset) => method[offset] === 1;
}

function topLevelOf(m: string): (offset: number) => boolean {
  const inside = new Int32Array(m.length + 1);
  const stack: boolean[] = [];
  let bodies = 0;
  let pending = false;
  for (let i = 0; i < m.length; i++) {
    const c = m[i]!;
    if (c === "f" && m.startsWith("function", i) && !WORDISH.test(m[i - 1] ?? " ") && !WORDISH.test(m[i + 8] ?? " ")) pending = true;
    else if (c === "{") {
      stack.push(pending);
      if (pending) bodies++;
      pending = false;
    } else if (c === "}") {
      if (stack.pop()) bodies--;
    }
    inside[i] = bodies;
  }
  return (offset) => (inside[offset] ?? 0) === 0;
}

/** `var`, `let` and `const`, each declarator of which declares a name or a pattern's names. */
const DECLARATION_HEAD = /(?<![\w$.])(?:var|let|const)(?![\w$])/g;
const NAMED = /(?<![\w$.])(?:function\s*(?:\*\s*)?|class\s+)([A-Za-z_$][\w$]*)/g;
const PARAMETER_LIST =
  /(?<![\w$.])function\b[^(]{0,200}\(([^)]{0,2000})\)|\(([^()]{0,2000})\)\s*=>|(?<![\w$])([A-Za-z_$][\w$]*)\s*=>|(?<![\w$.])catch\s*\(([^)]{0,200})\)/g;
const NAMES = /[A-Za-z_$][\w$]*/g;

/**
 * The names a script declares: each declarator of `var`, `let` and `const` (a pattern's names too),
 * a function or class name, a parameter (not what a default reads), a caught value. A name a
 * default or an initializer reads is not one.
 */
export function declaredNames(m: string): Set<string> {
  const out = new Set<string>();
  // The bracket each open one closes with, so that a value is stepped over at once (linear).
  const closes = new Int32Array(m.length).fill(-1);
  const open: number[] = [];
  for (let i = 0; i < m.length; i++) {
    const c = m[i]!;
    if (c === "(" || c === "[" || c === "{") open.push(i);
    else if ((c === ")" || c === "]" || c === "}") && open.length > 0) closes[open.pop()!] = i;
  }
  for (const match of m.matchAll(NAMED)) out.add(match[1]!);
  for (const match of m.matchAll(PARAMETER_LIST)) {
    const list = match[1] ?? match[2] ?? match[3] ?? match[4] ?? "";
    for (const name of bindings(list)) out.add(name);
  }
  for (const match of m.matchAll(DECLARATION_HEAD)) {
    // Each declarator up to its `=` or `,` at depth 0; the list ends at `;`, an `in`/`of`, or a bracket it did not open.
    let depth = 0;
    let declarator = "";
    let inValue = false;
    const end = Math.min(m.length, match.index + 100_000);
    for (let i = match.index + match[0].length; i < end; i++) {
      const c = m[i]!;
      if (inValue && depth === 0 && (c === "(" || c === "[" || c === "{")) {
        if (closes[i]! < 0) break;
        i = closes[i]!;
        continue;
      }
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && (c === ";" || (c === "\n" && inValue && !/[,=+\-*/%&|^?:.(]\s*$/.test(m.slice(Math.max(0, i - 4), i))))) break;
      if (depth === 0 && c === "=" && m[i + 1] !== "=" && m[i - 1] !== "=" && m[i - 1] !== "!" && m[i - 1] !== "<" && m[i - 1] !== ">") {
        if (!inValue) for (const name of bindings(declarator)) out.add(name);
        inValue = true;
        continue;
      }
      if (depth === 0 && c === ",") {
        if (!inValue) for (const name of bindings(declarator)) out.add(name);
        declarator = "";
        inValue = false;
        continue;
      }
      if (!inValue) {
        if (depth === 0 && /^\s(?:in|of)\s/.test(m.slice(i, i + 4))) break;
        declarator += c;
      }
    }
    if (!inValue) for (const name of bindings(declarator)) out.add(name);
  }
  return out;
}

/** The names a parameter list, a declarator or a pattern binds: not those its defaults or computed keys read. */
function bindings(list: string): string[] {
  let kept = "";
  let depth = 0;
  let defaultAt = -1;
  for (let i = 0; i < list.length; i++) {
    const c = list[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      depth--;
      if (defaultAt >= 0 && depth < defaultAt) defaultAt = -1;
    } else if (c === "," && depth === defaultAt) defaultAt = -1;
    else if (c === "=" && defaultAt < 0 && !"=>".includes(list[i + 1] ?? "") && !"=!<>".includes(list[i - 1] ?? "")) {
      defaultAt = depth;
      continue;
    }
    if (defaultAt < 0) kept += c;
  }
  // A pattern's key before its `:` names a member, not a binding (`{ a: b }` binds b).
  return (kept.replace(/(?<![\w$])[\w$]+\s*:/g, " ").match(NAMES) ?? []).filter((name) => name !== "in" && name !== "of");
}

/**
 * A decoder's or a character-code function's name where the code names it: the engine's (`String`'s, the global
 * decoders, `JSON.parse`) and the platform's documented decoders and decrypting or XML-parsing methods.
 */
const FOLD_NAME =
  /(?<![\w$])(fromCharCode|fromCodePoint|decodeURIComponent|decodeURI|unescape|parse|base64Decode|base64DecodeAsBytes|urlDecode|unEscapeHTML|decrypt|parseXML|xmlToJSON|getXMLText)(?![\w$])/g;
const CHAR_CODE_FUNCTIONS: Readonly<Record<string, (...codes: number[]) => string>> = {
  fromCharCode: String.fromCharCode,
  fromCodePoint: String.fromCodePoint,
};
/** The engine's decoders of one string, global functions. */
const GLOBAL_DECODERS: Readonly<Record<string, TextDecoding>> = {
  decodeURIComponent: engineDecoding(decodeURIComponent),
  decodeURI: engineDecoding(decodeURI),
  unescape: engineDecoding(unescape),
};
/**
 * The platform's decoders, as methods of any receiver (the scan cannot type one): folded for a known input, but a
 * decryption and XML parsing, which no reader folds (`undefined`).
 */
const METHOD_DECODERS: Readonly<Record<string, TextDecoding | undefined>> = {
  base64Decode: base64Text,
  base64DecodeAsBytes: base64Text,
  urlDecode: urlText,
  unEscapeHTML: htmlText,
  decrypt: undefined,
  parseXML: undefined,
  xmlToJSON: undefined,
  getXMLText: undefined,
};
/** The script's own text as the scan reads it (FIX-152 round 4): a word that is no member, a spaced dot's too. */
const ROOT_WORD = /(?=[A-Za-z_$])(?<![\w$.])(?<!\.\s*)[A-Za-z_$][\w$]*/g;
/** A spread's argument (`...x`), which ROOT_WORD reads as a member. */
const SPREAD_WORD = /\.\.\.\s*([A-Za-z_$][\w$]*)/g;
/** A call of a member by its name: from its dot, unambiguous. */
const METHOD_CALL = /\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
/** A call of a generator's `next`, or Rhino's `send`, to its `(`. */
const DRIVE_CALL = /\.\s*(?:next|send)\s*\(/g;
/** The words before an object's method key that make it an accessor or an async method, and that key's start. */
const METHOD_MODIFIERS: ReadonlySet<string> = new Set(["get", "set", "async"]);
const MODIFIED_KEY = /^\*?\s*[A-Za-z_$][\w$]*\s*\(/;
/** Words a value follows. */
const VALUE_WORDS: ReadonlySet<string> = new Set(["return", "yield", "throw", "await", "typeof", "void", "delete", "in", "of", "case"]);
/** A call of what a call or a member by brackets gives (`f()()`, `o[k]()`): no method the scan can name. */
const CALLED_BRACKET = /[\])]\s*\(/g;
/** Words that make no text of the script's own another: keywords, and built-ins that make text, numbers or truths of their arguments. */
const OWN_WORDS: ReadonlySet<string> = new Set([
  "var",
  "let",
  "const",
  "function",
  "return",
  "if",
  "else",
  "for",
  "each",
  "while",
  "do",
  "break",
  "continue",
  "switch",
  "case",
  "default",
  "typeof",
  "void",
  "in",
  "of",
  "instanceof",
  "delete",
  "yield",
  "await",
  "async",
  "true",
  "false",
  "null",
  "undefined",
  "NaN",
  "Infinity",
  "String",
  "Number",
  "Boolean",
  "Math",
  "JSON",
  "Array",
  "Object",
  "Set",
  "Map",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "decodeURIComponent",
  "decodeURI",
  "unescape",
  "encodeURIComponent",
  "encodeURI",
  "escape",
  // The language's reflection and symbols, and the statements of the script's own code (FIX-292): what they give of
  // the script's own values is its own.
  "Reflect",
  "Symbol",
  "throw",
  "try",
  "catch",
  "finally",
  "class",
  "extends",
  "static",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "RegExp",
  "Promise",
  "WeakMap",
  "WeakSet",
]);
/** The methods whose call keeps a text the script's own (never-text.ts's TEXT_METHODS, the callbacks', the decoders'). */
const OWN_METHODS: ReadonlySet<string> = new Set([
  ...TEXT_METHODS,
  ...ELEMENT_CALLBACK_METHODS,
  "sort",
  "reduce",
  "reduceRight",
  "base64Decode",
  "base64DecodeAsBytes",
  "urlDecode",
  "unEscapeHTML",
  "xmlToJSON",
  "getXMLText",
  "decrypt",
  "parse",
  "stringify",
  "fromCharCode",
  "fromCodePoint",
  "isArray",
  // A list's copy, its elements, keys and entries (review round 6): `Array.from`, `Array.of`, `values()`, `shift`, ….
  "from",
  "of",
  "values",
  "keys",
  "entries",
  "shift",
  "pop",
  // Round 8 (the lead's ruling (A)): the language's methods of the script's own values: a list's removed elements, a
  // `Map`'s, a pattern's, a number's, a method run by `.call` or `.apply`, a function bound.
  "splice",
  "fill",
  "flat",
  "get",
  "has",
  "delete",
  "match",
  "exec",
  "test",
  "search",
  "localeCompare",
  "toFixed",
  "toPrecision",
  "toExponential",
  "toLocaleString",
  "call",
  "apply",
  "bind",
  // Review round 9 (the default (ii)): a generator's methods, which give what the script's own code yields: the
  // literals of its receiver's reading, the generator's.
  "next",
  "send",
  "return",
  "throw",
]);
/** Functions whose result is text, a number or a truth: a value written with one holds no container. */
const TEXT_FUNCTIONS: ReadonlySet<string> = new Set([
  "String",
  "Number",
  "Boolean",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "encodeURI",
  "decodeURIComponent",
  "decodeURI",
  "escape",
  "unescape",
]);
/** Methods whose result is text, a number or a truth, of any receiver. */
const TEXT_RESULTS: ReadonlySet<string> = new Set([
  "join",
  "toString",
  "toLowerCase",
  "toUpperCase",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "trim",
  "trimStart",
  "trimEnd",
  "trimLeft",
  "trimRight",
  "padStart",
  "padEnd",
  "repeat",
  "replace",
  "replaceAll",
  "substring",
  "substr",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "normalize",
  "toFixed",
  "toPrecision",
  "indexOf",
  "lastIndexOf",
  "includes",
  "startsWith",
  "endsWith",
  "stringify",
  "fromCharCode",
  "fromCodePoint",
  "base64Decode",
  "urlDecode",
  "unEscapeHTML",
]);
/** The language's functions that write what their other arguments give into their first (FIX-292). */
const WRITING_PATHS: ReadonlySet<string> = new Set([
  "Object.defineProperty",
  "Object.defineProperties",
  "Object.assign",
  "Reflect.set",
  "Reflect.defineProperty",
]);
/** The functions that make a list of a list's elements or an object's keys, values or entries, which read their argument. */
const LIST_PATHS: ReadonlySet<string> = new Set(["Array.from", "Array.of", "Object.keys", "Object.values", "Object.entries"]);
/**
 * The methods of OWN_METHODS whose result is no join of the script's literals (FIX-152 round 6): a character, a part, a
 * number, a truth, a decoding of a text or a character code's text (review round 8); the one reader spells no value made
 * with one (it is the script's own text it cannot spell).
 */
const UNJOINED_METHODS: ReadonlySet<string> = new Set([
  "fromCharCode",
  "fromCodePoint",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "endsWith",
  "includes",
  "indexOf",
  "lastIndexOf",
  "normalize",
  "padEnd",
  "padStart",
  "replace",
  "replaceAll",
  "startsWith",
  "substr",
  "substring",
  "trim",
  "trimEnd",
  "trimLeft",
  "trimRight",
  "trimStart",
  "every",
  "some",
  "findIndex",
  "findLastIndex",
  "isArray",
  "stringify",
  "has",
  "delete",
  "match",
  "exec",
  "test",
  "search",
  "localeCompare",
  "toFixed",
  "toPrecision",
  "toExponential",
  "call",
  "apply",
  "bind",
]);
/** Of OWN_METHODS, those whose result is a number or a truth (round 8). */
const VALUED_METHODS: ReadonlySet<string> = new Set([
  "charCodeAt",
  "codePointAt",
  "endsWith",
  "includes",
  "indexOf",
  "lastIndexOf",
  "startsWith",
  "every",
  "some",
  "findIndex",
  "findLastIndex",
  "isArray",
  "has",
  "delete",
  "test",
  "search",
  "localeCompare",
  "toFixed",
  "toPrecision",
  "toExponential",
]);
/** The literals one value of the script's own text is read as a join of, at most: past them the one reader does not spell it. */
const MAX_PIECES = 1024;

/** Keep one conservative marker for all spellings beyond the storage limit. */
function appendSpelling(into: SpelledName[], name: SpelledName): void {
  if (into.length < MAX_PIECES) into.push(name);
  else if (into.length === MAX_PIECES) into.push(UNREAD_NAME);
}
/** The platform globals the scan reads a decoder of, which is the script's own text only as such a call. */
const DECODER_OWNERS: ReadonlySet<string> = new Set(["gs", "GlideStringUtil"]);
/** Such a call, from the end of its owner's word: anchored. */
const DECODER_CALL = /\s*\.\s*(?:base64Decode|base64DecodeAsBytes|urlDecode|unEscapeHTML|xmlToJSON|getXMLText)\s*\(/y;
/** The platform's decryption of a new encrypter, from its `new`: anchored. */
const ENCRYPTER = /new\s+GlideEncrypter\s*\(\s*\)\s*\.\s*decrypt\s*\(/y;
/** A `Set` the script makes of its own elements. */
const NEW_SET =
  /new\s+(?:Set|Map|WeakSet|WeakMap|Array|String|Object|Number|Boolean|Error|TypeError|RangeError|SyntaxError|ReferenceError|EvalError|URIError|RegExp|Promise)\s*\(/y;
/** A `new` of a name, from its `new`: anchored. */
const NEW_NAME = /new\s+([A-Za-z_$][\w$]*)\s*\(/y;
/** A named function's start: its name. */
const FUNCTION_NAME = /^function\s*(?:\*\s*)?([A-Za-z_$][\w$]*)/;
/** A key of an object literal whose value is a function (`f: function`, `f() {`): a method of the script's own. */
const OWN_METHOD_KEY = /[{,]\s*(?:async\s+)?(?:\*\s*)?([A-Za-z_$][\w$]*)\s*(?::\s*function\b|\([^()]{0,256}\)\s*\{)/g;
/** A reading function given as a callback (`map(String)`, `forEach(gs.info)`), which puts nothing into the list. */
const READING_CALLBACK = /^(?:String|Number|Boolean|parseInt|parseFloat|gs\s*\.\s*(?:info|log|debug|warn|error|print))\s*[,)]/;
/** A parameter list that holds a pattern (a rest's too). */
const PARAMETER_PATTERN = /(?:^|,)\s*(?:\.\.\.\s*)?[{[]/;
/** A parameter's pattern of names alone: an array's (holes too) or an object's, keys and names, nothing else. */
const PLAIN_PATTERN = /^(?:\[[\s\w$,]*\]|\{[\s\w$,:]*\})$/;
/** A decoder given as a callback (`parts.map(gs.base64Decode)`), at the argument's start. */
const DECODER_REFERENCE =
  /^(?:(?:gs|GlideStringUtil)\s*\.\s*(?:base64Decode|base64DecodeAsBytes|urlDecode|unEscapeHTML)|decodeURIComponent|decodeURI|unescape)\s*[,)]/;
/** What may follow a value that goes on whole: its end (a statement's, an argument's, a container's), a choice's `:`. */
const WHOLE_VALUE_END = /[;,)\]}:\n]/;
/** A line that ends with one, or a next that starts with one, holds one value across it. */
const OPERATOR_END = /[-+*/%&|^!~<>=?:,.([{]/;
const OPERATOR_START = /[-+*/%&|^<>=?:.,]/;
/** A compound write of a variable (`x += v`), to its `=`. */
const COMPOUND_WRITE = /(?=[A-Za-z_$])(?<![\w$.])(?<!\.\s*)([A-Za-z_$][\w$]*)\s*(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=)/g;
/** A loop's head over a container (`for (var p of parts)`, Rhino's `for each`), to its `in` or `of`. */
const LOOP_HEAD = /(?<![\w$.])for\s*(?:each\s*)?\(\s*(?:var\s+|let\s+|const\s+)?([A-Za-z_$][\w$]*)\s+(?:in|of)(?![\w$])/g;
/** A loop's head that destructures (`for (var [i, p] of …)`), to its pattern's bracket. */
const DESTRUCTURED_HEAD = /(?<![\w$.])for\s*(?:each\s*)?\(\s*(?:var\s+|let\s+|const\s+)?[[{]/g;
/**
 * A function's or a class's declared name, and a catch's parameter: none of them the script's own text. A generator's
 * `*` takes its own white space, so one run (a masked comment) splits one way (review round 4's audit).
 */
const DECLARED_FUNCTION = /(?<![\w$.])(?:function|class)\s*(?:\*\s*)?([A-Za-z_$][\w$]*)/g;
const CATCH_PARAMETER = /(?<![\w$.])catch\s*\(\s*([A-Za-z_$][\w$]*)/g;
/** The bracket that closes a pattern a value is written to (`var [a] = v`, `({ a } = v)`). */
const PATTERN_CLOSE = /[\]}](?=\s*=(?![=>]))/g;
/** A function's head, to its parameters' `(`. */
const FUNCTION_START = /(?<![\w$.])function\b\s*(?:\*\s*)?(?:[A-Za-z_$][\w$]*\s*)?\(/g;
/** A function's head where it starts, to its parameters' `(` (FIX-292's replacement callbacks). */
const FUNCTION_HEAD = /^(?:async\s+)?function\b\s*(?:\*\s*)?(?:[A-Za-z_$][\w$]*\s*)?\(/;
/** A function's name just before its parameters: the words before a `(` that are no callee. */
const FUNCTION_NAMED = /(?<![\w$.])function\s*(?:\*\s*)?$/;
/** `String(…)`, the global's: a conversion of what it is given (its first letter tested first: the look back runs once a name). */
const STRING_CALL = /(?=S)(?<![\w$.])(?<!\.\s*)String\s*\(/g;
/** The own-text reader's steps in all, and the names it reads inside one another, at most. */
const MAX_OWN_WORK = 1 << 16;
const MAX_OWN_DEPTH = 16;
/** The names that hold one value the scan reads where it may come from (regionRuns), at most: past them, any text. */
const MAX_REGION_NAMES = 64;
/** The stores of a container into another variable the scan follows inside one another (unfilled), at most: past them, unread. */
const MAX_STORE_DEPTH = 256;
/** The script's own literals reachedPieces reads for one decoder's input, at most: past them, unread (fail closed). */
const MAX_REACHED_PIECES = 4096;
/** The script's own literals reaching a decoding through parts the join reader does not read that ownCombos joins, at most. */
const MAX_OWN_COMBO_PIECES = 3;
/**
 * The characters the container backstop reads for what the script's own text may give values (reached), in all, at
 * most: values inside one another are each read whole, so past it a value is unread (fail closed).
 */
const MAX_REACHED_WORK = 1 << 22;
/** The language's functions that keep their argument's letters, by their call's start: an encoding, a URL's or JSON's, a conversion to text. */
const KEEPING_CALL = /^(String|encodeURIComponent|encodeURI|escape|decodeURIComponent|decodeURI|unescape|JSON\s*\.\s*(?:stringify|parse))\s*\(/;
/** A call of an element of a function's own `arguments` (`arguments[0]()`), whose `this` is that object. */
const ARGUMENTS_RUN = /(?<![\w$.])arguments\s*\[[^\]]*\]\s*\(/;
/** The methods an argument of which may be part of their result, or of what they fill or run (regionRuns). */
const VALUE_ARGUMENT_METHODS: ReadonlySet<string> = new Set([
  "concat",
  "join",
  "call",
  "apply",
  "bind",
  "replace",
  "replaceAll",
  "padStart",
  "padEnd",
  "with",
  "of",
  "from",
  "stringify",
  "parse",
]);
/** The language's functions an argument of which is part of their result (regionRuns). */
const KEEPING_FUNCTIONS: ReadonlySet<string> = new Set([
  "String",
  "encodeURIComponent",
  "encodeURI",
  "escape",
  "decodeURIComponent",
  "decodeURI",
  "unescape",
  "Array",
]);
/** The decoders that keep a text's letters as they stand, by their names, and the escapes they read (the walk's LETTER_DECODERS). */
const LETTER_DECODINGS: Readonly<Record<string, LetterEscapes>> = {
  decodeURIComponent: "uriComponent",
  decodeURI: "uri",
  unescape: "unescape",
  parse: "json",
  urlDecode: "plus",
  unEscapeHTML: "html",
};
/** A text that is a whole name of a switch method (a call matcher's of every receiver, `setCurrentApplicationId`). */
const wholeSwitch = (text: string): boolean => text.length <= 200 && neverCallHit(undefined, text)?.pattern.startsWith("*.") === true;
/** A text's `concat` run by `.call` on another value, by its call's start. */
const CONCAT_CALL = /^(?:String\s*\.\s*prototype|''|"")\s*\.\s*concat\s*\.\s*call\s*\(/;
/** The text methods whose result is one character or none of its receiver's runs, a number or a truth: none keeps a run. */
const CHARACTER_PICKS: ReadonlySet<string> = new Set(["at", "charAt", "charCodeAt", "codePointAt", "split"]);
/** A loop's head over a list literal (`for (var x of [`), before the list's `[`. */
const LOOP_LIST = /(?<![\w$.])for\s*(?:each\s*)?\(\s*(?:var|let|const)?\s*([A-Za-z_$][\w$]*)\s+(?:of|in)\s*$/;
/** The global object's names, through which a decoder or `String` is reached. */
const GLOBAL_WORDS: ReadonlySet<string> = new Set(["global", "globalThis", "this"]);
/** A number as the code writes one, anchored and unambiguous (each alternative starts apart): no sign, which is read before it. */
const NUMBER = /^(?:0[xX][\da-fA-F]+|0[oO][0-7]+|0[bB][01]+|\d+(?:\.\d*)?(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)$/;
/** The characters a character-code call is folded to, at most; a longer one is unread. */
const MAX_FOLDED = 4096;
/** A run's parameter by its text: `A4S.params`, its members by name or bracket. */
const RUN_PARAMETER = /^A4S\s*\.\s*params(?:\s*\.\s*[\w$]+|\s*\[[^\]\n]{0,256}\])*$/;
/** The methods whose result is a value read at run time (rules/unmodeled.ts's RUNTIME_READS). */
const RUNTIME_READS: ReadonlySet<string> = new Set([
  "getValue",
  "getDisplayValue",
  "getUniqueValue",
  "getProperty",
  "getContent",
  "getContentBase64",
  "getContentStream",
  "getDecryptedValue",
  "getBody",
  "getParameter",
  "getHeader",
  "getTextContent",
  "getNodeText",
]);
/** The groups of globals whose reads are the platform's or the engine's. */
const PLATFORM_GROUPS: ReadonlySet<string> = new Set(["ecmascript", "rhino", "platform", "platform-internal", "wrapper", "business-rule-context"]);
/** A global whose reads are the platform's or the engine's: none of Java's ways (FIX-159's one set), whatever its group. */
const platformGlobal = (name: string): boolean => !JAVA_ROOTS.has(name) && PLATFORM_GROUPS.has(serverGlobal(name)?.id ?? "");
/** A name the code updates in place: `++`, `--` or a compound assignment. */
const UPDATED = /(?:\+\+|--)\s*([A-Za-z_$][\w$]*)|(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:\+\+|--|(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=))/g;
/** A value text that is one number, up to where its statement or declarator ends. */
const NUMBER_VALUE = /^\s*([-+]?\s*[\w.]+)\s*(?:[;,)\n]|$)/;

/** A range of the script's text as the scan's one reader of the script's own literals reads it (FIX-152 round 6). */
interface OwnRead {
  /** Every part of it is the script's own text. */
  readonly own: boolean;
  /** The literals it is a join of, where it is one (`joinable`): its own, and its names' writes', lists' and fills'. */
  readonly pieces: ReadonlySet<string>;
  readonly joinable: boolean;
  /** The read reached a bound of the reader (MAX_PIECES, MAX_OWN_DEPTH, MAX_OWN_WORK): what it read is not all of it. */
  readonly bounded: boolean;
  /** No method it runs makes a character its pieces do not hold (round 8: CHARACTER_METHODS, a number's or a truth's). */
  readonly preserving: boolean;
  /** A method it runs gives a number or a truth. */
  readonly valued: boolean;
}
interface OwnReader {
  own(start: number, end: number): boolean;
  /** The runs of a switch method's name the script's own text holds where a name's value may come from; undefined past a bound. */
  regionRuns(word: string): readonly string[] | undefined;
  /** The runs of a switch method's name the literals in ranges that may be part of a value hold; undefined past a bound. */
  rangeRuns(ranges: ReadonlyArray<readonly [number, number]>): readonly string[] | undefined;
  /** Whether a literal with a letter or a digit is among the places a name's value may come from (regionRuns'); undefined past a bound. */
  regionTelling(word: string): boolean | undefined;
  /** The literals among the places a name's value may come from (regionRuns'); undefined past a bound. */
  regionPieces(word: string): readonly SpelledName[] | undefined;
  /** The literals in ranges that may be part of a value, each a known text; undefined past a bound. */
  rangePieces(ranges: ReadonlyArray<readonly [number, number]>): readonly SpelledName[] | undefined;
  /** What the script's own text may give a value in a range where the join reader reads a part it cannot read; undefined past a bound. */
  reached(start: number, end: number, folded: (ranges: ReadonlyArray<readonly [number, number]>) => SpelledName[]): SpelledName[] | undefined;
  read(start: number, end: number): OwnRead;
  /** The names a loop's head or a function's parameter list writes. */
  readonly iterated: ReadonlySet<string>;
  /** What a loop's variable or a callback's element parameter iterates (round 8): the ranges of the lists, by its name. */
  sources(word: string): Array<[number, number]> | undefined;
  /** Where a value that starts at an offset ends; undefined past a bracket that does not close. */
  valueEnd(at: number): number | undefined;
}

/** The decoders' and the character-code functions' calls of a masked script, as the scan reads them (FIX-152). */
export interface ScanFolds {
  /** Each call by its chain's first offset: what it spells (its fold, an unknown part, or a mark) and where it ends. */
  readonly at: ReadonlyMap<number, { name: SpelledName; end: number }>;
  /**
   * The operand at an offset as the one reader of the script's own literals reads it, for the join reader (scan-names.ts):
   * a decoding's fold; a member's or a call's chain, or a name a loop's head or a parameter list writes, that is the
   * script's own text and a join of its literals, as any number of them (review round 6). Undefined where the join
   * reader reads it itself.
   */
  operand(k: number): { name: SpelledName; end: number } | undefined;
  /** Whether the code names such a function where the scan does not read a call of it: taken as a value, run by `.apply` or `.call`, a tag, String's member by a name it cannot read, the function's name in a string. */
  readonly unread: boolean;
  /** What the script's own text may spell where an operand the scan read is a run-time value or its own text (mixedOperand), for the text test. */
  readonly spellings: readonly SpelledName[];
  /** What the script's own text may give a value that starts at an offset, where the join reader reads a part of it it cannot read (the reader's reached); undefined past a bound. */
  reached(start: number): SpelledName[] | undefined;
}
/** What the scan knows of a script's variables, for a decoder's input (fallback.ts). */
export interface ScanFoldContext {
  /** The classes a variable may hold, by the scan's typing; undefined for one it cannot type. */
  readonly classesOf?: (variable: string) => readonly string[] | undefined;
  /** The masked text of each value assigned to a variable, by its name. */
  readonly assigned?: (variable: string) => readonly string[] | undefined;
  /** Where each value assigned to a variable starts, by its name. */
  readonly assignedAt?: (variable: string) => readonly number[] | undefined;
}
const FOLDS = new WeakMap<MaskedSource, ScanFolds>();

/**
 * The calls that decode a text, read where the scan can (FIX-152, review rounds 2 to 4): `String.fromCharCode`
 * and `String.fromCodePoint` of numbers the code writes (also in a variable written once with one), the engine's
 * `decodeURIComponent`, `decodeURI`, `unescape` and `JSON.parse` of a text the scan's join reader spells whole, also
 * through the global object and by a bracketed name, and the platform's documented decoders of one (of any receiver,
 * keyed at its chain's start). An input read at run time (a run's parameter; a read method's result on `gs`, a
 * platform global or a variable the scan types to a catalogued class) is an unknown part; any other input the scan
 * cannot fold is a mark (never-text.ts), as the walk's: the script's own text where every part of it is (ownRange),
 * else one the scan cannot tell from a read. A read of an XML document the script parses is what the parses give,
 * `String(…)` of a decoding that decoding, and a mapping by a decoder the decoding of the receiver's elements. Such a
 * function named where the scan reads no call of it is unread. Linear: each call's arguments are split once at
 * depth 0, across brackets by their matches, each tested by an anchored, unambiguous pattern, and the join reader
 * reads all inputs in one pass. The first call fixes the context (fallback.ts gives it first).
 */
export function scanFolds(masked: MaskedSource, context: ScanFoldContext = {}): ScanFolds {
  const known = FOLDS.get(masked);
  if (known) return known;
  const { text: m, strings, templates } = masked;
  const n = m.length;
  const at = new Map<number, { name: SpelledName; end: number }>();
  let unread = false;
  let declared: Set<string> | undefined;
  const declaredName = (name: string): boolean => (declared ??= declaredNames(m)).has(name);
  const closeOf = new Int32Array(n + 1).fill(-1);
  const openOf = new Int32Array(n + 1).fill(-1);
  const open: number[] = [];
  for (let i = 0; i < n; i++) {
    const c = m[i]!;
    if (c === "(" || c === "[" || c === "{") open.push(i);
    else if ((c === ")" || c === "]" || c === "}") && open.length > 0) {
      const start = open.pop()!;
      closeOf[start] = i;
      openOf[i] = start;
    }
  }
  const stringAt = new Map(strings.map((literal) => [literal.start, literal]));
  const templateAt = new Map(templates.filter((t) => t.holes.length === 0).map((t) => [t.start, t]));
  const skip = (k: number): number => {
    while (k < n && /\s/.test(m[k]!)) k++;
    return k;
  };
  const back = (k: number): number => {
    while (k >= 0 && /\s/.test(m[k]!)) k--;
    return k;
  };
  /** The word that ends at `k` and where it starts; none for another character. */
  const wordEndingAt = (k: number): [word: string, start: number] | undefined => {
    let start = k;
    while (start >= 0 && WORDISH.test(m[start]!)) start--;
    return start === k ? undefined : [m.slice(start + 1, k + 1), start + 1];
  };
  /**
   * The method or function `.call`, `.apply` or `.bind` at `dot` runs: the name before it (`push` of `[].push.call`,
   * `map` of `Array.prototype.map.call`, `f` of `f.call`); empty for none.
   */
  const runBefore = (dot: number): string => wordEndingAt(back(dot - 1))?.[0] ?? "";
  /** The bodies of the script's own functions by a name (`function f(…) {…}`, `f = function (…) {…}`), read once. */
  let namedBodies: Map<string, Array<[number, number]>> | undefined;
  const bodiesNamed = (word: string): Array<[number, number]> => {
    if (namedBodies === undefined) {
      namedBodies = new Map();
      for (const match of m.matchAll(FUNCTION_START)) {
        const open = match.index + match[0].length - 1;
        const close = closeOf[open]!;
        const brace = close < 0 ? -1 : skip(close + 1);
        if (brace < 0 || m[brace] !== "{" || closeOf[brace]! < 0) continue;
        let named = FUNCTION_NAME.exec(match[0])?.[1];
        if (named === undefined) {
          const eq = back(match.index - 1);
          if (m[eq] === "=" && !"=!<>+-*/%&|^?".includes(m[eq - 1] ?? "")) named = wordEndingAt(back(eq - 1))?.[0];
          else if (m[eq] === ":") named = wordEndingAt(back(eq - 1))?.[0];
        }
        if (named === undefined) continue;
        const list = namedBodies.get(named) ?? [];
        list.push([brace, closeOf[brace]! + 1]);
        namedBodies.set(named, list);
      }
    }
    return namedBodies.get(word) ?? [];
  };
  /** What the script's own text may spell where an operand the scan read stands, for the text test (folds.spellings). */
  const spellings: SpelledName[] = [];
  /** The elements runtimeList reads a name's lists to, by the name (null where it reads none). */
  const listedNames = new Map<string, SpelledName | null>();
  /** Whether a text method's result may keep its receiver's runs: not a pick of characters, a number or a truth. */
  const keeps = (method: string): boolean => !CHARACTER_PICKS.has(method) && !NUMBER_METHODS.has(method) && !BOOLEAN_METHODS.has(method);
  /** The runs of a switch method's name parts hold, each with any text around it (FIX-292, kept on the walk); undefined past switchRuns' bounds. */
  const keptRuns = (parts: readonly SpelledName[]): SpelledName[] | undefined => {
    const runs = switchRuns(parts);
    return runs === undefined
      ? undefined
      : [choiceOf([UNKNOWN_NAME, ...runs.map((run): SpelledName => ({ kind: "join", parts: [UNKNOWN_NAME, textName(run), UNKNOWN_NAME] }))])];
  };
  /** Whether the `yield` at `k` gives the code a value (`v = yield x`, `f(yield x)`): it stands where a value does. */
  const yieldValue = (k: number): boolean => {
    const before = back(k - 1);
    if (before < 0) return false;
    if ("=(,:?[+-*/%&|^!~<>".includes(m[before]!)) return true;
    return VALUE_WORDS.has(wordEndingAt(before)?.[0] ?? "");
  };
  /** The arguments of the call whose `(` is at `k`, as offsets; undefined for one the scan cannot split. */
  const argumentsAt = (k: number): Array<[start: number, end: number]> | undefined => {
    const close = closeOf[k]!;
    // A call's arguments, or a list literal's elements (`[`, review round 8).
    if (close < 0 || m[close] !== (m[k] === "[" ? "]" : ")")) return undefined;
    const out: Array<[number, number]> = [];
    let from = k + 1;
    for (let i = k + 1; i < close; i++) {
      const c = m[i]!;
      if (c === "(" || c === "[" || c === "{") {
        if (closeOf[i]! < 0) return undefined;
        i = closeOf[i]!;
      } else if (c === ",") {
        out.push([from, i]);
        from = i + 1;
        if (out.length > MAX_FOLDED) return undefined;
      }
    }
    if (out.length > 0 || m.slice(from, close).trim() !== "") out.push([from, close]);
    return out;
  };
  /** A range with its white space and its outer parentheses taken off. */
  const inner = (start: number, end: number): [number, number] => {
    let [s, e] = [skip(start), back(end - 1) + 1];
    while (s < e && m[s] === "(" && closeOf[s] === e - 1) [s, e] = [skip(s + 1), back(e - 2) + 1];
    return [s, e];
  };
  /** The insides of the parentheses, brackets and braces a range holds at its own level (its outer parentheses taken off). */
  const bracketsIn = (start: number, end: number): Array<[number, number]> => {
    const [s, e] = inner(start, end);
    const out: Array<[number, number]> = [];
    for (let i = s; i < e; i++) {
      const c = m[i]!;
      if ((c === "(" || c === "[" || c === "{") && closeOf[i]! > i && closeOf[i]! <= e) {
        out.push([i + 1, closeOf[i]!]);
        i = closeOf[i]!;
      }
    }
    return out;
  };
  /** The number a text is: a sign, then a number (a legacy octal one as the engine reads it outside strict mode). */
  const numberOf = (text: string): number | undefined => {
    const trimmed = text.trim();
    const negative = trimmed.startsWith("-");
    const digits = trimmed.startsWith("-") || trimmed.startsWith("+") ? trimmed.slice(1).trimStart() : trimmed;
    if (!NUMBER.test(digits)) return undefined;
    const value = /^0\d/.test(digits) && !/[.eE]/.test(digits) ? (/^0[0-7]+$/.test(digits) ? parseInt(digits, 8) : parseInt(digits, 10)) : Number(digits);
    return negative ? -value : value;
  };
  /**
   * The numbers a code may be where it is an element of a list the script writes with numbers alone (review round 8): a
   * loop's variable or a callback's element over it, or the list's element by an index (`codes[i]`); undefined for any
   * other code, or past MAX_LISTED_CODES of them.
   */
  const listedCodes = (start: number, end: number): number[] | undefined => {
    const [s, e] = inner(start, end);
    const text = m.slice(s, e);
    const word = /^[A-Za-z_$][\w$]*/.exec(text)?.[0];
    if (word === undefined) return undefined;
    let lists: Array<[number, number]> | undefined;
    if (word.length === e - s) lists = (ownReader ??= buildOwnReader()).sources(word);
    else if (m[skip(s + word.length)] === "[" && closeOf[skip(s + word.length)]! + 1 === e) lists = [[s, s + word.length]];
    if (lists === undefined) return undefined;
    const out = new Set<number>();
    for (const [a, b] of lists) {
      const numbers = numberList(a, b);
      if (numbers === undefined) return undefined;
      for (const number of numbers) out.add(number);
      if (out.size > MAX_LISTED_CODES) return undefined;
    }
    return [...out];
  };
  /** The numbers of a list the script writes with numbers alone: a literal's, or each of a variable's literal writes. */
  const numberList = (start: number, end: number, steps = 0): number[] | undefined => {
    const [s, e] = inner(start, end);
    if (m[s] === "[" && closeOf[s]! + 1 === e) {
      const out: number[] = [];
      for (const [a, b] of argumentsAt(s) ?? []) {
        const number = numberAt([a, b]);
        if (number === undefined) return undefined;
        out.push(number);
      }
      return out;
    }
    const word = m.slice(s, e);
    if (steps > 4 || !/^[A-Za-z_$][\w$]*$/.test(word) || !declaredName(word)) return undefined;
    const sites = context.assignedAt?.(word);
    if (!sites || sites.length === 0) return undefined;
    const out: number[] = [];
    for (const at of sites) {
      if (m[at] !== "[" || closeOf[at]! < 0) return undefined;
      const numbers = numberList(at, closeOf[at]! + 1, steps + 1);
      if (numbers === undefined) return undefined;
      out.push(...numbers);
    }
    return out;
  };
  let updated: Set<string> | undefined;
  /** A number an argument is: one the code writes, or a variable the script declares, writes with one number and never updates. */
  const numberAt = ([start, end]: [number, number]): number | undefined => {
    const text = m.slice(start, end);
    const direct = numberOf(text);
    if (direct !== undefined) return direct;
    const name = text.trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || !declaredName(name) || !context.assigned) return undefined;
    updated ??= new Set([...m.matchAll(UPDATED)].map((match) => match[1] ?? match[2]!));
    if (updated.has(name)) return undefined;
    const values = (context.assigned(name) ?? []).map((value) => {
      const number = NUMBER_VALUE.exec(value)?.[1];
      return number === undefined ? undefined : numberOf(number);
    });
    return values.length > 0 && values.every((v) => v !== undefined && v === values[0]) ? values[0] : undefined;
  };
  /**
   * The base a `toString(…)` whose `(` is at `open` writes a number in: 10 without an argument, the one number it is
   * given (2 to 36); undefined where the scan cannot tell it (fail closed: possibly past ten).
   */
  const radixAt = (open: number): number | undefined => {
    const args = argumentsAt(open);
    if (args === undefined) return undefined;
    if (args.length === 0) return 10;
    const radix = args.length === 1 ? numberAt(args[0]!) : undefined;
    return radix !== undefined && Number.isInteger(radix) && radix >= 2 && radix <= 36 ? radix : undefined;
  };
  /**
   * A number the script writes, or a variable that holds only one, written in a base (`(36821).toString(36)`, review
   * round 9, the lead's ruling): its text exactly; undefined for any other chain.
   */
  const numberInBase = (k: number, end: number): SpelledName | undefined => {
    if (end - k > MAX_KEY) return undefined;
    const call = /^(\(?)\s*([^()]*?)\s*\)?\s*\.\s*toString\s*\($/.exec(m.slice(k, end).replace(/\([^()]*\)\s*$/, "("));
    if (!call) return undefined;
    const open = k + m.slice(k, end).lastIndexOf("(");
    const radix = radixAt(open);
    const receiver = call[2]!;
    const start = k + m.slice(k, end).indexOf(receiver);
    const value = receiver === "" ? undefined : numberAt([start, start + receiver.length]);
    if (radix === undefined || value === undefined || !Number.isFinite(value)) return undefined;
    return textName(value.toString(radix));
  };
  /** The root word of the chain of members and calls that ends just before the dot at `dot`, within `from`. */
  const rootOf = (dot: number, from: number): string | undefined => {
    let root: string | undefined;
    for (let end = back(dot - 1), steps = 0; end >= from && steps < 64; steps++) {
      if (m[end] === ")" || m[end] === "]") {
        if (openOf[end]! < from) return undefined;
        end = back(openOf[end]! - 1);
        continue;
      }
      const word = wordEndingAt(end);
      if (!word || word[1] < from) return undefined;
      root = word[0];
      const before = back(word[1] - 1);
      if (before < from || m[before] !== ".") return root;
      end = back(before - 1);
    }
    return undefined;
  };
  const runtimeMemo = new Map<string, boolean>();
  /**
   * Whether a text is a value read at run time, as a whole: a run's parameter, a run-time read method's result on a
   * platform global or a variable the scan types to a catalogued class, `String(…)` or `.toString()` of one, a
   * variable every value of which is one.
   */
  const runtimeText = (start: number, end: number, steps = 0): boolean => {
    const [s, e] = inner(start, end);
    if (s >= e || steps > 16) return false;
    const text = m.slice(s, e);
    if (RUN_PARAMETER.test(text)) return true;
    if (m[e - 1] === ")") {
      const call = openOf[e - 1]!;
      if (call < s) return false;
      const head = back(call - 1);
      const word = wordEndingAt(head);
      if (!word) return false;
      // `String(x)` of a read, and `x.toString()`.
      if (word[0] === "String" && word[1] === s) return runtimeText(call + 1, e - 1, steps + 1);
      const dot = back(word[1] - 1);
      if (m[dot] !== "." || dot < s) return false;
      // The chain the call ends must be the whole text (`'x' + gr.getValue('n')` is no read alone, round 3).
      if (chainStart(dot) !== s) return false;
      if (word[0] === "toString") return runtimeText(s, dot, steps + 1);
      const root = rootOf(dot, s);
      // A document the script parses gives what it parses into it.
      const parsed = root === undefined ? undefined : docMarks.get(root);
      if (parsed !== undefined) return allUnknown(parsed);
      if (!RUNTIME_READS.has(word[0])) return unseenResult(s, e);
      if (root === undefined) return false;
      if (!declaredName(root)) return platformGlobal(root);
      const classes = context.classesOf?.(root);
      return classes !== undefined && classes.length > 0 && classes.every((cls) => knownClass(cls) !== undefined);
    }
    if (!/^[A-Za-z_$][\w$]*$/.test(text)) return unseenResult(s, e);
    // A name the script never declares nor writes: the global object's, the instance's.
    if (!declaredName(text)) return (context.assigned?.(text) ?? []).length === 0;
    if (!context.assigned) return false;
    let answer = runtimeMemo.get(text);
    if (answer === undefined) {
      runtimeMemo.set(text, false);
      const values = context.assigned(text) ?? [];
      answer = values.length > 0 && values.every((value) => runtimeValue(value));
      runtimeMemo.set(text, answer);
    }
    return answer;
  };
  /**
   * What code the scan does not see gives, from none of the script's text: a member chain or a call rooted at a name the
   * script does not declare and no catalogue knows, with no literal in it (not Java's, a known global's).
   */
  const unseenResult = (s: number, e: number): boolean => {
    const root = /^[A-Za-z_$][\w$]*/.exec(m.slice(s, s + MAX_KEY))?.[0];
    if (root === undefined || declaredName(root) || serverGlobal(root) !== undefined || knownClass(root) !== undefined) return false;
    if (!/^[A-Za-z_$][\w$]*(?:\s*\.\s*[\w$]+|\s*\([^()\n]{0,256}\)|\s*\[[^\]\n]{0,256}\])*$/.test(m.slice(s, e))) return false;
    return !literalIn(s, e);
  };
  /** Whether a literal (a string, a template) starts inside a range: a search of their sorted starts. */
  const literalStarts = [...strings.map((literal) => literal.start), ...templates.map((t) => t.start)].sort((a, b) => a - b);
  const literalIn = (s: number, e: number): boolean => {
    let [low, high] = [0, literalStarts.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (literalStarts[middle]! < s) low = middle + 1;
      else high = middle;
    }
    return low < literalStarts.length && literalStarts[low]! < e;
  };
  /** An assigned value's text read as a run-time read, up to its statement's end: a run's parameter or a read method's result. */
  const runtimeValue = (value: string): boolean => {
    const cut = value.search(/[;\n]/);
    const text = (cut >= 0 ? value.slice(0, cut) : value).trim();
    if (RUN_PARAMETER.test(text)) return true;
    const read = /^([A-Za-z_$][\w$]*)(?:\s*\.\s*[\w$]+|\s*\([^()\n]{0,256}\))*\s*\.\s*([A-Za-z_$][\w$]*)\s*\([^()\n]{0,256}\)$/.exec(text);
    if (!read || !RUNTIME_READS.has(read[2]!)) return false;
    if (!declaredName(read[1]!)) return platformGlobal(read[1]!);
    const classes = context.classesOf?.(read[1]!);
    return classes !== undefined && classes.length > 0 && classes.every((cls) => knownClass(cls) !== undefined);
  };
  /** The candidates of a range: the operands of `||`, `&&` and `??`, and a choice's branches, at depth 0. */
  const candidates = (start: number, end: number, out: Array<[number, number]>, steps = 0): void => {
    const [s, e] = inner(start, end);
    if (steps > 16 || out.length >= 64) {
      out.push([s, e]);
      return;
    }
    let from = s;
    let split = false;
    for (let i = s; i < e; i++) {
      const c = m[i]!;
      if (c === "(" || c === "[" || c === "{") {
        if (closeOf[i]! < 0 || closeOf[i]! >= e) break;
        i = closeOf[i]!;
      } else if (c === "?" && m[i + 1] !== "." && m[i + 1] !== "?" && m[i - 1] !== "?") {
        // A choice: the test is no candidate; the branches are, up to the `:` of this `?`.
        let depth = 0;
        for (let j = i + 1; j < e; j++) {
          const d = m[j]!;
          if (d === "(" || d === "[" || d === "{") {
            if (closeOf[j]! < 0 || closeOf[j]! >= e) break;
            j = closeOf[j]!;
          } else if (d === "?" && m[j + 1] !== "." && m[j + 1] !== "?" && m[j - 1] !== "?") depth++;
          else if (d === ":") {
            if (depth === 0) {
              candidates(i + 1, j, out, steps + 1);
              candidates(j + 1, e, out, steps + 1);
              return;
            }
            depth--;
          }
        }
        out.push([s, e]);
        return;
      } else if ((c === "|" && m[i + 1] === "|") || (c === "&" && m[i + 1] === "&") || (c === "?" && m[i + 1] === "?")) {
        candidates(from, i, out, steps + 1);
        from = i + 2;
        i++;
        split = true;
      }
    }
    if (split) candidates(from, e, out, steps + 1);
    else out.push([s, e]);
  };

  /**
   * The start of the chain of members and calls that ends just before the dot at `dot` (a literal, a group, a word at
   * its head, and a `new` before it: `new GlideEncrypter().decrypt(…)`); undefined past 64 links.
   */
  let literalEnd: Map<number, number> | undefined;
  const chainStart = (dot: number): number | undefined => {
    literalEnd ??= new Map([...strings, ...templates].map((literal) => [literal.end - 1, literal.start]));
    let end = back(dot - 1);
    for (let steps = 0; end >= 0 && steps < 64; steps++) {
      let start: number;
      const c = m[end]!;
      if (c === ")" || c === "]") {
        start = openOf[end]!;
        if (start < 0) return undefined;
        const before = back(start - 1);
        const word = before >= 0 ? wordEndingAt(before) : undefined;
        // A call's or a member's bracket follows its callee or object; a group or an array stands alone.
        if (before >= 0 && (m[before] === ")" || m[before] === "]" || (word !== undefined && !NOT_CALLEE.has(word[0]) && word[0] !== "new"))) {
          end = before;
          continue;
        }
      } else {
        const literal = literalEnd.get(end);
        if (literal !== undefined) start = literal;
        else {
          const word = wordEndingAt(end);
          if (!word) return undefined;
          start = word[1];
          const before = back(start - 1);
          if (m[before] === "." && m[before - 1] !== ".") {
            end = back(before - 1);
            continue;
          }
        }
      }
      const keyword = start > 0 ? wordEndingAt(back(start - 1)) : undefined;
      return keyword?.[0] === "new" ? keyword[1] : start;
    }
    return undefined;
  };

  /** The decodings each XML document a variable holds was given (`doc.parseXML(text)`), by the variable (FIX-152 round 4). */
  const docMarks = new Map<string, SpelledName>();

  /**
   * Whether every part of the text in a range is the script's own (FIX-152 round 4), as the walk's one reader (readOf)
   * reads it, by the text: no word in it the scan cannot vouch for (a name the script does not declare but a built-in
   * that makes text of its arguments, `this`, a call of a method that makes no text of its parts, `new` but the
   * platform's decryption, a call of a call), and each of the script's names in it its own: every write of it (`=`, a
   * compound one, a loop's head over its own container, a callback's parameter over one, as the walk's) the script's
   * own text, and no use of it that may fill what it holds with another value (unfilled); and the literals it is a
   * join of (review round 6). A name the script declares as a function, a class, a catch's or a pattern's, or as
   * another function's parameter, is not. Built once, at the first range asked; linear: a prefix count of the words
   * judged alone, each name judged once, MAX_OWN_WORK steps in all.
   */
  let ownReader: OwnReader | undefined;
  const ownRange = (start: number, end: number): boolean => (ownReader ??= buildOwnReader()).own(start, end);
  const buildOwnReader = (): OwnReader => {
    const literalAt = new Map([...strings, ...templates].map((literal) => [literal.start, literal.end]));
    // The innermost bracket each offset is inside.
    const enclosing = new Int32Array(n + 1).fill(-1);
    const stack: number[] = [];
    for (let i = 0; i < n; i++) {
      enclosing[i] = stack.length > 0 ? stack[stack.length - 1]! : -1;
      const c = m[i]!;
      if (c === "(" || c === "[" || c === "{") stack.push(i);
      else if ((c === ")" || c === "]" || c === "}") && stack.length > 0) stack.pop();
    }
    // A word judged alone that makes the text no part of the script's own, counted at its offset + 1.
    const bad = new Int32Array(n + 1);
    const occurrences = new Map<string, number[]>();
    let encrypter = -1;
    // A regex literal's flags (`/x/g`) are no name.
    const regexEnds = new Set(masked.regexes.map((regex) => regex.end));
    // The texts a value of the script's own text may be joined of (review round 6): its literals, a template's texts,
    // an object's keys by their names; by their offsets.
    const pieceAt: Array<[number, string]> = [];
    for (const literal of strings) if (literal.value !== "") pieceAt.push([literal.start, literal.value]);
    for (const template of templates) for (const quasi of template.quasis) if (quasi !== "") pieceAt.push([template.start, quasi]);
    // The script's own functions by their names, and its objects' methods (round 8, the lead's ruling (A)): a call of
    // one is the script's own text where its body is.
    const ownFunctions = new Set<string>();
    for (const match of m.matchAll(FUNCTION_START)) {
      const name = FUNCTION_NAME.exec(match[0])?.[1];
      if (name !== undefined) ownFunctions.add(name);
    }
    // A class the script declares makes objects of its own code too (FIX-292).
    for (const match of m.matchAll(DECLARED_FUNCTION)) if (match[0].startsWith("class")) ownFunctions.add(match[1]!);
    const ownMethods = new Set<string>();
    for (const match of m.matchAll(OWN_METHOD_KEY)) ownMethods.add(match[1]!);
    // The script's own functions it makes objects of (`new F(…)`, review round 8): their `this` is the object they make.
    const madeNames = new Set<string>();
    for (const match of m.matchAll(/(?<![\w$.])new\s+([A-Za-z_$][\w$]*)\s*\(/g)) if (ownFunctions.has(match[1]!)) madeNames.add(match[1]!);
    /**
     * Whether `this` at `k` is the script's own object (an arrow's `this` is its function's): in the body of such a
     * function, or of a method of an object literal (`{ m: function () {…} }`, `{ m() {…} }`), that object.
     */
    const constructorThis = (k: number): boolean => {
      for (let b = enclosing[k]!, steps = 0; b >= 0 && steps < 64; b = enclosing[b]!, steps++) {
        if (m[b] !== "{") continue;
        const head = back(b - 1);
        if (m[head] === ">" && m[head - 1] === "=") continue;
        if (m[head] !== ")" || openOf[head]! < 0) return false;
        const word = wordEndingAt(back(openOf[head]! - 1));
        if (!word) return false;
        const before = back(word[1] - 1);
        if (word[0] === "function") {
          const key = m[before] === ":" ? wordEndingAt(back(before - 1)) : undefined;
          return key !== undefined && "{,".includes(m[back(key[1] - 1)] ?? "");
        }
        if ((m[before] === "{" || m[before] === ",") && enclosing[word[1]]! >= 0 && m[enclosing[word[1]]!] === "{" && !classBodies(enclosing[word[1]]!))
          return true;
        return FUNCTION_NAMED.test(m.slice(Math.max(0, word[1] - 32), word[1])) && madeNames.has(word[0]);
      }
      return false;
    };
    /**
     * The function whose `this` and `arguments` stand at `k` (FIX-292): the offset of the nearest function around it that
     * is no arrow (its `function` word, or a method's name), else -1 (the top level).
     */
    const functionAround = (k: number): number => {
      for (let b = enclosing[k]!, steps = 0; b >= 0 && steps < 64; b = enclosing[b]!, steps++) {
        if (m[b] !== "{") continue;
        const head = back(b - 1);
        if (m[head] === ">" && m[head - 1] === "=") continue;
        if (m[head] !== ")" || openOf[head]! < 0) continue;
        const word = wordEndingAt(back(openOf[head]! - 1));
        if (!word) continue;
        if (word[0] === "function") return word[1];
        const before = back(word[1] - 1);
        if (wordEndingAt(before)?.[0] === "function" || m[before] === "*") return wordEndingAt(m[before] === "*" ? back(before - 1) : before)?.[1] ?? word[1];
        // A method's shorthand (`{ m() {…} }`, a class's `m() {…}`): not a call's arguments before a block.
        if (!STATEMENT_HEADS.has(word[0]) && !NOT_CALLEE.has(word[0]) && enclosing[word[1]]! >= 0 && m[enclosing[word[1]]!] === "{") return word[1];
      }
      return -1;
    };
    /** The class whose `super` stands at `k`: the offset of its `class` word, else -1. */
    const classAround = (k: number): number => {
      for (let b = enclosing[k]!, steps = 0; b >= 0 && steps < 64; b = enclosing[b]!, steps++) {
        if (m[b] !== "{" || !classBodies(b)) continue;
        const head = /(?<![\w$.])class\b[^{}]*$/.exec(m.slice(Math.max(0, b - 300), b));
        return head ? Math.max(0, b - 300) + head.index : -1;
      }
      return -1;
    };
    /** Each function a `this` of the script's stands in (functionAround), which ownName reads (FIX-292). */
    const thisSites: number[] = [];
    /** Whether the bracket at `k` opens a class's body. */
    const classBodies = (k: number): boolean =>
      /(?<![\w$.])class(?:\s+[A-Za-z_$][\w$]*)?(?:\s+extends\s[^{};]{0,200})?\s*$/.test(m.slice(Math.max(0, k - 300), k));
    const judge = (word: string, k: number): void => {
      // A `yield` whose value the code reads is what the code that drives the generator gives its `next` (review round
      // 9): read as a name whose writes are those (ownName); a statement's yields give none.
      if (word === "yield") {
        if (!yieldValue(k)) return;
      } else if (OWN_WORDS.has(word) || regexEnds.has(k) || (word === "$" && m[k + 1] === "{")) return;
      if (word === "this" && constructorThis(k)) return;
      const before = back(k - 1);
      const after = skip(k + word.length);
      // A method's modifier (`{ get k() { … } }`, `{ async k() { … } }`, review round 9): no name.
      if (METHOD_MODIFIERS.has(word) && (m[before] === "{" || m[before] === ",") && MODIFIED_KEY.test(m.slice(after, after + MAX_KEY + 2))) return;
      // A key of an object (`{ k: … }`, a method's `{ k() { … } }`, a generator's `{ *k() { … } }`, a modified one's).
      let keyBefore = m[before] === "*" ? back(before - 1) : before;
      const modifier = wordEndingAt(keyBefore);
      if (modifier && METHOD_MODIFIERS.has(modifier[0])) keyBefore = back(modifier[1] - 1);
      if (
        (m[keyBefore] === "{" || m[keyBefore] === ",") &&
        ((m[after] === ":" && m[after + 1] !== ":") || (m[after] === "(" && closeOf[after]! >= 0 && m[skip(closeOf[after]! + 1)] === "{"))
      ) {
        pieceAt.push([k, word]);
        return;
      }
      if (word === "new") {
        ENCRYPTER.lastIndex = k;
        NEW_SET.lastIndex = k;
        NEW_NAME.lastIndex = k;
        if (ENCRYPTER.test(m)) encrypter = k;
        // A `Set` of the script's own elements (review round 6); a `Map`, a list, a text, an object of them, an object
        // of the script's own function (round 8).
        else if (!NEW_SET.test(m) && !ownFunctions.has(NEW_NAME.exec(m)?.[1] ?? "")) bad[k + 1] = 1;
        return;
      }
      if (word === "GlideEncrypter" && encrypter >= 0 && /^new\s+$/.test(m.slice(encrypter, k))) return;
      if (DECODER_OWNERS.has(word)) {
        DECODER_CALL.lastIndex = k + word.length;
        if (!DECODER_CALL.test(m)) bad[k + 1] = 1;
        return;
      }
      // `this` in a function, its `arguments`, a class's `super` (FIX-292): read as names (ownName) of what gives them;
      // at the top level, the global object's, a value read at run time.
      const inner = word === "this" || word === "arguments" ? functionAround(k) : word === "super" ? classAround(k) : undefined;
      if (inner !== undefined) {
        if (inner < 0) {
          bad[k + 1] = 1;
          return;
        }
        if (word === "this") thisSites.push(inner);
      } else if (word !== "yield" && !declaredName(word)) {
        bad[k + 1] = 1;
        return;
      }
      const list = occurrences.get(word);
      if (list) list.push(k);
      else occurrences.set(word, [k]);
    };
    for (const match of m.matchAll(ROOT_WORD)) judge(match[0], match.index);
    for (const match of m.matchAll(SPREAD_WORD)) judge(match[1]!, match.index + match[0].length - match[1]!.length);
    /** Whether the `)` at `close` closes a group that is a function the script writes there (an IIFE's callee). */
    const functionGroup = (close: number): boolean => {
      if (m[close] !== ")" || openOf[close]! < 0) return false;
      const inner = skip(openOf[close]! + 1);
      if (/^function\b/.test(m.slice(inner, inner + 9))) return true;
      // An arrow: its parameters (a group or a name), then `=>`.
      const word = /^[A-Za-z_$][\w$]*/.exec(m.slice(inner, inner + MAX_KEY))?.[0];
      const after = m[inner] === "(" ? (closeOf[inner]! < 0 ? -1 : skip(closeOf[inner]! + 1)) : word !== undefined ? skip(inner + word.length) : -1;
      return after >= 0 && m.startsWith("=>", after);
    };
    // A method whose result is no join of the script's literals, counted at its offset + 1 (review round 6); of those, one
    // that may make a character its inputs do not hold (round 8), and one whose result is a number or a truth.
    const unjoined = new Int32Array(n + 1);
    const rearranged = new Int32Array(n + 1);
    const valued = new Int32Array(n + 1);
    for (const match of m.matchAll(METHOD_CALL)) {
      // A spread's dots (`...f()`) are no member's.
      if (m[match.index - 1] === ".") continue;
      if (!OWN_METHODS.has(match[1]!) && !ownMethods.has(match[1]!)) bad[match.index + 1] = 1;
      // The script's own function run by `.call` or `.apply` gives what a call of it does (FIX-292): its body's literals.
      else if ((match[1] === "call" || match[1] === "apply") && ownFunctions.has(pathBefore(m, match.index))) continue;
      else if (UNJOINED_METHODS.has(match[1]!) || Object.hasOwn(METHOD_DECODERS, match[1]!)) {
        unjoined[match.index + 1] = 1;
        // A method run by `.call` or `.apply` is read as the method before it; a function bound, or JSON's text, holds
        // no name; a decoder's or a character code's text may be any.
        const run = match[1] === "call" || match[1] === "apply" ? pathBefore(m, match.index) : undefined;
        const name = run === undefined ? match[1]! : (run.split(".").pop() ?? "");
        if (VALUED_METHODS.has(name) || (run !== undefined && VALUED_FUNCTIONS.test(run))) valued[match.index + 1] = 1;
        else if (!CHARACTER_METHODS.has(name) && name !== "bind" && name !== "stringify" && name !== "push" && name !== "unshift" && run !== "String")
          rearranged[match.index + 1] = 1;
      }
      // A number written in a base past ten, or one the scan cannot tell (review round 9, the lead's ruling): the script's
      // own number's digits are letters (chainResult), no join of its literals.
      const radix = match[1] === "toString" ? radixAt(match.index + match[0].length - 1) : 10;
      if (radix === undefined || radix > 10) {
        unjoined[match.index + 1] = 1;
        rearranged[match.index + 1] = 1;
      }
    }
    // A call of what a call or a bracket gives, but a function the script writes there (an IIFE, round 8).
    // A call of what a call of the script's own function gives (a function it returns, review round 8) is its code.
    const ownCallResult = (close: number): boolean => {
      if (openOf[close]! < 0) return false;
      const callee = wordEndingAt(back(openOf[close]! - 1));
      if (callee === undefined || m[back(callee[1] - 1)] === ".") return false;
      // An element of the script's own list (`fs[0]()`): the list's own reading reads its elements.
      if (m[close] === "]")
        return (
          declaredName(callee[0]) &&
          (context.assigned?.(callee[0]) ?? []).every((value) => /^\s*\[/.test(value)) &&
          (context.assigned?.(callee[0]) ?? []).length > 0
        );
      return m[close] === ")" && ownFunctions.has(callee[0]);
    };
    // A call of what another call or a bracket gives that the scan does not follow is the script's own code where the
    // values it calls are (their words are judged on their own): any text (FIX-292).
    for (const match of m.matchAll(CALLED_BRACKET))
      if (!functionGroup(match.index) && !ownCallResult(match.index)) {
        unjoined[match.index + 1] = 1;
        rearranged[match.index + 1] = 1;
      }
    for (let i = 1; i <= n; i++) {
      bad[i]! += bad[i - 1]!;
      unjoined[i]! += unjoined[i - 1]!;
      rearranged[i]! += rearranged[i - 1]!;
      valued[i]! += valued[i - 1]!;
    }
    // Each `split` by the offset of its separator, which separatorsAt reads: a read that holds one reads its texts'
    // fragments too (review round 6).
    const cutAt: Array<[number, number]> = [];
    for (const match of m.matchAll(METHOD_CALL)) {
      if (match[1] !== "split") continue;
      const first = skip(match.index + match[0].length);
      if (m[first] !== ")") cutAt.push([match.index, first]);
    }
    pieceAt.sort((a, b) => a[0] - b[0]);
    const names: Array<[number, string]> = [];
    for (const [word, list] of occurrences) for (const k of list) names.push([k, word]);
    names.sort((a, b) => a[0] - b[0]);

    // Where a value that starts at each offset ends: a `;`, a `,`, a bracket it is inside, a line's end between operands,
    // a bracket and a literal stepped over; -1 past a bracket that does not close. One pass from the end, so a value
    // inside another (`a = b = …`) costs nothing more (review round 4's audit).
    const stops = new Int32Array(n + 1);
    stops[n] = n;
    const literalEnds = new Int32Array(n).fill(-1);
    for (const [start, end] of literalAt) literalEnds[start] = end;
    // The last character that is no white space before each offset, and (from the end) the next one after it.
    const lastSeen = new Int32Array(n).fill(-1);
    for (let i = 0, last = -1; i < n; i++) {
      lastSeen[i] = last;
      if (!/\s/.test(m[i]!)) last = i;
    }
    for (let i = n - 1, next = -1; i >= 0; i--) {
      const c = m[i]!;
      if (literalEnds[i]! >= 0) stops[i] = stops[Math.min(n, literalEnds[i]!)]!;
      else if (c === "(" || c === "[" || c === "{") stops[i] = closeOf[i]! < 0 ? -1 : stops[closeOf[i]! + 1]!;
      else if (c === ";" || c === "," || c === ")" || c === "]" || c === "}") stops[i] = i;
      else if (c === "\n" && !OPERATOR_END.test(lastSeen[i]! < 0 ? ";" : m[lastSeen[i]!]!) && !OPERATOR_START.test(next < 0 ? ";" : m[next]!)) stops[i] = i;
      else stops[i] = stops[i + 1]!;
      if (!/\s/.test(c)) next = i;
    }
    const valueEnd = (at: number): number | undefined => (at < 0 || at > n || stops[at]! < 0 ? undefined : stops[at]);
    /** The arguments the script gives a generator's `next` or `send`, script-wide; one the scan cannot end is none of its own. */
    let given: Array<[number, number]> | undefined;
    const nextArguments = (): Array<[number, number]> => {
      if (given) return given;
      given = [];
      for (const match of m.matchAll(DRIVE_CALL)) {
        const first = skip(match.index + match[0].length);
        if (m[first] === ")") continue;
        const end = valueEnd(first);
        given.push([first, end ?? first]);
      }
      return given;
    };
    // What writes each name: the value ranges of its `=` and compound writes and of its loops' heads; its parameters.
    const writes = new Map<string, Array<[number, number]>>();
    const notOwn = new Set<string>();
    // Names whose value is the script's own text the scan does not spell as a join of its literals (FIX-292): a class's,
    // a destructured part's, a caught value thrown by code the block runs.
    const unreadNames = new Set<string>();
    // A caught value's blocks that run code (FIX-292): the script's own where each block is.
    const catchGuards = new Map<string, Array<[number, number]>>();
    const addWrite = (word: string, range: [number, number] | undefined): void => {
      if (range === undefined) notOwn.add(word);
      else if (writes.has(word)) writes.get(word)!.push(range);
      else writes.set(word, [range]);
    };
    // The value ranges of each name's `=` and logical writes, whose shape tells whether it may hold a container.
    const shapes = new Map<string, Array<[number, number]>>();
    const addShape = (word: string, range: [number, number]): void => {
      if (shapes.has(word)) shapes.get(word)!.push(range);
      else shapes.set(word, [range]);
    };
    for (const [word] of occurrences) {
      const sites = context.assignedAt?.(word);
      if (sites === undefined && (context.assigned?.(word) ?? []).length > 0) notOwn.add(word);
      for (const at of sites ?? []) {
        const end = valueEnd(at);
        addWrite(word, end === undefined ? undefined : [at, end]);
        if (end !== undefined) addShape(word, [at, end]);
      }
    }
    for (const match of m.matchAll(COMPOUND_WRITE)) {
      const at = skip(match.index + match[0].length);
      const end = valueEnd(at);
      addWrite(match[1]!, end === undefined ? undefined : [at, end]);
      if (end !== undefined && /(?:&&|\|\||\?\?)=$/.test(match[0])) addShape(match[1]!, [at, end]);
    }
    // The names a loop's head or a callback's parameter list writes from a list: what the one reader may read as a join of its elements.
    const iterated = new Set<string>();
    // What each loop's variable iterates (round 8), by its name.
    const loopSources = new Map<string, Array<[number, number]>>();
    for (const match of m.matchAll(LOOP_HEAD)) {
      const open = m.indexOf("(", match.index);
      const close = closeOf[open]!;
      addWrite(match[1]!, close < 0 ? undefined : [match.index + match[0].length, close]);
      iterated.add(match[1]!);
      if (close >= 0 && (/\s+of$/.test(match[0]) || /^for\s*each/.test(match[0])))
        loopSources.set(match[1]!, [...(loopSources.get(match[1]!) ?? []), [match.index + match[0].length, close]]);
    }
    // A destructured head (`for (var [i, p] of parts.entries())`): each of its names from what the loop iterates.
    for (const match of m.matchAll(DESTRUCTURED_HEAD)) {
      const pattern = match.index + match[0].length - 1;
      const patternClose = closeOf[pattern]!;
      const open = m.indexOf("(", match.index);
      const close = closeOf[open]!;
      const keyword = patternClose < 0 ? undefined : /^\s*(of|in)(?![\w$])/.exec(m.slice(patternClose + 1, patternClose + 8));
      if (close < 0 || !keyword) continue;
      const from = patternClose + 1 + keyword[0].length;
      for (const word of m.slice(pattern, patternClose).matchAll(/[A-Za-z_$][\w$]*/g)) {
        addWrite(word[0], [from, close]);
        iterated.add(word[0]);
      }
    }
    // A class's name is none of the script's own text the scan reads; a function's is its body (below, round 8).
    // A class's name is its body, as a function's (FIX-292); `super` the class it extends, of each class.
    for (const match of m.matchAll(DECLARED_FUNCTION)) {
      if (!match[0].startsWith("class")) continue;
      const head = /^[^{]*/.exec(m.slice(match.index, match.index + 400))![0];
      const brace = match.index + head.length;
      if (m[brace] !== "{" || closeOf[brace]! < 0) {
        notOwn.add(match[1]!);
        continue;
      }
      addWrite(match[1]!, [brace, closeOf[brace]! + 1]);
      unreadNames.add(match[1]!);
      const base = /\sextends\s+([^{]*)$/.exec(head);
      if (base) addWrite("super", [brace - base[1]!.length, brace]);
    }
    // A caught value (review round 8): what the guarded block throws, where it holds no call, `new` or member's read
    // (which the platform or the engine may throw from); else one the scan cannot tell.
    /** The bodies of the script's functions declared by a name (`function f(…) {…}`). */
    const bodiesByName = new Map<string, Array<[number, number]>>();
    const declaredBodies = (name: string): Array<[number, number]> => {
      const known = bodiesByName.get(name);
      if (known) return known;
      const out: Array<[number, number]> = [];
      bodiesByName.set(name, out);
      for (const found of m.matchAll(new RegExp(`(?<![\\w$.])function\\s*(?:\\*\\s*)?${name.replace(/\$/g, "\\$")}\\s*\\(`, "g"))) {
        const open = found.index + found[0].length - 1;
        const close = closeOf[open]!;
        const brace = close < 0 ? -1 : skip(close + 1);
        if (brace >= 0 && m[brace] === "{" && closeOf[brace]! >= 0) out.push([brace, closeOf[brace]! + 1]);
      }
      return out;
    };
    for (const match of m.matchAll(CATCH_PARAMETER)) {
      const block = back(match.index - 1);
      const open = m[block] === "}" ? openOf[block]! : -1;
      const guarded = open >= 0 && wordEndingAt(back(open - 1))?.[0] === "try" ? m.slice(open, block) : undefined;
      if (guarded === undefined) {
        notOwn.add(match[1]!);
        continue;
      }
      // A block that calls, makes or reads members may throw from code it runs: the script's own where that code is,
      // what it throws any text (FIX-292); else what the block throws. A block that only calls the script's own
      // functions by their names, or makes the language's errors, throws what their bodies throw, read so.
      const ranges: Array<[number, number]> = [[open, block]];
      if (/[(.]|(?<![\w$])new(?![\w$])/.test(guarded)) {
        // Calls of the script's own functions by their names, the language's errors made, no member read.
        const plain = (text: string, own: boolean): boolean =>
          !/[\w$)\]]\s*\.\s*[A-Za-z_$]|[\])]\s*\(/.test(text) &&
          [...text.matchAll(/(?<![\w$.])(?:(new)\s+)?([A-Za-z_$][\w$]*)\s*\(/g)].every((call) =>
            call[1]
              ? /^(?:Error|TypeError|RangeError|SyntaxError|ReferenceError|EvalError|URIError)$/.test(call[2]!)
              : (own && ownFunctions.has(call[2]!)) || STATEMENT_HEADS.has(call[2]!) || NOT_CALLEE.has(call[2]!) || call[2] === "function",
          );
        const bodies = [...guarded.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)]
          .filter((call) => ownFunctions.has(call[1]!))
          .flatMap((call) => declaredBodies(call[1]!));
        if (plain(guarded, true) && bodies.every(([from, to]) => plain(m.slice(from, to), false))) ranges.push(...bodies);
        else {
          catchGuards.set(match[1]!, [...(catchGuards.get(match[1]!) ?? []), [open, block]]);
          unreadNames.add(match[1]!);
        }
      }
      for (const [from, to] of ranges)
        for (const thrown of m.slice(from, to).matchAll(/(?<![\w$.])throw\s+/g)) {
          const at = from + thrown.index + thrown[0].length;
          const end = valueEnd(at);
          addWrite(match[1]!, end === undefined ? undefined : [at, Math.min(end, to)]);
        }
    }
    for (const match of m.matchAll(PATTERN_CLOSE)) {
      const open = openOf[match.index]!;
      // A pattern stands alone or after a declaration's word (`var { a: b } = o`, FIX-292 round 2b), not after a value.
      const declared = /^(?:var|let|const)$/.test(wordEndingAt(back(open - 1))?.[0] ?? "");
      if (open < 0 || (!declared && /[\w$)\]]/.test(m[back(open - 1)] ?? ""))) continue;
      // A destructured name holds a part of the value (FIX-292): any text of it, the script's own where the value is.
      const at = skip(match.index + 1) + 1;
      const end = valueEnd(skip(at));
      for (const word of m.slice(open, match.index).matchAll(/[A-Za-z_$][\w$]*/g)) {
        if (end === undefined) notOwn.add(word[0]);
        else {
          addWrite(word[0], [skip(at), end]);
          unreadNames.add(word[0]);
        }
      }
    }
    // Each function's plain parameters, by name, with the function's start, its body and its default's range.
    // `index` -1: the function's `arguments`, every argument; `rest`: a rest parameter, each argument from `index` on (FIX-292).
    type Parameter = { index: number; fn: number; body: [number, number]; fallback?: [number, number]; rest?: true };
    /** The name a function is called by: a declaration's, a variable's it is written to (round 8). */
    const functionNames = new Map<number, string>();
    const params = new Map<string, Parameter[]>();
    /** Where a name of a parameter's pattern stands: its declaration, no use of it. */
    const declaredAt = new Set<number>();
    const addParameter = (word: string, param: Parameter): void => {
      if (params.has(word)) params.get(word)!.push(param);
      else params.set(word, [param]);
    };
    const addParams = (fn: number, open: number, body: [number, number], arrow = false): void => {
      // A function's `arguments` (an arrow's are its function's): what its calls give it, every one (FIX-292).
      if (!arrow) addParameter("arguments", { index: -1, fn, body });
      (argumentsAt(open) ?? []).forEach(([s, e], index) => {
        const text = m.slice(s, e).trim();
        // A default (`p = …`): the parameter holds it where a call gives none (round 8).
        const defaulted = /^([A-Za-z_$][\w$]*)\s*=(?![=>])/.exec(text);
        const rest = /^\.\.\.\s*([A-Za-z_$][\w$]*)$/.exec(text);
        if (/^[A-Za-z_$][\w$]*$/.test(text)) addParameter(text, { index, fn, body });
        else if (rest) addParameter(rest[1]!, { index, fn, body, rest: true });
        else if (defaulted) addParameter(defaulted[1]!, { index, fn, body, fallback: [s + m.slice(s, e).indexOf(defaulted[0]) + defaulted[0].length, e] });
        // A pattern of names alone (`[k, v]`, `{ a, b: c }`, no default, rest or computed key): each name holds a part of
        // what the parameter gets (review round 6, as the walk reads it), and stands there as no use of it.
        else if (PLAIN_PATTERN.test(text)) {
          const at = s + m.slice(s, e).indexOf(text);
          for (const word of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
            addParameter(word[0], { index, fn, body });
            declaredAt.add(at + word.index);
          }
        } else for (const word of text.matchAll(/[A-Za-z_$][\w$]*/g)) notOwn.add(word[0]);
      });
    };
    /** The name of a variable a function at `fn` is written to (`f = function`), if any. */
    const writtenTo = (fn: number): string | undefined => {
      const eq = back(fn - 1);
      if (m[eq] !== "=" || "=!<>+-*/%&|^?".includes(m[eq - 1] ?? "")) return undefined;
      return wordEndingAt(back(eq - 1))?.[0];
    };
    for (const match of m.matchAll(FUNCTION_START)) {
      const open = match.index + match[0].length - 1;
      const close = closeOf[open]!;
      const brace = close < 0 ? -1 : skip(close + 1);
      const declared = FUNCTION_NAME.exec(match[0])?.[1];
      const name = declared ?? writtenTo(match.index);
      if (name !== undefined) functionNames.set(match.index, name);
      if (brace < 0 || m[brace] !== "{" || closeOf[brace]! < 0) {
        if (close >= 0) addParams(match.index, open, [open, open]);
        continue;
      }
      // A declared function's name is its body, as a variable's is its writes (round 8, the lead's ruling (A)).
      if (declared !== undefined) addWrite(declared, [brace, closeOf[brace]! + 1]);
      addParams(match.index, open, [brace, closeOf[brace]! + 1]);
    }
    for (const match of m.matchAll(/=>/g)) {
      const before = back(match.index - 1);
      const bodyStart = skip(match.index + 2);
      const bodyEnd = m[bodyStart] === "{" ? closeOf[bodyStart]! + 1 : (valueEnd(bodyStart) ?? 0);
      const body: [number, number] = [bodyStart, Math.max(bodyStart, bodyEnd)];
      if (m[before] === ")") {
        const open = openOf[before]!;
        if (open < 0) continue;
        const name = writtenTo(open);
        if (name !== undefined) functionNames.set(open, name);
        addParams(open, open, body, true);
      } else {
        const word = wordEndingAt(before);
        if (!word) continue;
        const name = writtenTo(word[1]);
        if (name !== undefined) functionNames.set(word[1], name);
        addParameter(word[0], { index: 0, fn: word[1], body });
      }
    }

    let work = 0;
    // The literals each read collects, innermost last: a name's are its writes', its lists', its fills' (review round 6).
    // `bounded`: the read reached a bound of the reader (its pieces, its depth of names, its steps), so what it read is
    // not all it reads: the speller takes it as unread (fail closed).
    type Collector = { pieces: Set<string>; joinable: boolean; bounded: boolean; preserving: boolean; valued: boolean };
    const collectors: Collector[] = [];
    const bound = (): void => {
      const into = collectors[collectors.length - 1];
      if (into) into.bounded = true;
    };
    const merge = (from: Collector): void => {
      const into = collectors[collectors.length - 1];
      if (!into || into === from) return;
      if (!from.joinable) into.joinable = false;
      if (from.bounded) into.bounded = true;
      if (!from.preserving) into.preserving = false;
      if (from.valued) into.valued = true;
      for (const piece of from.pieces) {
        if (into.pieces.size >= MAX_PIECES) {
          into.joinable = false;
          into.bounded = true;
          return;
        }
        work++;
        into.pieces.add(piece);
      }
    };
    const records = new Map<string, Collector & { own: boolean }>();
    const reading: string[] = [];
    const ownName = (word: string): boolean => {
      const record = records.get(word);
      if (record !== undefined) {
        merge(record);
        return record.own;
      }
      // A name reads itself as its own (a loop's sum); another one being read, as not.
      if (reading.includes(word)) return reading[reading.length - 1] === word;
      if (reading.length >= MAX_OWN_DEPTH) {
        bound();
        return false;
      }
      reading.push(word);
      const collector: Collector = { pieces: new Set(), joinable: true, bounded: false, preserving: true, valued: false };
      collectors.push(collector);
      let out: boolean;
      try {
        const marks = docMarks.get(word);
        // A document's read is a decoding of what it parses: no join of the script's literals.
        if (marks !== undefined) collector.joinable = false;
        out =
          marks !== undefined
            ? ownText(marks)
            : word === "yield"
              ? nextArguments().every(([s, e]) => own(s, e))
              : word === "this"
                ? thisSites.every(ownThis)
                : !notOwn.has(word) &&
                  (writes.get(word) ?? []).every(([s, e]) => own(s, e)) &&
                  (params.get(word) ?? []).every(ownParameter) &&
                  (catchGuards.get(word) ?? []).every(([s, e]) => own(s, e)) &&
                  unfilled(word);
        if (unreadNames.has(word)) {
          collector.joinable = false;
          collector.preserving = false;
        }
      } finally {
        collectors.pop();
        reading.pop();
      }
      const made = { ...collector, own: out };
      records.set(word, made);
      merge(made);
      return out;
    };
    /**
     * `this` in the function at `fn` (FIX-292): a method's shorthand's is its object, the script's own; a function's by its
     * name is the script's own where each use of the name runs it on the script's own value (`.call`, `.apply`, `.bind`)
     * or makes an object of it (`new`); a plain call's is the global object, and an unnamed function's (a callback's)
     * is the global object or what the code that calls it gives: values read at run time.
     */
    const ownThis = (fn: number): boolean => {
      if (!m.startsWith("function", fn)) return true;
      const name = functionNames.get(fn);
      if (name === undefined) return false;
      for (const k of occurrences.get(name) ?? []) {
        const before = wordEndingAt(back(k - 1))?.[0];
        if (before === "function" || before === "var" || before === "let" || before === "const" || before === "new") continue;
        const after = skip(k + name.length);
        if (m[after] === "=" && m[after + 1] !== "=") continue;
        const run = /^\.\s*(?:call|apply|bind)\s*\(/.exec(m.slice(after, after + 16));
        if (!run) {
          // Handed to the script's own function that runs it as an element of its `arguments` (`arguments[0]()`, review
          // round 1's finding 2): its `this` is that `arguments` object, the call's other arguments.
          const before = back(k - 1);
          const open = m[before] === "(" ? before : m[before] === "," ? enclosing[k]! : -1;
          const callee = open >= 0 && m[open] === "(" ? wordEndingAt(back(open - 1)) : undefined;
          const bodies = callee && m[back(callee[1] - 1)] !== "." ? declaredBodies(callee[0]) : [];
          const args = bodies.length > 0 ? argumentsAt(open) : undefined;
          if (args !== undefined && bodies.every(([s, e]) => ARGUMENTS_RUN.test(m.slice(s, e))) && args.every(([s, e]) => (s <= k && k < e) || own(s, e)))
            continue;
          return false;
        }
        const given = argumentsAt(after + run[0].length - 1)?.[0];
        if (given === undefined || /^\s*(?:null|undefined|void\b[^,]*)\s*$/.test(m.slice(given[0], given[1])) || !own(given[0], given[1])) return false;
      }
      return true;
    };
    /** A callback's parameter over the script's own container, as the walk's paramRead reads it. */
    const ownParameter = (param: Parameter): boolean => {
      const fallback = (): boolean => param.fallback === undefined || own(param.fallback[0], param.fallback[1]);
      const callback = callbackParameter(param);
      return (callback ?? calledParameter(param)) && fallback();
    };
    /** A callback's parameter (see ownParameter): whether it is the script's own; undefined for a function that is no method's callback. */
    const callbackParameter = (param: Parameter): boolean | undefined => {
      const before = back(param.fn - 1);
      const open = m[before] === "(" ? before : enclosing[param.fn]!;
      if (open < 0 || m[open] !== "(") return undefined;
      const args = argumentsAt(open);
      const position = args?.findIndex(([s, e]) => s <= param.fn && param.fn < e) ?? -1;
      const method = wordEndingAt(back(open - 1));
      if (args === undefined || position < 0 || !method) return undefined;
      const dot = back(method[1] - 1);
      if (m[dot] !== "." || m[dot - 1] === ".") return undefined;
      const start = chainStart(dot);
      const receiver = (): boolean => start !== undefined && own(start, dot);
      const name = method[0];
      // The language's method run by `.call` on a value (`Array.prototype.map.call(text, f)`, `String.prototype.replace.call(t,
      // p, f)`, FIX-292): its callback over that value.
      const called = name === "call" ? runBefore(dot) : "";
      if (called !== "" && position >= 1) {
        const given = (i: number): boolean => args[i] !== undefined && own(args[i]![0], args[i]![1]);
        if ((called === "replace" || called === "replaceAll") && position === 2) return given(0) && given(1);
        if (position !== 1) return false;
        if (ELEMENT_CALLBACK_METHODS.has(called)) {
          if (param.index > 2) return false;
          return param.index === 1 || given(0);
        }
        if (called === "sort") return param.index <= 1 && given(0);
        if (called === "reduce" || called === "reduceRight") {
          if (param.index === 0) return (args.length < 3 || given(2)) && given(0) && own(param.body[0], param.body[1]);
          return param.index <= 3 && (param.index === 2 || given(0));
        }
      }
      if ((name === "replace" || name === "replaceAll") && position === 1) return receiver() && own(args[0]![0], args[0]![1]);
      // `Array.from`'s mapping: an element of the list it copies, an index (review round 6).
      if (name === "from" && start !== undefined && /^Array\s*$/.test(m.slice(start, dot))) {
        if (position !== 1) return false;
        return param.index === 1 || (param.index === 0 && own(args[0]![0], args[0]![1]));
      }
      if (position !== 0) return false;
      // A promise's `then`: what it settles to (review round 8).
      if (name === "then") return param.index === 0 && receiver();
      if (name === "sort") return param.index <= 1 && receiver();
      if (name === "reduce" || name === "reduceRight") {
        if (param.index === 0) return (args.length < 2 || own(args[1]![0], args[1]![1])) && receiver() && own(param.body[0], param.body[1]);
        return param.index <= 3 && (param.index === 2 || receiver());
      }
      if (!ELEMENT_CALLBACK_METHODS.has(name) || param.index > 2) return false;
      return param.index === 1 || receiver();
    };
    /**
     * The key a function stands under in an object literal a variable holds (`var o = { run: function (…) }`), read as
     * that variable's method (review round 8): `o.run`.
     */
    const methodKeyOf = (fn: number): string | undefined => {
      const colon = back(fn - 1);
      if (m[colon] !== ":") return undefined;
      const key = wordEndingAt(back(colon - 1));
      const before = key ? back(key[1] - 1) : -1;
      const brace = enclosing[fn]!;
      let holder = brace >= 0 && m[brace] === "{" ? writtenTo(brace) : undefined;
      // The object a module's function returns (`var mod = (function () { … return { run: function (…) {…} }; })()`,
      // FIX-292): the variable its call is written to.
      if (holder === undefined && brace >= 0 && m[brace] === "{" && wordEndingAt(back(brace - 1))?.[0] === "return") holder = moduleOf(brace);
      return key && holder !== undefined && (m[before] === "{" || m[before] === ",") ? `${holder}.${key[0]}` : undefined;
    };
    /** The variable an IIFE's call is written to, where `k` stands in its body's top level `return`. */
    const moduleOf = (k: number): string | undefined => {
      for (let b = enclosing[k]!, steps = 0; b >= 0 && steps < 64; b = enclosing[b]!, steps++) {
        if (m[b] !== "{") continue;
        const head = back(b - 1);
        if (m[head] !== ")" || openOf[head]! < 0) return undefined;
        const word = wordEndingAt(back(openOf[head]! - 1));
        if (word?.[0] !== "function") return undefined;
        const group = enclosing[word[1]]!;
        if (group < 0 || m[group] !== "(" || closeOf[group]! < 0) return undefined;
        const call = skip(closeOf[group]! + 1);
        return m[call] === "(" && closeOf[call]! >= 0 ? writtenTo(group) : undefined;
      }
      return undefined;
    };
    /**
     * Each use of a variable's method (`o.run`), at the method's name: a call where `(` follows it, any other use (taken
     * as a value, `o.run.call`) where none does, which calledParameter reads as code it does not follow calling it.
     */
    const methodCalls = (path: string): number[] => {
      const [holder, name] = path.split(".");
      const out: number[] = [];
      for (const k of occurrences.get(holder!) ?? []) {
        const dot = skip(k + holder!.length);
        if (m[dot] !== "." || m[dot + 1] === "." || m[back(k - 1)] === ".") continue;
        const at = skip(dot + 1);
        if (m.startsWith(name!, at) && !/[\w$]/.test(m[at + name!.length] ?? "")) out.push(at);
      }
      return out;
    };
    /**
     * A function handed to the script's own function (`each(function (p) {…})`): the arguments each call of that
     * function's parameter gives, there; undefined where it is no such argument, empty where the parameter is used
     * another way.
     */
    const handedTo = (fn: number): Array<Array<[number, number]>> | undefined => {
      const before = back(fn - 1);
      const open = m[before] === "(" ? before : enclosing[fn]!;
      if (open < 0 || m[open] !== "(") return undefined;
      const args = argumentsAt(open);
      const position = args?.findIndex(([s, e]) => s <= fn && fn < e) ?? -1;
      const callee = wordEndingAt(back(open - 1));
      if (!args || position < 0 || !callee || m[back(callee[1] - 1)] === "." || !ownFunctions.has(callee[0])) return undefined;
      const out: Array<Array<[number, number]>> = [];
      for (const [word, list] of params) {
        for (const param of list) {
          if (param.index !== position || functionNames.get(param.fn) !== callee[0]) continue;
          for (const k of occurrences.get(word) ?? []) {
            if (k < param.body[0] || k >= param.body[1]) continue;
            const call = skip(k + word.length);
            const given = m[call] === "(" ? argumentsAt(call) : undefined;
            if (given === undefined) return [];
            out.push(given);
          }
        }
      }
      return out;
    };
    /**
     * The script's own function's parameter (round 8, the lead's ruling (A)): the script's own where every call of the
     * function gives it the script's own text (a call by its name, or where it stands: an IIFE); a function used any
     * other way (handed on, stored) may be called by code the scan does not follow: not.
     */
    const calledParameter = (param: Parameter, depth = 0): boolean => {
      const sites: Array<Array<[number, number]>> = [];
      // A call the scan does not follow (FIX-292): the script's own code may make it, so the parameter is the script's
      // own text it does not spell (any text), unless code the scan reads as none of the script's is given the function.
      let unfollowed = false;
      const name = functionNames.get(param.fn) ?? methodKeyOf(param.fn);
      const handed = name === undefined ? handedTo(param.fn) : undefined;
      if (name !== undefined) {
        const method = functionNames.get(param.fn) === undefined;
        for (const k of method ? methodCalls(name) : (occurrences.get(name) ?? [])) {
          const before = wordEndingAt(back(k - 1))?.[0];
          if (before === "function" || before === "var" || before === "let" || before === "const") continue;
          const open = skip(k + (method ? name.split(".")[1]! : name).length);
          if (m[open] === "=" && m[open + 1] !== "=") continue;
          const args = m[open] === "(" ? argumentsAt(open) : undefined;
          if (args !== undefined) {
            sites.push(args);
            continue;
          }
          // A tag's call (`f\`…\``, FIX-292): every parameter holds a part of the template's text.
          const tagged = m[open] === "`" ? literalAt.get(open) : undefined;
          if (tagged !== undefined) {
            sites.push(Array.from({ length: Math.max(param.index + 1, 1) }, (): [number, number] => [open, tagged]));
            continue;
          }
          // Handed to the language's callback method by its name (`list.reduce(add, '')`, review round 8).
          const callback = depth < 8 ? callbackParameter({ ...param, fn: k }) : undefined;
          if (callback === false) return false;
          if (callback === undefined) {
            if (depth >= 8 || handedToRuntime(k)) return false;
            unfollowed = true;
          }
        }
      } else if (handed !== undefined) {
        // Handed to the script's own function: what that function's parameter is called with (review round 8).
        if (depth >= 8) return false;
        if (handed.length === 0) unfollowed = true;
        for (const call of handed) sites.push(call);
      } else {
        // An IIFE: `(function (…) {…})(…)`.
        const group = enclosing[param.fn]!;
        const call = group < 0 || m[group] !== "(" || closeOf[group]! < 0 ? -1 : skip(closeOf[group]! + 1);
        const args = call >= 0 && m[call] === "(" ? argumentsAt(call) : undefined;
        if (args !== undefined) sites.push(args);
        else if (handedToRuntime(param.fn)) return false;
        else unfollowed = true;
      }
      const given = sites.every((args) => {
        if (param.index < 0) return args.every(([s, e]) => own(s, e));
        if (param.rest) return args.slice(param.index).every(([s, e]) => own(s, e));
        const arg = args[param.index];
        return arg === undefined || own(arg[0], arg[1]);
      });
      if (given && unfollowed) {
        const into = collectors[collectors.length - 1];
        if (into) {
          into.joinable = false;
          into.preserving = false;
        }
      }
      return given;
    };
    /**
     * Whether the function or the name at `k` is given to code the scan reads as no part of the script's own (FIX-292):
     * an argument, or a part of one, of a call whose callee is not the script's own text; or a value written into a
     * member of such a value.
     */
    const handedToRuntime = (k: number): boolean => {
      const before = back(k - 1);
      if (m[before] === "=" && !"=!<>".includes(m[before - 1] ?? "") && m[before + 1] !== "=") {
        const start = chainStart(before);
        if (start !== undefined && start < before && !own(start, back(before - 1) + 1)) return true;
      }
      for (let b = enclosing[k]!, steps = 0; b >= 0 && steps < 64; b = enclosing[b]!, steps++) {
        if (m[b] !== "(") continue;
        const head = back(b - 1);
        const word = head >= 0 ? wordEndingAt(head) : undefined;
        const call =
          head >= 0 &&
          (m[head] === ")" ||
            m[head] === "]" ||
            (word !== undefined && (m[back(word[1] - 1)] === "." || (!NOT_CALLEE.has(word[0]) && !STATEMENT_HEADS.has(word[0]) && word[0] !== "function"))));
        if (!call) continue;
        // The script's own function called by its name is its code, whatever reads it now.
        if (word !== undefined && ownFunctions.has(word[0]) && m[back(word[1] - 1)] !== ".") continue;
        const start = chainStart(b);
        if (start === undefined || !own(start, head + 1)) return true;
      }
      return false;
    };
    /** Whether a callback at `k` is a function the script writes there, or a decoder: none that may fill its array. */
    const inlineCallback = (k: number): boolean => {
      const text = m.slice(k, k + 256);
      return /^(?:function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(text) || DECODER_REFERENCE.test(text) || READING_CALLBACK.test(text);
    };
    /**
     * No use of a name may fill what it holds with another value, as the walk's fillsOf reads it: each use reads it (a compound
     * assignment's operand too), fills it (by a filling method of its own or of a member of it, a member's write) with
     * the script's own text, gives it to a callback the script writes there, hands it to a function that only reads it,
     * puts it into a container a variable of the script holds, or returns it from a callback; any other use (handed to
     * a call, stored, aliased, returned elsewhere, a choice's branch) may fill it.
     */
    /**
     * The names of the parameters of the function written at `k` (`function (a, b) {…}`, `(a, b) => …`, `a => …`), in
     * order; a pattern's or a rest's place holds no name.
     */
    const parametersAt = (k: number): Array<string | undefined> => {
      const head = /^(?:function\b\s*(?:\*\s*)?(?:[A-Za-z_$][\w$]*\s*)?)?/.exec(m.slice(k, k + 64))![0];
      const open = skip(k + head.length);
      if (m[open] !== "(") {
        const word = /^[A-Za-z_$][\w$]*/.exec(m.slice(open, open + MAX_KEY))?.[0];
        return word === undefined ? [] : [word];
      }
      return (argumentsAt(open) ?? []).map(([s, e]) => /^\s*([A-Za-z_$][\w$]*)\s*$/.exec(m.slice(s, e))?.[1]);
    };
    /**
     * Whether an element method's callback written at `k` fills nothing through its list parameter (FIX-292): the list is
     * the third parameter (`reduce`'s fourth), another name for the receiver, whose fills heldFilled reads.
     */
    const arrayParameterUnfilled = (k: number, method: string): boolean => {
      if (!/^(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(m.slice(k, k + 16))) return true;
      const list = parametersAt(k)[method === "reduce" || method === "reduceRight" ? 3 : method === "sort" ? -1 : 2];
      return list === undefined || heldFilled(list);
    };
    /**
     * Whether an element method's callback over the list written at `open` (`[a, b].forEach(…)`) fills nothing through
     * its element or its list parameter (FIX-292): each another name for the elements, whose fills heldFilled reads.
     */
    const elementsUnfilled = (open: number): boolean => {
      const dot = skip(closeOf[open]! + 1);
      const method = /^\.\s*([A-Za-z_$][\w$]*)\s*\(/.exec(m.slice(dot, dot + MAX_KEY));
      if (!method || !(ELEMENT_CALLBACK_METHODS.has(method[1]!) || method[1] === "reduce" || method[1] === "reduceRight")) return true;
      const callback = skip(dot + method[0].length);
      if (!/^(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/.test(m.slice(callback, callback + 16))) return true;
      const names = parametersAt(callback);
      const reduce = method[1] === "reduce" || method[1] === "reduceRight";
      return [names[reduce ? 1 : 0], names[reduce ? 3 : 2]].every((name) => name === undefined || heldFilled(name));
    };
    /** Whether the `[` at `k` reads a member of what stands right before it (`o[k]`), not an array's start. */
    const memberIndex = (k: number): boolean => {
      const last = back(k - 1);
      if (last < 0) return false;
      if (m[last] === ")" || m[last] === "]") return true;
      const word = wordEndingAt(last);
      return word !== undefined && !NOT_CALLEE.has(word[0]) && !STATEMENT_HEADS.has(word[0]);
    };
    /** Whether the array at `k` is read at once by a method that makes its result of its parts (`[e, p].join('')`). */
    const readAtOnce = (k: number): boolean => {
      const close = closeOf[k]!;
      if (close < 0) return false;
      const dot = skip(close + 1);
      if (m[dot] !== "." || m[dot + 1] === ".") return false;
      const method = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(m.slice(dot + 1, dot + 1 + MAX_KEY));
      return method !== null && OWN_METHODS.has(method[1]!) && !FILLING.has(method[1]!);
    };
    /**
     * Whether a name may hold a list or an object, which a use may fill (review round 6, as the walk's): a parameter, or
     * a write that gives one (an array's or an object's literal, `new`, a list's method, a call or a member of code
     * the scan reads as no text, another such name). One that holds text or a number alone is no container: no use
     * fills it.
     */
    const containers = new Map<string, boolean>();
    const mayHoldObject = (word: string): boolean => {
      let answer = containers.get(word);
      if (answer !== undefined) return answer;
      containers.set(word, false);
      answer = params.has(word) || notOwn.has(word) || (shapes.get(word) ?? []).some(([s, e]) => objectShaped(s, e));
      containers.set(word, answer);
      return answer;
    };
    /** Whether a value's text may give a list or an object: by its first operand, and by the last method its chain calls. */
    const objectShaped = (start: number, end: number): boolean => {
      let k = skip(start);
      if (k >= end) return true;
      const c = m[k]!;
      if (c === "[" || c === "{" || c === "(") return true;
      let shaped: boolean;
      const literal = literalAt.get(k);
      if (literal !== undefined) {
        shaped = false;
        k = literal;
      } else if (/[\d.+\-!~]/.test(c)) return false;
      else {
        const word = /^[A-Za-z_$][\w$]*/.exec(m.slice(k, k + MAX_KEY))?.[0];
        if (word === undefined || word === "new" || word === "function") return true;
        shaped = TEXT_FUNCTIONS.has(word) ? false : declaredName(word) ? mayHoldObject(word) : true;
        k += word.length;
      }
      for (let links = 0; links < 64; links++) {
        const next = skip(k);
        if (next >= end) return shaped;
        if (m[next] === "." && m[next + 1] !== ".") {
          const name = /^\s*([A-Za-z_$][\w$]*)/.exec(m.slice(next + 1, next + 1 + MAX_KEY));
          if (!name) return true;
          k = next + 1 + name[0].length;
          const open = skip(k);
          if (m[open] === "(" && closeOf[open]! >= 0) {
            k = closeOf[open]! + 1;
            shaped = TEXT_RESULTS.has(name[1]!) ? false : name[1] === "concat" || name[1] === "slice" ? shaped : true;
          } else shaped = name[1] !== "length";
        } else if ((m[next] === "[" || m[next] === "(") && closeOf[next]! >= 0) {
          k = closeOf[next]! + 1;
          shaped = true;
        } else return m[next] === "?" || m[next] === "|" || m[next] === "&";
      }
      return true;
    };
    /** The names whose store into another variable unfilled reads (a store back into the first is no fill of it). */
    const storing = new Set<string>();
    /**
     * Whether no use of `word` may fill it with what the script's own text does not give. With `fillsOnly` (FIX-292's
     * routes: another variable that holds a member of it, a callback's list or element parameter), only a fill through it
     * counts, as one into the container; a hand-off of it elsewhere does not, so the container's own text stays read.
     */
    let storeDepth = 0;
    const unfilled = (word: string, fillsOnly = false): boolean => {
      // Text or a number alone: no use fills it.
      if (!mayHoldObject(word)) return true;
      // Stores inside one another (`b = a; c = b; …`), each read by the one before: past MAX_STORE_DEPTH, a bound.
      if (storeDepth >= MAX_STORE_DEPTH) {
        bound();
        return false;
      }
      storeDepth++;
      try {
        return unfilledUses(word, fillsOnly);
      } finally {
        storeDepth--;
      }
    };
    const unfilledUses = (word: string, fillsOnly: boolean): boolean => {
      for (const k of occurrences.get(word) ?? []) {
        if (++work > MAX_OWN_WORK) {
          bound();
          return false;
        }
        if (declaredAt.has(k)) continue;
        let j = k + word.length;
        let links = 0;
        // Whether the chain's last link calls (`o.f()`): what it stores is no member of it.
        let called = false;
        for (; links < 16; links++) {
          const next = skip(j);
          if (m[next] === "." && m[next + 1] !== ".") {
            const at = skip(next + 1);
            const member = /^[A-Za-z_$][\w$]*/.exec(m.slice(at, at + MAX_KEY));
            if (!member) break;
            j = at + member[0].length;
            called = false;
            const open = skip(j);
            if (m[open] !== "(") continue;
            const close = closeOf[open]!;
            if (close < 0) return false;
            if (FILLING.has(member[0]) && !own(open + 1, close)) return false;
            // A filling function of the language's on it (`Object.defineProperty(list, i, d)`, FIX-292) is read below.
            if (ELEMENT_CALLBACK_METHODS.has(member[0]) || member[0] === "sort" || member[0] === "reduce" || member[0] === "reduceRight") {
              const callback = skip(open + 1);
              if (close > open + 1 && !inlineCallback(callback)) {
                if (!fillsOnly) return false;
              } else if (close > open + 1 && !arrayParameterUnfilled(callback, member[0])) return false;
            }
          } else if ((m[next] === "[" || (m[next] === "(" && links > 0)) && closeOf[next]! >= 0) {
            called = m[next] === "(";
            j = closeOf[next]! + 1;
          } else break;
        }
        const after = skip(j);
        // A compound write of a member of it (`o.q += t`, round 3) puts its value in as `=` does.
        const compound = links > 0 ? COMPOUND_OPERATOR.exec(m.slice(after, after + 5)) : null;
        if ((m[after] === "=" && m[after + 1] !== "=" && m[after + 1] !== ">") || compound) {
          // A write of the name itself is one of its writes; of a member of it, it must be the script's own text.
          if (links === 0) continue;
          const at = skip(after + (compound ? compound[0].length : 1));
          const end = valueEnd(at);
          if (end === undefined || !own(at, end)) return false;
          continue;
        }
        // A member of it stored in another variable (`var f = o.list`, FIX-292): that variable's fills are its too.
        if (links > 0 && !called && after < n && WHOLE_VALUE_END.test(m[after]!)) {
          const eq = back(k - 1);
          const target = m[eq] === "=" && !"=!<>+-*/%^&|?".includes(m[eq - 1] ?? "") ? wordEndingAt(back(eq - 1)) : undefined;
          if (target && target[0] !== word && declaredName(target[0]) && !".]".includes(m[back(target[1] - 1)] ?? "") && !storing.has(word)) {
            storing.add(word);
            try {
              if (!heldFilled(target[0])) return false;
            } finally {
              storing.delete(word);
            }
          }
        }
        // A member of it handed whole to code the analyzer does not see (`lib.f(o.list)`, FIX-292): that code may fill it.
        if (links > 0 && !called && after < n && (m[after] === "," || m[after] === ")")) {
          const open = enclosing[k]!;
          const callee = open >= 0 && m[open] === "(" ? wordEndingAt(back(open - 1)) : undefined;
          const dot = callee ? back(callee[1] - 1) : -1;
          const owner = callee && m[dot] === "." ? wordEndingAt(back(dot - 1))?.[0] : undefined;
          // Code that only reads what it is given, or decodes it, fills nothing.
          const reads =
            !callee ||
            READING_PATHS.has(owner === undefined ? callee[0] : `${owner}.${callee[0]}`) ||
            Object.hasOwn(GLOBAL_DECODERS, callee[0]) ||
            Object.hasOwn(METHOD_DECODERS, callee[0]) ||
            Object.hasOwn(CHAR_CODE_FUNCTIONS, callee[0]);
          if (!reads && unseenCallee(callee!)) return false;
        }
        if (links > 0 || m.startsWith("=>", after)) continue;
        // An operand of a larger value (`a + p`, a choice's test) is read there; only the whole value goes on.
        if (after < n && !WHOLE_VALUE_END.test(m[after]!) && !/^(?:\|\||&&|\?\?)/.test(m.slice(after, after + 2))) continue;
        const before = back(k - 1);
        const prev = m[before];
        if (prev === "(" || prev === "," || prev === "[") {
          const open = prev === "(" || prev === "[" ? before : enclosing[k]!;
          if (open < 0) continue;
          // An element of an array: a member's index reads it; a temporary list that a reading method reads at once
          // (`[e, p].join('')`) does too (review round 6); any other list may be filled through.
          if (m[open] === "[") {
            // A list an element method's callback is given its elements of (`[list].forEach(function (l) {…})`, FIX-292):
            // the callback's element and list are other names for it.
            if (readAtOnce(open) && !elementsUnfilled(open)) return false;
            if (memberIndex(open) || readAtOnce(open) || returnedToCallback(open) || heldLiteral(open, word, fillsOnly)) continue;
            if (fillsOnly) continue;
            return false;
          }
          if (m[open] === "{") {
            if (heldLiteral(open, word, fillsOnly) || fillsOnly) continue;
            return false;
          }
          // A parameter's list, not a call's arguments.
          const close = closeOf[open]!;
          if (close >= 0 && m.startsWith("=>", skip(close + 1))) continue;
          const head = back(open - 1);
          if (m[head] === ")" || m[head] === "]") {
            if (fillsOnly) continue;
            return false;
          }
          const callee = wordEndingAt(head);
          // A keyword heads a statement, not a call, but a member's name (`lib.with(l)`, round 3) is no keyword.
          const member = callee !== undefined && m[back(callee[1] - 1)] === ".";
          if (!callee || (!member && (NOT_CALLEE.has(callee[0]) || STATEMENT_HEADS.has(callee[0]) || callee[0] === "each"))) continue;
          if (callee[0] === "function" || FUNCTION_NAMED.test(m.slice(Math.max(0, callee[1] - 32), callee[1]))) continue;
          const dot = back(callee[1] - 1);
          const owner = m[dot] === "." ? wordEndingAt(back(dot - 1))?.[0] : undefined;
          const path = owner === undefined ? callee[0] : `${owner}.${callee[0]}`;
          if (
            READING_PATHS.has(path) ||
            LIST_PATHS.has(path) ||
            Object.hasOwn(GLOBAL_DECODERS, callee[0]) ||
            Object.hasOwn(METHOD_DECODERS, callee[0]) ||
            Object.hasOwn(CHAR_CODE_FUNCTIONS, callee[0])
          )
            continue;
          // A method or a function run by `.call` or `.apply` on it (FIX-292, review round 1's finding 5): a filling
          // method's other arguments fill it; the script's own function may fill it as its code does (no own reading).
          if (m[dot] === "." && (callee[0] === "call" || callee[0] === "apply")) {
            const run = runBefore(dot);
            const args = argumentsAt(open);
            const first = args?.[0];
            if (FILLING.has(run) && first !== undefined && first[0] <= k && k < first[1]) {
              if (args!.slice(1).every(([s, e]) => own(s, e))) continue;
              return false;
            }
            if (ownFunctions.has(run) || declaredName(run)) {
              if (fillsOnly) continue;
              return false;
            }
          }
          // The receiver of a method: unseen code's value (a name the script does not declare), or the script's own
          // object whose own method of that name may fill it as its code does (FIX-292, review round 1's finding 3).
          const root = m[dot] === "." ? rootOf(dot, 0) : undefined;
          if (m[dot] === "." && ownMethods.has(callee[0]) && root !== undefined && declaredName(root)) return false;
          if (m[dot] === "." && unseenCallee(callee)) return false;
          // An argument of a text's or a list's method that makes its result of its parts (`e.concat(p)`, `p.at(i)`).
          if (m[dot] === "." && OWN_METHODS.has(callee[0]) && !FILLING.has(callee[0])) continue;
          // Put into a container a variable of the script holds (`parts.push(p)`), whose own reading checks its fills.
          if (FILLING.has(callee[0]) && root !== undefined && declaredName(root) && !params.has(root)) continue;
          if (m[dot] !== "." && ownArgument(callee[0], open, k, word, fillsOnly)) continue;
          // The language's function that writes its first argument (`Object.defineProperty(list, 1, { value: v })`,
          // FIX-292): what it writes is a fill of the script's own text where its other arguments are.
          const args = argumentsAt(open);
          if (WRITING_PATHS.has(path) && args !== undefined && args[0] !== undefined && args[0][0] <= k && k < args[0][1]) {
            if (args.slice(1).every(([s, e]) => own(s, e))) continue;
            return false;
          }
          if (fillsOnly) continue;
          return false;
        }
        if (prev === "=") {
          // A comparison reads it, and so does a compound assignment (`e += p`); `=` and a logical one store it, in a
          // variable of the script's that no use fills (review round 8) as well as anywhere.
          const op = m[before - 1] ?? "";
          const logical = (op === "&" || op === "|" || op === "?") && m[before - 2] === op;
          if (op !== "" && "=!<>+-*/%^&|".includes(op) && !logical) continue;
          const target = logical ? undefined : wordEndingAt(back(before - 1));
          if (target && target[0] !== word && declaredName(target[0]) && !".]".includes(m[back(target[1] - 1)] ?? "") && !storing.has(word)) {
            storing.add(word);
            try {
              if (unfilled(target[0], fillsOnly)) continue;
            } finally {
              storing.delete(word);
            }
            return false;
          }
          if (fillsOnly) continue;
          return false;
        }
        if (prev === ":" && enclosing[k]! >= 0 && m[enclosing[k]!] === "{" && heldLiteral(enclosing[k]!, word, fillsOnly)) continue;
        if (fillsOnly) continue;
        if (prev === ":" || prev === "?" || prev === "|" || prev === "&") return false;
        // A callback's return goes to its method's result, which the reader reads as the callback's returns; the script's
        // own function's to its calls, which read it (round 8).
        if (wordEndingAt(before)?.[0] === "return" && !callbackBody(k) && !calledBody(k)) return false;
        // Returned by the script's own function whose callers fill or write what a call gives (`f().push(x)`, round 3).
        if (wordEndingAt(before)?.[0] === "return" && returnedLinked(k)) return false;
        // Returned by the script's own function whose value a call hands whole to code the analyzer does not see (FIX-292).
        if (wordEndingAt(before)?.[0] === "return" && returnedToUnseen(k)) return false;
      }
      return true;
    };
    /**
     * Whether the literal at `open` (`{` or `[`), which holds `word`, is a container of the script's own that no use
     * fills: the whole value of a store into its variable, or a member of such a literal (review round 9: what the
     * script keeps in its own object is read where that object is read, its fills through the object too).
     */
    const heldLiteral = (open: number, word: string, fillsOnly = false): boolean => {
      if (storing.has(word)) return false;
      for (let at = open, steps = 0; steps < 16; steps++) {
        const close = closeOf[at]!;
        if (close < 0) return false;
        const before = back(at - 1);
        const after = skip(close + 1);
        if (m[before] === "=" && !"=!<>+-*/%&|^?".includes(m[before - 1] ?? "")) {
          const target = wordEndingAt(back(before - 1));
          if (!target || !declaredName(target[0]) || ".]".includes(m[back(target[1] - 1)] ?? "")) return false;
          if (after < n && !WHOLE_VALUE_END.test(m[after]!)) return false;
          storing.add(word);
          try {
            return fillsOnly ? heldFilled(target[0]) : heldUnfilled(target[0]);
          } finally {
            storing.delete(word);
          }
        }
        const outer = enclosing[at]!;
        if ((m[before] !== ":" && m[before] !== "," && m[before] !== "[") || outer < 0 || (m[outer] !== "{" && m[outer] !== "[")) return false;
        if (m[after] !== "," && after !== closeOf[outer]) return false;
        at = outer;
      }
      return false;
    };
    /** The script's own functions by their names, and each one's plain parameter at a position (a pattern's are none). */
    let functionsByName: Map<string, number[]> | undefined;
    let plainParameters: Map<string, string | null> | undefined;
    /** Whether `word`, the argument at `k` of a call of the script's own function `callee`, is held by parameters no use fills (review round 9). */
    const ownArgument = (callee: string, open: number, k: number, word: string, fillsOnly = false): boolean => {
      if (storing.has(word)) return false;
      if (!functionsByName || !plainParameters) {
        functionsByName = new Map();
        plainParameters = new Map();
        for (const [fn, name] of functionNames) functionsByName.set(name, [...(functionsByName.get(name) ?? []), fn]);
        for (const [name, list] of params)
          for (const param of list) {
            const key = `${param.fn}:${param.index}`;
            plainParameters.set(key, plainParameters.has(key) ? null : name);
          }
      }
      const args = argumentsAt(open);
      const index = args?.findIndex(([s, e]) => s <= k && k < e) ?? -1;
      if (index < 0 || m.slice(args![index]![0], k).trim() !== "") return false;
      const names: string[] = [];
      for (const fn of functionsByName.get(callee) ?? []) {
        let name = plainParameters.get(`${fn}:${index}`);
        // A rest parameter before it takes it (FIX-292); else, where no parameter does, only `arguments` reads it.
        if (name === undefined) name = [...params].find(([, list]) => list.some((p) => p.fn === fn && p.rest && p.index <= index))?.[0] ?? "arguments";
        if (typeof name !== "string") return false;
        names.push(name);
      }
      if (names.length === 0) return false;
      storing.add(word);
      try {
        return names.every(fillsOnly ? heldFilled : heldUnfilled);
      } finally {
        storing.delete(word);
      }
    };
    /** unfilled of a variable or a parameter that holds another's container, read once for each (linear). */
    const holderUnfilled = new Map<string, boolean>();
    const heldUnfilled = (name: string): boolean => {
      let answer = holderUnfilled.get(name);
      if (answer === undefined) {
        answer = unfilled(name);
        holderUnfilled.set(name, answer);
      }
      return answer;
    };
    /** unfilled of such a name by its fills alone (FIX-292's routes), read once for each (linear). */
    const holderFilled = new Map<string, boolean>();
    const heldFilled = (name: string): boolean => {
      let answer = holderFilled.get(name);
      if (answer === undefined) {
        answer = unfilled(name, true);
        holderFilled.set(name, answer);
      }
      return answer;
    };
    /** Whether the nearest function body around `k` is the script's own function's that the scan follows the calls of (round 8). */
    const calledBody = (k: number): boolean => {
      for (let b = enclosing[k]!, steps = 0; b >= 0 && steps < 64; b = enclosing[b]!, steps++) {
        if (m[b] !== "{") continue;
        const head = back(b - 1);
        if (m[head] !== ")" || openOf[head]! < 0) continue;
        const word = wordEndingAt(back(openOf[head]! - 1));
        const fn =
          word?.[0] === "function"
            ? word[1]
            : word && FUNCTION_NAMED.test(m.slice(Math.max(0, word[1] - 32), word[1]))
              ? wordEndingAt(back(word[1] - 1))?.[1]
              : undefined;
        if (fn === undefined) continue;
        if (functionNames.has(fn) || methodKeyOf(fn) !== undefined || (handedTo(fn)?.length ?? 0) > 0) return true;
        // A function the script's own function returns is called where that one's result is (review round 8).
        if (wordEndingAt(back(fn - 1))?.[0] === "return") continue;
        // An IIFE's.
        const group = enclosing[fn]!;
        return group >= 0 && m[group] === "(" && closeOf[group]! >= 0 && m[skip(closeOf[group]! + 1)] === "(";
      }
      return false;
    };
    /** Whether the nearest function body around `k` is a callback's, of a method that reads its returns (`map`, `reduce`, …). */
    const callbackBody = (k: number): boolean => {
      for (let b = enclosing[k]!, steps = 0; b >= 0 && steps < 64; b = enclosing[b]!, steps++) {
        if (m[b] !== "{") continue;
        const head = back(b - 1);
        let fn: number | undefined;
        if (m[head] === ")" && openOf[head]! >= 0) {
          const open = openOf[head]!;
          const word = wordEndingAt(back(open - 1));
          if (word?.[0] === "function") fn = word[1];
          else if (word && FUNCTION_NAMED.test(m.slice(Math.max(0, word[1] - 32), word[1]))) fn = wordEndingAt(back(word[1] - 1))?.[1];
        } else if (m[head] === ">" && m[head - 1] === "=") {
          const list = back(head - 2);
          fn = m[list] === ")" ? (openOf[list]! >= 0 ? openOf[list]! : undefined) : wordEndingAt(list)?.[1];
        }
        if (fn === undefined) continue;
        return callbackAt(fn);
      }
      return false;
    };
    /**
     * Whether the function that starts at `fn` is a callback of a method that reads its returns or calls it on each
     * element (`map`, `reduce`, …), `Array.from`'s mapping among them (review round 6).
     */
    const callbackAt = (fn: number): boolean => {
      const before = back(fn - 1);
      const open = m[before] === "(" ? before : enclosing[fn]!;
      if (open < 0 || m[open] !== "(") return false;
      const method = wordEndingAt(back(open - 1));
      const dot = method ? back(method[1] - 1) : -1;
      if (!method || m[dot] !== ".") return false;
      if (method[0] === "from") return /^Array\s*$/.test(m.slice(chainStart(dot) ?? dot, dot));
      // The language's method run by `.call` (`Array.prototype.map.call(t, f)`, FIX-292): its callback.
      const name = method[0] === "call" ? runBefore(dot) : method[0];
      return ELEMENT_CALLBACK_METHODS.has(name) || ["reduce", "reduceRight", "sort", "replace", "replaceAll"].includes(name);
    };
    /** Whether the array at `k` is what a callback gives its method: returned (`return [p]`), or an arrow's body (`p => [p]`). */
    const returnedToCallback = (k: number): boolean => {
      const last = back(k - 1);
      if (wordEndingAt(last)?.[0] === "return") return callbackBody(k);
      if (m[last] !== ">" || m[last - 1] !== "=") return false;
      const list = back(last - 2);
      const fn = m[list] === ")" ? (openOf[list]! >= 0 ? openOf[list]! : undefined) : wordEndingAt(list)?.[1];
      return fn !== undefined && callbackAt(fn);
    };
    /** The first index of a sorted list of offsets at or after `s`. */
    const firstAt = <T>(list: ReadonlyArray<readonly [number, T]>, s: number): number => {
      let [low, high] = [0, list.length];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (list[middle]![0] < s) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    /**
     * The texts a split's separator at `k` may be, as the never list's reader of a table argument reads the
     * expression there (B-019: a literal, a choice, a variable's writes, a join): at most MAX_TEXTS known texts; null
     * for another (a pattern, a part read at run time), which may cut anywhere: the script's own text the reader does
     * not spell, as on the walk. Every split's separator is read in one pass, at the first.
     */
    let separatorNames: Map<number, SpelledName> | undefined;
    const separatorsAt = (k: number): string[] | null => {
      if (separatorNames === undefined) {
        const starts = cutAt.map(([, at]) => at);
        const names = scannedNames(masked, starts);
        separatorNames = new Map(starts.map((at, i) => [at, names[i]!]));
      }
      const name = separatorNames.get(k);
      const texts = name === undefined ? undefined : textsOf(name);
      return texts === undefined || texts.length === 0 ? null : texts;
    };
    /** A collector's texts with their fragments by each cut: a split's parts, which may span texts, are joins of them. */
    const fragment = (into: Collector, cuts: ReadonlyArray<string[] | null>): void => {
      if (cuts.includes(null)) {
        into.joinable = false;
        return;
      }
      for (const piece of [...into.pieces])
        for (const cut of (cuts as string[][]).flat())
          for (const part of piece.split(cut)) {
            if (++work > MAX_OWN_WORK || into.pieces.size >= MAX_PIECES) {
              into.joinable = false;
              into.bounded = true;
              return;
            }
            into.pieces.add(part);
          }
    };
    /** Whether the `?` at `i` is a choice's (not `??`, `?.` or `??=`). */
    const choiceQuestion = (i: number): boolean => m[i + 1] !== "?" && m[i - 1] !== "?" && !(m[i + 1] === "." && !/\d/.test(m[i + 2] ?? ""));
    /** Each choice's `:` by its `?`, in one pass over the text: a choice's branches stay inside one bracket, before a `,` or a `;`. */
    let colonOf: Map<number, number> | undefined;
    const colonsOf = (): Map<number, number> => {
      const out = new Map<number, number>();
      const open: number[][] = [[]];
      for (let i = 0; i < n; i++) {
        const c = m[i]!;
        if (c === "(" || c === "[" || c === "{") open.push([]);
        else if (c === ")" || c === "]" || c === "}") {
          if (open.length > 1) open.pop();
        } else if (c === "?" && choiceQuestion(i)) open[open.length - 1]!.push(i);
        else if (c === ":" && m[i + 1] !== ":") {
          const question = open[open.length - 1]!.pop();
          if (question !== undefined) out.set(question, i);
        } else if (c === "," || c === ";") open[open.length - 1]!.length = 0;
      }
      return out;
    };
    /**
     * The `?` and the `:` of a choice that is a range's whole value (outside its brackets), if it is one: its test is no
     * part of its value, its branches are (review round 6, as the walk reads a choice). None past an arrow's `=>`.
     */
    const topChoice = (s: number, e: number): [number, number] | undefined => {
      for (let i = s; i < e; i++) {
        const c = m[i]!;
        if (c === "(" || c === "[" || c === "{") {
          const close = closeOf[i]!;
          if (close < 0 || close >= e) return undefined;
          i = close;
        } else if (c === "?" && choiceQuestion(i)) {
          const colon = (colonOf ??= colonsOf()).get(i);
          return colon !== undefined && colon < e ? [i, colon] : undefined;
        } else if (c === "=" && m[i + 1] === ">") return undefined;
      }
      return undefined;
    };
    /** Whether every part of a range is the script's own text: each branch of a choice, by a stack (a chain of them is no deeper than one). */
    const own = (start: number, end: number): boolean => {
      const ranges: Array<[number, number]> = [inner(start, end)];
      while (ranges.length > 0) {
        const [s, e] = ranges.pop()!;
        const choice = s < e ? topChoice(s, e) : undefined;
        if (choice) ranges.push(inner(choice[0] + 1, choice[1]), inner(choice[1] + 1, e));
        else if (!ownPlain(s, e)) return false;
      }
      return true;
    };
    const ownPlain = (s: number, e: number): boolean => {
      if (s >= e || bad[e]! - bad[s]! > 0) return false;
      const into = collectors[collectors.length - 1];
      if (into) {
        if (unjoined[e]! - unjoined[s]! > 0) into.joinable = false;
        if (rearranged[e]! - rearranged[s]! > 0) into.preserving = false;
        if (valued[e]! - valued[s]! > 0) into.valued = true;
        for (let i = firstAt(pieceAt, s); i < pieceAt.length && pieceAt[i]![0] < e; i++) {
          if (++work > MAX_OWN_WORK) {
            bound();
            return false;
          }
          if (into.pieces.size >= MAX_PIECES) {
            into.joinable = false;
            into.bounded = true;
          } else into.pieces.add(pieceAt[i]![1]);
        }
      }
      // The script's names in the range, by a search of their sorted offsets.
      for (let i = firstAt(names, s); i < names.length && names[i]![0] < e; i++) {
        if (++work > MAX_OWN_WORK) {
          bound();
          return false;
        }
        if (!ownName(names[i]![1])) return false;
      }
      if (into) {
        const cuts: Array<string[] | null> = [];
        for (let i = firstAt(cutAt, s); i < cutAt.length && cutAt[i]![0] < e; i++) cuts.push(separatorsAt(cutAt[i]![1]));
        if (cuts.length > 0) fragment(into, cuts);
      }
      return true;
    };
    /** A range's reading by the one reader: whether it is the script's own text, and the literals it is a join of, where it is one. */
    const read = (start: number, end: number): OwnRead => {
      const collector: Collector = { pieces: new Set(), joinable: true, bounded: false, preserving: true, valued: false };
      collectors.push(collector);
      let answer: boolean;
      try {
        answer = own(start, end);
      } finally {
        collectors.pop();
      }
      return { ...collector, own: answer };
    };
    /** The lists a name iterates (a loop's `of`, an element callback's receiver); undefined where it iterates another way too. */
    const sources = (word: string): Array<[number, number]> | undefined => {
      const out: Array<[number, number]> = [...(loopSources.get(word) ?? [])];
      for (const param of params.get(word) ?? []) {
        const source = elementSource(param);
        if (!source) return undefined;
        out.push(source);
      }
      return out.length === 0 ? undefined : out;
    };
    /** The receiver of a callback whose parameter is an element of it (an array callback's first, `reduce`'s second). */
    const elementSource = (param: Parameter): [number, number] | undefined => {
      const before = back(param.fn - 1);
      const open = m[before] === "(" ? before : enclosing[param.fn]!;
      if (open < 0 || m[open] !== "(") return undefined;
      const method = wordEndingAt(back(open - 1));
      const dot = method ? back(method[1] - 1) : -1;
      if (!method || m[dot] !== "." || m[dot - 1] === ".") return undefined;
      const element = ELEMENT_CALLBACK_METHODS.has(method[0]) ? 0 : method[0] === "reduce" || method[0] === "reduceRight" ? 1 : -1;
      const start = chainStart(dot);
      return param.index === element && start !== undefined ? [start, dot] : undefined;
    };
    /**
     * The runs of a switch method's name (switchRuns) the script's own text holds where a name's value may come from
     * (FIX-292, the lead's call of 05:02, 2026-12-18; review round 1's findings 4 and 5), read where the scan reads the
     * name as no text of the script's own (a value read at run time is in it, or a route the scan does not follow): its
     * writes; what its uses put into it (a filling method's arguments, run by `.call` or `.apply` too, a member's or an
     * element's write); what the calls of the function whose parameter, `arguments` or `this` it is give; the script's
     * own functions and objects it is handed to, and a loop over a list that holds it; through each name that holds it
     * too. Undefined past MAX_OWN_WORK steps or MAX_REGION_NAMES names (fail closed).
     */
    /**
     * Whether the literal at `p` may be part of a value (regionRuns): not a computed member's key (`o['k']`), nor what a
     * call gives that keeps none of it in its result (a platform's or another's method's argument, `getValue('n')`); a
     * filling method's, a joining one's, a replacement's, the script's own function's argument is.
     */
    const valuePiece = (p: number): boolean => {
      const open = enclosing[p]!;
      if (open < 0) return true;
      const head = back(open - 1);
      // A list literal after a keyword (`return [`, `typeof [`, round 3) is a value; a member's key is not.
      const word = m[open] === "[" && WORDISH.test(m[head] ?? "") ? wordEndingAt(head)?.[0] : undefined;
      if (word !== undefined && (NOT_CALLEE.has(word) || STATEMENT_HEADS.has(word))) return true;
      if (m[open] === "[") return !(WORDISH.test(m[head] ?? "") || m[head] === ")" || m[head] === "]");
      if (m[open] !== "(") return true;
      const callee = wordEndingAt(head);
      if (!callee || (m[back(callee[1] - 1)] !== "." && (NOT_CALLEE.has(callee[0]) || STATEMENT_HEADS.has(callee[0]) || callee[0] === "function"))) return true;
      // Code the analyzer does not see may give back what it is given (the walk's keptCall, round 3); a platform
      // global's method gives a value read at run time.
      const dot = back(callee[1] - 1);
      const unseen = unseenCallee(callee) && !platformGlobal(m[dot] === "." ? (rootOf(dot, 0) ?? "") : callee[0]);
      if (m[dot] === ".") return FILLING.has(callee[0]) || VALUE_ARGUMENT_METHODS.has(callee[0]) || unseen;
      return declaredName(callee[0]) || KEEPING_FUNCTIONS.has(callee[0]) || unseen;
    };
    /**
     * Whether a method's receiver (the callee's chain before its dot) is code the analyzer does not see: a name the
     * script does not declare, none of the language's, or an object `new` makes of one (`new global.Util()`).
     */
    const unseenCallee = (callee: readonly [string, number]): boolean => {
      const dot = back(callee[1] - 1);
      if (m[dot] !== ".") return !declaredName(callee[0]) && !OWN_WORDS.has(callee[0]) && !READING_PATHS.has(callee[0]);
      const start = chainStart(dot);
      const text = start === undefined ? "" : m.slice(start, dot);
      const made = /^new\s+(?:(?:global|globalThis)\s*\.\s*)?([A-Za-z_$][\w$]*)/.exec(text);
      if (made) return !ownFunctions.has(made[1]!) && !OWN_WORDS.has(made[1]!);
      const held = /^(?:global|globalThis)\s*\.\s*([A-Za-z_$][\w$]*)/.exec(text);
      const root = held ? held[1] : rootOf(dot, 0);
      return root !== undefined && !declaredName(root) && !OWN_WORDS.has(root) && !GLOBAL_WORDS.has(root);
    };
    /** Whether a call of the own function whose body holds `k` is read on by a member or a call (`f().push(x)`, `f()[0] = x`). */
    const returnedLinked = (k: number): boolean => {
      const name = functionNames.get(functionAround(k));
      if (name === undefined) return false;
      for (const at of occurrences.get(name) ?? []) {
        const open = skip(at + name.length);
        if (m[open] !== "(" || closeOf[open]! < 0) continue;
        const after = skip(closeOf[open]! + 1);
        if ((m[after] === "." && m[after + 1] !== ".") || m[after] === "[") return true;
      }
      return false;
    };
    /** Whether the own function whose body holds `k` has a call handed whole to code the analyzer does not see (`lib.f(g())`). */
    const returnedToUnseen = (k: number): boolean => {
      const name = functionNames.get(functionAround(k));
      if (name === undefined) return false;
      for (const at of occurrences.get(name) ?? []) {
        const open = skip(at + name.length);
        if (m[open] !== "(" || closeOf[open]! < 0) continue;
        const after = skip(closeOf[open]! + 1);
        if (m[after] !== "," && m[after] !== ")") continue;
        const outer = enclosing[at]!;
        const callee = outer >= 0 && m[outer] === "(" ? wordEndingAt(back(outer - 1)) : undefined;
        if (callee && unseenCallee(callee)) return true;
      }
      return false;
    };
    let literalPieces: Array<[number, string]> | undefined;
    /**
     * The places a name's value may come from that its own uses and writes give (FIX-292, regionRuns): the ranges whose
     * literals may be part of it, its writes apart, the names whose places are its too (`held`), and of those the copies
     * of it the join reader reads where they stand (`plain`: a write that is the other name alone). Read once a name, past
     * MAX_OWN_WORK steps null (fail closed).
     */
    type Direct = { ranges: Array<[number, number]>; writes: Array<[number, number]>; held: string[]; plain: string[] };
    const directMemo = new Map<string, Direct | null>();
    const directOf = (w: string): Direct | null => {
      const known = directMemo.get(w);
      if (known !== undefined) return known;
      const ranges: Array<[number, number]> = [];
      const ownWrites: Array<[number, number]> = [];
      const held: string[] = [];
      const heldSet = new Set<string>();
      const plain: string[] = [];
      const hold = (name: string | undefined): void => {
        if (name === undefined || name === w || heldSet.has(name) || !(declaredName(name) || name === "this" || name === "arguments")) return;
        heldSet.add(name);
        held.push(name);
      };
      let steps = 0;
      const fail = (): null => {
        directMemo.set(w, null);
        return null;
      };
      const callsOf = (fn: number): void => {
        const name = functionNames.get(fn);
        if (name === undefined) return;
        for (const k of occurrences.get(name) ?? []) {
          const after = skip(k + name.length);
          const run = /^\.\s*(?:call|apply|bind)\s*\(/.exec(m.slice(after, after + 16));
          const open = run ? after + run[0].length - 1 : m[after] === "(" ? after : -1;
          if (open >= 0 && closeOf[open]! >= 0) ranges.push([open + 1, closeOf[open]!]);
        }
      };
      // The script's own code a value runs (round 3): the bodies of its own functions a range calls, by their names
      // (`f(…)`, `f.call(…)`, `new F(…)`, `o.m(…)` where the script writes a function `m`), and the names a range reads
      // where they may be part of its value (valuePiece), whose places are this name's too.
      const codeIn = (s: number, e: number): void => {
        // A function's body written to its name is its text where the name is read, and its own code where it runs
        // (bodiesNamed): it holds no value of the name's.
        const head = back(s - 1);
        if (m[s] === "{" && (m[head] === ")" || (m[head] === ">" && m[head - 1] === "="))) return;
        for (const match of m.slice(s, e).matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)/g)) {
          if (++steps > MAX_OWN_WORK) return;
          const k = s + match.index;
          const name = match[1]!;
          const after = skip(k + name.length);
          const runs = m[after] === "(" || /^\.\s*(?:call|apply|bind)\s*\(/.test(m.slice(after, after + 16));
          if (runs) ranges.push(...bodiesNamed(name));
          const member = m[back(k - 1)] === "." && m[back(k - 1) - 1] !== ".";
          // `this` and `arguments` are each function's own: the places of every one are no value of this name's.
          if (!member && !OWN_WORDS.has(name) && name !== "this" && name !== "arguments" && valuePiece(k)) hold(name);
        }
      };
      // A callback's parameter (round 3): the list the method that runs it is called on (`l.forEach(function (x) {…})`).
      const callbackOf = (fn: number): void => {
        const open = enclosing[fn]!;
        if (open < 0 || m[open] !== "(") return;
        const callee = wordEndingAt(back(open - 1));
        const dot = callee ? back(callee[1] - 1) : -1;
        if (
          !callee ||
          m[dot] !== "." ||
          !(ELEMENT_CALLBACK_METHODS.has(callee[0]) || callee[0] === "reduce" || callee[0] === "reduceRight" || callee[0] === "sort")
        )
          return;
        const start = chainStart(dot);
        if (start === undefined || start >= dot) return;
        ranges.push([start, dot]);
        codeIn(start, dot);
      };
      // A catch's parameter (round 3): what its `try` block throws, there or in the script's own code it runs.
      const caughtIn = (k: number): void => {
        const head = /catch\s*\(\s*$/.exec(m.slice(Math.max(0, k - 24), k));
        if (!head) return;
        const word = k - (m.slice(Math.max(0, k - 24), k).length - head.index);
        const close = back(word - 1);
        const open = m[close] === "}" ? openOf[close]! : -1;
        if (open < 0 || !/(?<![\w$.])try\s*$/.test(m.slice(Math.max(0, open - 8), open))) return;
        ranges.push([open + 1, close]);
        codeIn(open + 1, close);
      };
      for (const [s, e] of writes.get(w) ?? []) {
        ownWrites.push([s, e]);
        // A write of another name's value, or of a member of it (a destructured part's): that name's too.
        const root = /^\s*([A-Za-z_$][\w$]*)(?:\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]\n]*\]))*\s*$/.exec(m.slice(s, e));
        if (root) {
          if (/^\s*[A-Za-z_$][\w$]*\s*$/.test(m.slice(s, e)) && !plain.includes(root[1]!)) plain.push(root[1]!);
          hold(root[1]);
        }
        codeIn(s, e);
      }
      for (const param of params.get(w) ?? []) {
        callsOf(param.fn);
        callbackOf(param.fn);
      }
      if (w === "this") for (const fn of thisSites) callsOf(fn);
      // Each place it stands, and each call of the script's own function that returns it (round 3): what the
      // callers do with that call's value is done to this one's.
      const sites: Array<[number, number]> = (occurrences.get(w) ?? []).map((k) => [k, k + w.length]);
      for (const k of occurrences.get(w) ?? []) {
        caughtIn(k);
        if (wordEndingAt(back(k - 1))?.[0] !== "return") continue;
        const fn = functionNames.get(functionAround(k));
        if (fn === undefined) continue;
        for (const at of occurrences.get(fn) ?? []) {
          const open = skip(at + fn.length);
          if (m[open] === "(" && closeOf[open]! >= 0) sites.push([at, closeOf[open]! + 1]);
        }
      }
      for (const [k, start] of sites) {
        if (++steps > MAX_OWN_WORK) return fail();
        let j = start;
        let links = 0;
        for (; links < 16; links++) {
          const next = skip(j);
          if (m[next] === "." && m[next + 1] !== ".") {
            const at = skip(next + 1);
            const member = /^[A-Za-z_$][\w$]*/.exec(m.slice(at, at + MAX_KEY));
            if (!member) break;
            j = at + member[0].length;
            const open = skip(j);
            if (m[open] === "(" && closeOf[open]! >= 0) {
              if (FILLING.has(member[0]) || member[0] === "call" || member[0] === "apply" || member[0] === "concat") ranges.push([open + 1, closeOf[open]!]);
              // A callback the method gives it, or its elements, to: its parameters hold them.
              if (links === 0 && (ELEMENT_CALLBACK_METHODS.has(member[0]) || member[0] === "reduce" || member[0] === "reduceRight" || member[0] === "sort"))
                for (const param of parametersAt(skip(open + 1))) hold(param);
              j = closeOf[open]! + 1;
            }
          } else if (m[next] === "[" && closeOf[next]! >= 0) j = closeOf[next]! + 1;
          else break;
        }
        const after = skip(j);
        const compound = links > 0 ? COMPOUND_OPERATOR.exec(m.slice(after, after + 5)) : null;
        if (links > 0 && ((m[after] === "=" && m[after + 1] !== "=" && m[after + 1] !== ">") || compound)) {
          const at = skip(after + (compound ? compound[0].length : 1));
          const end = valueEnd(at);
          if (end !== undefined) ranges.push([at, end]);
        }
        const before = back(k - 1);
        // Held by another name as a whole value (`var a = w;`), or by a loop's variable over a list that holds it.
        const whole = links === 0 && (after >= n || WHOLE_VALUE_END.test(m[after]!));
        if (whole && m[before] === "=" && !"=!<>+-*/%^&|?".includes(m[before - 1] ?? "")) hold(wordEndingAt(back(before - 1))?.[0]);
        const open = m[before] === "(" ? before : m[before] === "," || m[before] === "[" ? enclosing[k]! : -1;
        if (open >= 0 && m[open] === "[") {
          const head = LOOP_LIST.exec(m.slice(Math.max(0, open - 64), open));
          if (head) hold(head[1]);
          // A list literal's element a method's callback is given (`[w].forEach(function (x) {…})`).
          const method = closeOf[open]! >= 0 ? /^\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/.exec(m.slice(closeOf[open]! + 1, closeOf[open]! + 1 + MAX_KEY)) : null;
          if (method && (ELEMENT_CALLBACK_METHODS.has(method[1]!) || method[1] === "reduce" || method[1] === "reduceRight"))
            for (const param of parametersAt(skip(closeOf[open]! + 1 + method[0].length))) hold(param);
        }
        if (open < 0 || m[open] !== "(") continue;
        // Handed to a call: the script's own function's body, or its object's, by the callee's name; a filling
        // method's arguments, where it runs by `.call` or `.apply`.
        const callee = wordEndingAt(back(open - 1));
        if (!callee) continue;
        if (callee[0] === "call" || callee[0] === "apply") {
          const dot = back(callee[1] - 1);
          const method = m[dot] === "." ? wordEndingAt(back(dot - 1))?.[0] : undefined;
          if (method !== undefined && (FILLING.has(method) || method === "map" || method === "concat")) ranges.push([open + 1, closeOf[open]!]);
        }
        const bodies = bodiesNamed(callee[0]);
        ranges.push(...bodies, ...(writes.get(callee[0]) ?? []));
        const dot = back(callee[1] - 1);
        const run = (callee[0] === "call" || callee[0] === "apply" || callee[0] === "bind") && m[dot] === "." ? runBefore(dot) : undefined;
        const runBodies = run === undefined ? [] : bodiesNamed(run);
        if (run !== undefined) ranges.push(...runBodies, ...(writes.get(run) ?? []));
        // The script's own function it is handed to may put what it is given besides into it (`this.push(a)` of
        // `f.call(list, a)`, FIX-292 round 3): that call's arguments.
        if (bodies.length > 0 || runBodies.length > 0 || (m[dot] !== "." && declaredName(callee[0]))) ranges.push([open + 1, closeOf[open]!]);
        const owner = m[dot] === "." ? rootOf(dot, 0) : undefined;
        if (owner !== undefined) ranges.push(...(writes.get(owner) ?? []));
      }
      if (steps > MAX_OWN_WORK) return fail();
      const out: Direct = { ranges, writes: ownWrites, held, plain };
      directMemo.set(w, out);
      return out;
    };
    /**
     * The names whose places are a name's (directOf, transitively), and which of them the join reader reads where they
     * stand (the name, and its plain copies); undefined past MAX_REGION_NAMES names or a name's bound (fail closed).
     */
    const closureOf = (word: string): { names: string[]; plain: Set<string> } | undefined => {
      const names = [word];
      const seen = new Set(names);
      const plain = new Set([word]);
      for (let i = 0; i < names.length; i++) {
        const direct = directOf(names[i]!);
        if (direct === null) return undefined;
        for (const name of direct.held) {
          if (seen.has(name)) continue;
          if (names.length >= MAX_REGION_NAMES) return undefined;
          seen.add(name);
          names.push(name);
          if (plain.has(names[i]!) && direct.plain.includes(name)) plain.add(name);
        }
      }
      return { names, plain };
    };
    /** Each name's own runs, all its places' (`all`) or but its writes' own level (`hidden`), read once (bounded by switchRuns). */
    const directRunsMemo = new Map<string, readonly string[] | null>();
    const directRuns = (word: string, hidden: boolean): readonly string[] | undefined => {
      const key = `${hidden ? "h" : "a"}:${word}`;
      const known = directRunsMemo.get(key);
      if (known !== undefined) return known ?? undefined;
      const direct = directOf(word);
      const pieces =
        direct === null ? undefined : rangePieces([...direct.ranges, ...(hidden ? direct.writes.flatMap(([s, e]) => hiddenSpans(s, e)) : direct.writes)]);
      const runs = pieces === undefined ? undefined : switchRuns(pieces);
      directRunsMemo.set(key, runs ?? null);
      return runs;
    };
    /** Each name's own places hold a literal with a letter or a digit (reachedOwn), read once; undefined past a bound. */
    const directTellingMemo = new Map<string, boolean | null>();
    const directTelling = (word: string): boolean | undefined => {
      const known = directTellingMemo.get(word);
      if (known !== undefined) return known ?? undefined;
      const direct = directOf(word);
      const pieces = direct === null ? undefined : rangePieces([...direct.ranges, ...direct.writes]);
      const out = pieces === undefined ? undefined : pieces.some((piece) => piece.kind === "text" && /[A-Za-z0-9]/.test(piece.text));
      directTellingMemo.set(word, out ?? null);
      return out;
    };
    /** The union of run sets, each once; undefined where one is (past a bound) or past MAX_RUNS_KEPT runs. */
    const unionRuns = (sets: ReadonlyArray<readonly string[] | undefined>): string[] | undefined => {
      const out = new Set<string>();
      for (const set of sets) {
        if (set === undefined) return undefined;
        for (const run of set) out.add(run);
        if (out.size > MAX_RUNS_KEPT) return undefined;
      }
      return [...out];
    };
    const runsMemo = new Map<string, readonly string[] | null>();
    /**
     * The runs of a switch method's name the script's own text holds where a name's value may come from (FIX-292 round
     * 2b, round 3): its writes, what its uses put into it, what the calls of the function whose parameter, `arguments` or
     * `this` it is give, the script's own functions and objects it is handed to and the arguments those calls give
     * besides, a loop or a callback given it or the list a callback's method runs over, a catch's `try` block and the own
     * code it runs, what the callers of an own function that returns it do with that call's value, the code its writes
     * run, and the same of each name whose places are its. Undefined past the bounds (fail closed).
     */
    const regionRuns = (word: string): readonly string[] | undefined => {
      const known = runsMemo.get(word);
      if (known !== undefined) return known ?? undefined;
      const closure = closureOf(word);
      const runs = closure === undefined ? undefined : unionRuns(closure.names.map((name) => directRuns(name, false)));
      runsMemo.set(word, runs ?? null);
      return runs;
    };
    /**
     * The runs of regionRuns' places that the join reader does not read where the name stands (FIX-292 round 3): all of
     * them but those its writes, and a plain copy's, hold at their own level as plain operands (hiddenSpans).
     */
    const hiddenMemo = new Map<string, readonly string[] | null>();
    const hiddenRuns = (word: string): readonly string[] | undefined => {
      const known = hiddenMemo.get(word);
      if (known !== undefined) return known ?? undefined;
      const closure = closureOf(word);
      const runs = closure === undefined ? undefined : unionRuns(closure.names.map((name) => directRuns(name, closure.plain.has(name))));
      hiddenMemo.set(word, runs ?? null);
      return runs;
    };
    /** The literals among regionRuns' places (reachedPieces), each name's read once; undefined past the bounds. */
    const directPiecesMemo = new Map<string, readonly SpelledName[] | null>();
    const regionPieces = (word: string): readonly SpelledName[] | undefined => {
      const closure = closureOf(word);
      if (closure === undefined) return undefined;
      const out: SpelledName[] = [];
      for (const name of closure.names) {
        let pieces = directPiecesMemo.get(name);
        if (pieces === undefined) {
          const direct = directOf(name);
          pieces = (direct === null ? undefined : rangePieces([...direct.ranges, ...direct.writes])) ?? null;
          directPiecesMemo.set(name, pieces);
        }
        if (pieces === null) return undefined;
        out.push(...pieces);
        if (out.length > MAX_REACHED_PIECES) return undefined;
      }
      return out;
    };
    /** Whether a literal with a letter or a digit is among regionRuns' places; undefined past the bounds. */
    const regionTelling = (word: string): boolean | undefined => {
      const closure = closureOf(word);
      if (closure === undefined) return undefined;
      for (const name of closure.names) {
        const one = directTelling(name);
        if (one === undefined || one) return one;
      }
      return false;
    };
    /**
     * The parts of a value's range whose literals the join reader does not read (FIX-292 round 3): a call's arguments, a
     * list's or an object's inside, a group a member or a method is read off, and a literal one is read off.
     */
    const hiddenSpans = (start: number, end: number): Array<[number, number]> => {
      const out: Array<[number, number]> = [];
      for (let i = start; i < end; i++) {
        const c = m[i]!;
        const literal = literalAt.get(i);
        if (literal !== undefined) {
          const after = skip(literal);
          if ((m[after] === "." && m[after + 1] !== ".") || m[after] === "[") out.push([i, literal]);
          i = literal - 1;
          continue;
        }
        if ((c === "(" || c === "[" || c === "{") && closeOf[i]! > i) {
          const close = closeOf[i]!;
          const head = back(i - 1);
          const after = skip(close + 1);
          const group = c === "(" && !(WORDISH.test(m[head] ?? "") || m[head] === ")" || m[head] === "]");
          if (!group || (m[after] === "." && m[after + 1] !== ".") || m[after] === "[") out.push([i + 1, close]);
          i = close;
        }
      }
      return out;
    };
    /**
     * What the script's own text may give a value in a range the join reader reads with a part it cannot read (FIX-292
     * round 3, the scan's default, as the walk's tell reads such a part): the runs of a switch method's name of the
     * literals the join reader does not read there (hiddenSpans), of the places a name the value reads may get its
     * value from (hiddenPieces), and of the bodies of the script's own functions the range runs or hands on, with what
     * a decoder or a character-code call in such a body gives (the folds at those offsets, by `folded`). Undefined past
     * the reader's bounds (fail closed).
     */
    let reachedWork = 0;
    const reached = (start: number, end: number, folded: (ranges: ReadonlyArray<readonly [number, number]>) => SpelledName[]): SpelledName[] | undefined => {
      reachedWork += end - start;
      if (reachedWork > MAX_REACHED_WORK) return undefined;
      const ranges = hiddenSpans(start, end);
      const runSets: Array<readonly string[] | undefined> = [];
      const bodies: Array<[number, number]> = [];
      for (const match of m.slice(start, end).matchAll(/(?<![\w$.])(?<!\.\s*)([A-Za-z_$][\w$]*)/g)) {
        const k = start + match.index;
        const name = match[1]!;
        if (!valuePiece(k)) continue;
        const after = skip(k + name.length);
        const own = bodiesNamed(name);
        if (own.length > 0) bodies.push(...own);
        if (m[after] === "(" || /^\.\s*(?:call|apply|bind)\s*\(/.test(m.slice(after, after + 16))) continue;
        if (OWN_WORDS.has(name) && name !== "this" && name !== "arguments") continue;
        if (!declaredName(name) && name !== "this" && name !== "arguments") continue;
        runSets.push(hiddenRuns(name));
      }
      // A method the range runs that the script writes (`new F().name()`): its body.
      for (const match of m.slice(start, end).matchAll(/\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) bodies.push(...bodiesNamed(match[1]!));
      const inside = rangePieces([...ranges, ...bodies]);
      const runs = unionRuns([...runSets, inside === undefined ? undefined : switchRuns(inside)]);
      if (runs === undefined) return undefined;
      return [...runs.map(textName), ...folded(bodies)];
    };
    /** The runs of a switch method's name the literals in `ranges` that may be part of a value hold (valuePiece); undefined past the bounds. */
    const rangeRuns = (ranges: ReadonlyArray<readonly [number, number]>): readonly string[] | undefined => {
      const pieces = rangePieces(ranges);
      return pieces === undefined ? undefined : switchRuns(pieces);
    };
    /** The literals in `ranges` that may be part of a value (valuePiece), each a known text; undefined past the bounds. */
    const rangePieces = (ranges: ReadonlyArray<readonly [number, number]>): SpelledName[] | undefined => {
      literalPieces ??= [
        ...strings.filter((literal) => literal.value !== "").map((literal): [number, string] => [literal.start, literal.value]),
        ...templates.flatMap((template) => template.quasis.filter((quasi) => quasi !== "").map((quasi): [number, string] => [template.start, quasi])),
      ].sort((a, b) => a[0] - b[0]);
      const texts: SpelledName[] = [];
      let steps = 0;
      for (const [s, e] of ranges)
        for (let i = firstAt(literalPieces, s); i < literalPieces.length && literalPieces[i]![0] < e; i++) {
          if (++steps > MAX_OWN_WORK) return undefined;
          if (valuePiece(literalPieces[i]![0])) texts.push(textName(literalPieces[i]![1]));
        }
      return texts;
    };
    return {
      own,
      read,
      regionRuns,
      rangeRuns,
      regionTelling,
      regionPieces,
      rangePieces,
      reached,
      iterated: new Set([...iterated, ...params.keys()]),
      sources,
      valueEnd,
    };
  };

  // The calls, found in one pass; their inputs read by the join reader together.
  const calls: Array<{ fn: string; open: number; start: number; end: number; root?: string }> = [];
  /** A mapping by a decoder (`parts.map(gs.base64Decode)`): the map's `(`, the receiver's start and the dot before `map`. */
  const mappings: Array<{ open: number; start: number; dot: number }> = [];
  /** A call of `fn` after its name or its bracket, which ends at `nameEnd`, whose chain starts at `from`; else the name is unread. */
  const called = (fn: string, nameEnd: number, from: number, root?: string): void => {
    const next = skip(nameEnd);
    if (m[next] !== "(") {
      unread = true;
      const open = back(from - 1);
      const method = m[open] === "(" && m[next] === ")" ? wordEndingAt(back(open - 1)) : undefined;
      const dot = method && (method[0] === "map" || method[0] === "flatMap") ? back(method[1] - 1) : -1;
      const start = dot >= 0 && m[dot] === "." ? chainStart(dot) : undefined;
      if (start !== undefined) mappings.push({ open, start, dot });
      return;
    }
    calls.push({ fn, open: next, start: from, end: closeOf[next]! < 0 ? n : closeOf[next]! + 1, ...(root !== undefined ? { root } : {}) });
  };
  /** The receiver a member's dot or bracket at `k` is read off: its words and the first one's offset; undefined for any other. */
  const receiver = (k: number): { words: string[]; start: number } | undefined => {
    const words: string[] = [];
    let start = -1;
    for (let end = back(k - 1), steps = 0; steps < 4; steps++) {
      const word = wordEndingAt(end);
      if (!word) return undefined;
      words.unshift(word[0]);
      start = word[1];
      const dot = back(start - 1);
      if (m[dot] !== "." || m[dot - 1] === ".") return { words, start };
      end = back(dot - 1);
    }
    return undefined;
  };
  /** Whether a receiver's words are `owner`'s, also through the global object; or the global object's. */
  const isOf = (words: string[], owner: string): boolean =>
    (words.length === 1 && words[0] === owner) || (words.length === 2 && GLOBAL_WORDS.has(words[0]!) && words[1] === owner);
  const isGlobal = (words: string[]): boolean => words.length === 1 && GLOBAL_WORDS.has(words[0]!);
  /** A function's name the code writes at `k`, by its name or (`bracket`) in a bracket that closes at `nameEnd`. */
  const mention = (fn: string, k: number, nameEnd: number, bracket: number | undefined): void => {
    const before = back((bracket ?? k) - 1);
    const member = bracket !== undefined || m[before] === ".";
    if (!member) {
      // A key (`{ unescape: … }`), `typeof`'s operand, or the script's own function or variable of that name.
      if ((m[before] === "{" || m[before] === ",") && m[skip(nameEnd)] === ":") return;
      if (wordEndingAt(before)?.[0] === "typeof" || declaredName(fn)) return;
      if (Object.hasOwn(GLOBAL_DECODERS, fn)) called(fn, nameEnd, k);
      else if (Object.hasOwn(CHAR_CODE_FUNCTIONS, fn)) unread = true;
      return;
    }
    const owner = receiver(bracket ?? before);
    if (fn === "parse") {
      if (owner && isOf(owner.words, "JSON")) called(fn, nameEnd, owner.start);
      return;
    }
    if (Object.hasOwn(METHOD_DECODERS, fn)) {
      // Any receiver, a call's or a `new` object's too (`new GlideEncrypter().decrypt(…)`), keyed at its chain's start.
      const start = owner?.start ?? chainStart(bracket ?? before);
      if (start !== undefined) called(fn, nameEnd, start, owner?.words.length === 1 && declaredName(owner.words[0]!) ? owner.words[0] : undefined);
      else unread = true;
      return;
    }
    if (owner && (Object.hasOwn(CHAR_CODE_FUNCTIONS, fn) ? isOf(owner.words, "String") : isGlobal(owner.words))) called(fn, nameEnd, owner.start);
    else unread = true;
  };
  for (const match of m.matchAll(FOLD_NAME)) mention(match[1]!, match.index, match.index + match[0].length, undefined);
  for (const literal of strings) {
    const fn = literal.value;
    if (!Object.hasOwn(CHAR_CODE_FUNCTIONS, fn) && !Object.hasOwn(GLOBAL_DECODERS, fn) && !Object.hasOwn(METHOD_DECODERS, fn)) continue;
    const bracket = back(literal.start - 1);
    const close = skip(literal.end);
    if (m[bracket] === "[" && m[close] === "]") mention(fn, literal.start, close + 1, bracket);
    // The name kept as a string, which a member by a computed name may read.
    else unread = true;
  }
  // String's member by a name the scan cannot read.
  for (const match of m.matchAll(/(?<![\w$.])String\s*\[/g)) {
    const first = skip(match.index + match[0].length);
    const literal = stringAt.get(first);
    if (!literal || m[skip(literal.end)] !== "]") unread = true;
  }

  // Each decoder's input: its candidates, read by the join reader in one pass.
  const inputs = new Map<{ fn: string; open: number }, Array<[number, number]>>();
  const starts: number[] = [];
  for (const call of calls) {
    if (Object.hasOwn(CHAR_CODE_FUNCTIONS, call.fn)) continue;
    const args = argumentsAt(call.open);
    if (args === undefined || args.length === 0) continue;
    const list: Array<[number, number]> = [];
    candidates(args[0]![0], args[0]![1], list);
    inputs.set(call, list);
    for (const [s] of list) starts.push(s);
  }
  const spelled = new Map<number, SpelledName>();
  if (starts.length > 0) scannedNames(masked, starts).forEach((name, i) => spelled.set(starts[i]!, name));
  /** A candidate of an input: a literal, a text the join reader spells whole, a run-time read, or a mark. */
  const inputAt = ([s, e]: [number, number]): SpelledName => {
    const literal = stringAt.get(s) ?? templateAt.get(s);
    if (literal !== undefined && literal.end === e) return textName("value" in literal ? literal.value : literal.quasis[0]!);
    const name = spelled.get(s) ?? UNKNOWN_NAME;
    const texts = textsOf(name);
    if (texts !== undefined) return texts.length === 1 ? textName(texts[0]!) : { kind: "choice", of: texts.map(textName) };
    if (runtimeText(s, e)) return UNKNOWN_NAME;
    if (ownRange(s, e)) return MARK_TEXT;
    // The script's own text and a part the scan does not know (FIX-292 round 3, the lead's call of 05:02, 2026-12-18):
    // the known parts where the join reader reads them, each alternative decoded apart (decodedInput); where the script's
    // own text may reach a part it reads as unknown (reachedPieces), foldCall keeps the runs the texts those literals may
    // make give decoded (the lead's call on decodings: the straddle's X), and past the reader's bounds, or more literals
    // than ownCombos joins, the decoding is the script's own text (fail closed).
    const known = holdsText(name) ? name : MARK_UNKNOWN;
    const pieces = reachedPieces(s, e);
    if (pieces === undefined) return choiceOf([known, MARK_TEXT]);
    if (!pieces.some(telling)) return known;
    return ownCombos(pieces) === undefined ? choiceOf([known, MARK_TEXT]) : known;
  };
  /** A literal with a letter or a digit, which may be the script's own part of a value (reachedPieces). */
  const telling = (piece: SpelledName): boolean => piece.kind === "text" && /[A-Za-z0-9]/.test(piece.text);
  /**
   * The texts the script's own literals that reach a value through parts the join reader does not read may make (the
   * lead's call on decodings): each sequence of them, any of them any number of times, no longer than there are of
   * them, where at most MAX_OWN_COMBO_PIECES do (the scan does not read how its own code joins them); undefined past it,
   * the script's own text it cannot spell (fail closed).
   */
  const ownCombos = (pieces: readonly SpelledName[]): string[] | undefined => {
    const texts = [...new Set(pieces.filter(telling).map((piece) => (piece as { text: string }).text))];
    if (texts.length > MAX_OWN_COMBO_PIECES) return undefined;
    const out: string[] = [];
    let level = [""];
    for (let length = 1; length <= texts.length; length++) {
      level = level.flatMap((before) => texts.map((text) => before + text));
      out.push(...level);
    }
    return out;
  };
  /**
   * The script's own literals that may reach a part of the value in a range the join reader reads as unknown (FIX-292
   * round 3): a literal inside a call's arguments, a list or an object there that may be part of a value (valuePiece),
   * or one of the places a name there may get its value from (regionPieces); a literal at the range's own level is a
   * part the join reader reads. Undefined past the reader's bounds (MAX_REACHED_PIECES too).
   */
  const reachedPieces = (start: number, end: number): SpelledName[] | undefined => {
    const reader = (ownReader ??= buildOwnReader());
    const [s, e] = inner(start, end);
    const out: SpelledName[] = [];
    const nested = bracketsIn(start, end);
    if (nested.length > 0) {
      const pieces = reader.rangePieces(nested);
      if (pieces === undefined) return undefined;
      out.push(...pieces);
    }
    for (const match of m.slice(s, e).matchAll(FREE_NAME)) {
      const word = match[0].replace(/^[^A-Za-z_$]+/, "");
      if (OWN_WORDS.has(word) && word !== "this" && word !== "arguments") continue;
      if (!declaredName(word) && word !== "this" && word !== "arguments") continue;
      const pieces = reader.regionPieces(word);
      if (pieces === undefined) return undefined;
      out.push(...pieces);
      if (out.length > MAX_REACHED_PIECES) return undefined;
    }
    return out;
  };
  const choiceOf = (of: SpelledName[]): SpelledName => (of.length === 1 ? of[0]! : { kind: "choice", of });
  /**
   * A JSON copy's input (round 8): `JSON.stringify(x)`, or a variable every write of which is one. The copy holds what x
   * holds, which the container x is, or the call that builds it, reads where it stands (JSON_PART).
   */
  const jsonCopy = (s: number, e: number): boolean => {
    const text = m.slice(s, e).trim();
    if (/^JSON\s*\.\s*stringify\s*\(/.test(text)) return true;
    if (!/^[A-Za-z_$][\w$]*$/.test(text) || !declaredName(text)) return false;
    const values = context.assigned?.(text);
    return values !== undefined && values.length > 0 && values.every((value) => /^\s*JSON\s*\.\s*stringify\s*\(/.test(value));
  };
  const foldCall = (call: (typeof calls)[number]): void => {
    let name: SpelledName;
    const codes = CHAR_CODE_FUNCTIONS[call.fn];
    const args = argumentsAt(call.open);
    if (args === undefined) name = MARK_UNKNOWN;
    else if (codes) {
      if (args.some(([s]) => m.startsWith("...", skip(s)))) name = MARK_UNKNOWN;
      else {
        const values = args.map(numberAt);
        if (values.every((v) => v !== undefined)) {
          try {
            name = textName(codes(...(values as number[])));
          } catch {
            name = UNKNOWN_NAME;
          }
        } else if (args.every(([s, e], i) => values[i] !== undefined || runtimeText(s, e))) name = UNKNOWN_NAME;
        else {
          // Each code a number, or one of the numbers of a list the script writes, which a loop or a callback reads one
          // at a time (`for (var c of [115, 101]) s += String.fromCharCode(c)`): each code's characters, joined, as the
          // walk reads them (review round 8). Else the script's own codes, too few to spell a never-list method alone,
          // are an ordinary unknown in the container form only where the call stands alone (containerNames).
          const choices = args.map(([s, e], i) => (values[i] !== undefined ? [values[i]!] : listedCodes(s, e)));
          const own = args.every(([s, e], i) => values[i] !== undefined || ownRange(s, e));
          if (choices.every((one) => one !== undefined)) {
            const parts = choices.map((one) => {
              const chars = new Set<string>();
              for (const code of one!) {
                try {
                  chars.add(codes(code));
                } catch {
                  // A code the call throws on gives no character.
                }
              }
              return choiceOf([...chars].map(textName));
            });
            name = parts.length === 1 ? parts[0]! : { kind: "join", parts };
          } else if (own) name = args.length < SHORTEST_SWITCH ? MARK_SHORT : MARK_TEXT;
          else {
            // The script's own codes beside a value read at run time (the lead's call on decodings): the runs of a switch
            // method's name its known codes spell together, open where another code stands beside them (the straddle's X).
            const segments: SpelledName[] = [];
            let known: number[] = [];
            const spell = (): void => {
              try {
                if (known.length > 0) segments.push(textName(codes(...known)));
              } catch {
                // Codes the call throws on give no characters.
              }
              known = [];
            };
            for (const value of values) {
              if (value !== undefined) known.push(value);
              else {
                spell();
                segments.push(DECODED_OPEN);
              }
            }
            spell();
            const runs = letterRuns({ kind: "join", parts: segments }, "none", DECODED_OPEN, wholeSwitch);
            name = runs === undefined ? choiceOf([MARK_UNKNOWN, MARK_TEXT]) : choiceOf([MARK_UNKNOWN, ...runs]);
          }
        }
      }
    } else if (args.length === 0) name = textName("undefined");
    else if (call.fn === "parse" && jsonCopy(args[0]![0], args[0]![1])) name = JSON_PART;
    else {
      const decoding = call.fn === "parse" ? jsonStrings : (GLOBAL_DECODERS[call.fn] ?? METHOD_DECODERS[call.fn]);
      const input = choiceOf((inputs.get(call) ?? []).map(inputAt));
      name = decodedInput(decoding, input);
      // A decoding that keeps a text's letters (a URL's, HTML's, JSON's) of a value read at run time keeps the script's
      // own runs of a switch method's name beside it (FIX-292, review round 1's finding 6, as the walk's keptLetters):
      // the literals the join reader reads decoded where they stand, each run open only where a part beside it may
      // stand (letterRuns); the literals inside a part it does not read (a call's arguments, a list) with any text
      // around them.
      const escapes = Object.hasOwn(LETTER_DECODINGS, call.fn) ? LETTER_DECODINGS[call.fn] : undefined;
      if (escapes !== undefined && !ownText(input)) {
        const loose: Array<[number, number]> = [];
        for (const [s, e] of inputs.get(call) ?? []) {
          const read = stringAt.get(s) ?? templateAt.get(s);
          if ((read !== undefined && read.end === e) || holdsText(spelled.get(s) ?? UNKNOWN_NAME)) loose.push(...bracketsIn(s, e));
          else loose.push([s, e]);
        }
        const precise = inProgress(input) ? undefined : letterRuns(input, escapes, DECODED_OPEN, wholeSwitch);
        const runs = (ownReader ??= buildOwnReader()).rangeRuns(loose);
        name =
          precise === undefined || runs === undefined
            ? choiceOf([name, UNREAD_NAME])
            : choiceOf([name, ...precise, ...runs.map((run): SpelledName => ({ kind: "join", parts: [UNKNOWN_NAME, textName(run), UNKNOWN_NAME] }))]);
      } else if (escapes === undefined && decoding !== undefined && !ownText(input) && !inProgress(input)) {
        // A decoder by groups (base64): the runs of a switch method's name the script's own known texts make decoded
        // where they stand, open beside a value read at run time (the straddle's X, the lead's call on decodings), a
        // whole name among them never-blocked (as the walk reads it).
        const runs = decodedRuns(input, groupTexts(decoding), DECODED_OPEN, wholeSwitch);
        if (runs === undefined) name = choiceOf([name, MARK_TEXT]);
        else if (runs.length > 0) name = choiceOf([name, ...runs]);
      }
      // A decoding the script's own literals reach through a part the join reader does not read (the lead's call on
      // decodings): the runs the texts they may make give decoded, open on both sides (inputAt fails closed where they
      // may make more than ownCombos reads).
      if (decoding !== undefined) {
        const combos = (inputs.get(call) ?? []).flatMap(([s, e]) => ownCombos(reachedPieces(s, e) ?? []) ?? []).map(textName);
        if (combos.length > 0) {
          const reached: SpelledName = { kind: "join", parts: [DECODED_OPEN, choiceOf(combos), DECODED_OPEN] };
          const runs =
            escapes !== undefined
              ? letterRuns(reached, escapes, DECODED_OPEN, wholeSwitch)
              : decodedRuns(reached, groupTexts(decoding), DECODED_OPEN, wholeSwitch);
          if (runs === undefined) name = choiceOf([name, MARK_TEXT]);
          else if (runs.length > 0) name = choiceOf([name, ...runs]);
        }
      }
    }
    at.set(call.start, { name, end: call.end });
  };
  // A document's parses first: a read of it is what they give (FIX-152 round 4).
  for (const call of calls) if (call.fn === "parseXML") foldCall(call);
  for (const parse of calls) {
    const fold = parse.fn === "parseXML" && parse.root !== undefined ? at.get(parse.start)?.name : undefined;
    if (fold === undefined) continue;
    const known = docMarks.get(parse.root!);
    docMarks.set(parse.root!, known === undefined ? fold : choiceOf([known, fold]));
  }
  for (const call of calls) if (call.fn !== "parseXML") foldCall(call);
  // A mapping by a decoder is the decoding of its receiver's elements: the script's own text where they are.
  for (const { open, start, dot } of mappings) {
    const close = closeOf[open]!;
    if (close < 0 || at.has(start)) continue;
    const name = runtimeText(start, dot) ? UNKNOWN_NAME : ownRange(start, dot) ? MARK_TEXT : MARK_UNKNOWN;
    at.set(start, { name, end: close + 1 });
  }
  // A read of such a document, and the document itself: what its parses give.
  if (docMarks.size > 0)
    for (const match of m.matchAll(ROOT_WORD)) {
      const marks = docMarks.get(match[0]);
      const k = match.index;
      if (marks === undefined || at.has(k)) continue;
      let j = k + match[0].length;
      for (let links = 0; links < 64; links++) {
        const next = skip(j);
        if (m[next] === "." && m[next + 1] !== ".") {
          const member = /^[A-Za-z_$][\w$]*/.exec(m.slice(skip(next + 1), skip(next + 1) + MAX_KEY));
          if (!member) break;
          j = skip(next + 1) + member[0].length;
        } else if ((m[next] === "(" || m[next] === "[") && closeOf[next]! >= 0) j = closeOf[next]! + 1;
        else break;
      }
      const after = skip(j);
      if (m[after] === "=" && m[after + 1] !== "=" && m[after + 1] !== ">") continue;
      at.set(k, { name: marks, end: j });
    }
  // `String(x)` of a decoding is that decoding.
  for (const match of m.matchAll(STRING_CALL)) {
    const open = match.index + match[0].length - 1;
    const close = closeOf[open]!;
    if (close < 0 || at.has(match.index)) continue;
    const [s, e] = inner(open + 1, close);
    const fold = at.get(s);
    if (fold && fold.end === e) at.set(match.index, { name: fold.name, end: close + 1 });
  }
  // The one reader's operands (review round 6): a chain of members and calls, or a name a loop or a parameter list writes.
  const literalEndAt = new Map([...strings, ...templates].map((literal) => [literal.start, literal.end]));
  const chainEnd = (k: number): { end: number; links: number } | undefined => {
    let end: number;
    const literal = literalEndAt.get(k);
    const regex = regexAt.get(k);
    if (literal !== undefined) end = literal;
    // A pattern's literal and its flags (round 8).
    else if (regex !== undefined) end = regex.end + /^[A-Za-z]*/.exec(m.slice(regex.end, regex.end + 16))![0].length;
    else if (m[k] === "(" || m[k] === "[") {
      if (closeOf[k]! < 0) return undefined;
      end = closeOf[k]! + 1;
    } else {
      const word = /^[A-Za-z_$][\w$]*/.exec(m.slice(k, k + MAX_KEY))?.[0];
      // A `new` of a name and its arguments (round 8): the chain goes on from them.
      const made = word === "new" ? /^new\s+([A-Za-z_$][\w$]*)\s*/.exec(m.slice(k, k + MAX_KEY)) : null;
      if (made && m[k + made[0].length] === "(" && closeOf[k + made[0].length]! >= 0) end = closeOf[k + made[0].length]! + 1;
      else if (word === undefined || PRIMARY_KEYWORDS.has(word)) return undefined;
      else end = k + word.length;
    }
    let links = 0;
    for (; links < 64; links++) {
      const next = skip(end);
      // A tagged template (`String.raw\`…\``): the tag's call (round 8).
      const tagged = m[next] === "`" ? literalEndAt.get(next) : undefined;
      if (tagged !== undefined) {
        end = tagged;
        continue;
      }
      const dot = m[next] === "." && m[next + 1] !== "." ? next + 1 : m[next] === "?" && m[next + 1] === "." && !/\d/.test(m[next + 2] ?? "") ? next + 2 : -1;
      if (dot >= 0 && m[skip(dot)] !== "(" && m[skip(dot)] !== "[") {
        const name = /^[A-Za-z_$][\w$]*/.exec(m.slice(skip(dot), skip(dot) + MAX_KEY));
        if (!name) break;
        end = skip(dot) + name[0].length;
      } else {
        const open = dot >= 0 ? skip(dot) : next;
        if ((m[open] !== "[" && m[open] !== "(") || closeOf[open]! < 0) break;
        end = closeOf[open]! + 1;
      }
    }
    return links === 64 ? undefined : { end, links };
  };
  /**
   * What the script gives a generator's `next` (or Rhino's `send`), script-wide as the scan reads names: each call's
   * argument, `undefined`, and a value the scan cannot tell (code it does not follow may drive the generator). Read
   * once; a yield's value inside such an argument is unread (fail closed).
   */
  let yieldName: SpelledName | undefined;
  let readingYields = false;
  const nextName = (): SpelledName => {
    if (readingYields) return UNREAD_NAME;
    readingYields = true;
    try {
      const starts: number[] = [];
      for (const match of m.matchAll(DRIVE_CALL)) {
        const first = skip(match.index + match[0].length);
        if (m[first] !== ")") starts.push(first);
      }
      return choiceOf([UNDEFINED_TEXT, UNKNOWN_NAME, ...scannedNames(masked, starts, (at) => operand(at))]);
    } finally {
      readingYields = false;
    }
  };
  /** The text the operands read, in all: past OPERAND_WORK times the text, an operand is unread (fail closed, linear). */
  let operandWork = 0;
  const operand = (k: number): { name: SpelledName; end: number } | undefined => {
    const fold = at.get(k);
    if (fold) return fold;
    // A `yield`'s value is what the code that drives the generator gives its `next` (review round 9), as the walk's
    // yieldValue reads it.
    if (m.startsWith("yield", k) && !WORDISH.test(m[k + 5] ?? "")) {
      const end = (ownReader ??= buildOwnReader()).valueEnd(k);
      return { name: (yieldName ??= nextName()), end: end ?? k + 5 };
    }
    const chain = chainEnd(k);
    if (!chain) return undefined;
    // Chains inside one another's arguments each read to their end (round 8's built values): a bound keeps it linear.
    operandWork += chain.end - k;
    if (operandWork > OPERAND_WORK * m.length + MAX_OWN_WORK) return { name: UNREAD_NAME, end: chain.end };
    const reader = (ownReader ??= buildOwnReader());
    if (chain.links === 0) {
      const word = /^[A-Za-z_$][\w$]*/.exec(m.slice(k, k + MAX_KEY))?.[0];
      // A literal's word: its text (round 8), `null`'s and `undefined`'s as a join of text reads them.
      if (word !== undefined && Object.hasOwn(KEYWORD_TEXTS, word)) return { name: KEYWORD_TEXTS[word]!, end: chain.end };
      if (word === undefined || (!reader.iterated.has(word) && word !== "new")) {
        // The join reader reads the name by its values where it stands; the text test reads too what the script's own
        // text may give it where it is no text of the script's own, or one the scan cannot spell (round 2b).
        if (word !== undefined && word !== "new") spellName(word, k, chain.end);
        return undefined;
      }
    }
    const folded = foldChain(k, chain.end) ?? numberInBase(k, chain.end);
    if (folded) return { name: folded, end: chain.end };
    const read = reader.read(k, chain.end);
    // Past a bound of the reader the operand is unread (fail closed), as the walk's reader reads a value past its own.
    if (read.bounded) return { name: UNREAD_NAME, end: chain.end };
    if (!read.own) {
      // A value read at run time as a whole (a platform object's read, a run's parameter): no text of the script's.
      if (runtimeText(k, chain.end)) return { name: RUNTIME_NAME, end: chain.end };
      // A list's elements as the walk reads them, and the script's own text where it may come from besides (mixedOperand).
      // A list the scan reads the elements of, but not every fill of: a value read at run time besides.
      const list = runtimeList(k, chain);
      const mixed = keptCall(k, chain.end) ?? mixedOperand(k, chain.end);
      const listed = list && { name: choiceOf([list.name, UNKNOWN_NAME]), end: list.end };
      return listed && mixed ? { name: choiceOf([listed.name, mixed.name]), end: chain.end } : (listed ?? mixed);
    }
    if (read.joinable) {
      const pieces = [...read.pieces].map(textName);
      // A member's or a call's value of the script's own literals, any number of them in any order (a member the script
      // appends to, round 3): the text test reads them so too, as the container form does.
      if (chain.links > 0 && pieces.length > 1) appendSpelling(spellings, repeated(choiceOf(pieces)));
      return { name: pieces.length === 0 ? textName("") : repeated(choiceOf(pieces)), end: chain.end };
    }
    // The script's own text the scan does not spell is any text (the lead's ruling (A), round 8), but a number, a truth
    // or a JSON text, which no name is, and what methods that make no character their inputs do not hold make: any text
    // of those characters, and of a number's and a truth's texts where a method gives one (a number spells its digits
    // only in the container form, as the walk's reads it).
    const chars = read.preserving ? characterBound([...read.pieces].map(textName)) : undefined;
    const bound = chars !== undefined && read.valued ? repeated(choiceOf([chars, NUMBER_TEXT, BOOLEAN_TEXT])) : chars;
    spellRuns([...read.pieces].map(textName));
    return { name: chainResult(k, chain.end) ?? bound ?? UNREAD_NAME, end: chain.end };
  };
  /**
   * The text test's reading of the script's own text the scan cannot spell, or of a value it reads as no text of the
   * script's own that the script's own text may reach (FIX-292 round 2b, the lead's call of 05:02, 2026-12-18): the runs
   * of a switch method's name the script's literals hold there, any number of them in any order, so that the script's
   * own text that alone spells a whole name is refused as the never list; a name whole only with a run-time part is not.
   */
  const spellRuns = (pieces: readonly SpelledName[]): void => {
    if (pieces.length === 0 || spellings.length > MAX_PIECES) return;
    const runs = switchRuns(pieces);
    if (runs === undefined) appendSpelling(spellings, UNREAD_NAME);
    else if (runs.length > 0) appendSpelling(spellings, repeated(choiceOf(runs.map(textName))));
  };
  /** A name the join reader reads by its values (operand): its spelling for the text test (spellRuns), read once a name. */
  const spelledNames = new Set<string>();
  const spellName = (word: string, k: number, end: number): void => {
    if (spelledNames.has(word) || OWN_WORDS.has(word)) return;
    spelledNames.add(word);
    const reader = (ownReader ??= buildOwnReader());
    const read = reader.read(k, end);
    if (read.bounded) return appendSpelling(spellings, UNREAD_NAME);
    if (!read.own) {
      const runs = reader.regionRuns(word);
      if (runs === undefined) appendSpelling(spellings, UNREAD_NAME);
      else if (runs.length > 0) appendSpelling(spellings, repeated(choiceOf(runs.map(textName))));
    } else if (!read.joinable) spellRuns([...read.pieces].map(textName));
  };
  /**
   * A value the scan reads as no text of the script's own, where the script's own text may reach it too (FIX-292, the
   * lead's call of 05:02, 2026-12-18): a value read at run time, or any of the runs of a switch method's name the
   * script's own text holds where it may come from (regionRuns), any number of them in any order. So the script's own
   * text there keeps its form: the straddle's X where a run lies in a name beside a run-time part, never-blocked where
   * the runs alone spell one. Past the reader's bounds, any text (fail closed); undefined where no such run reaches it.
   */
  /**
   * The language's function that keeps its argument's letters (an encoding, a URL's or JSON's, a conversion to text) on
   * a value the scan reads as a run-time one (FIX-292, review round 1's finding 6): the runs of a switch method's name
   * its argument's own text holds, each with any text around it (kept on the walk), so the whole-name form and the
   * straddle keep through it; a conversion to text, its argument as it is. Undefined for any other value.
   */
  const keptCall = (k: number, end: number): { name: SpelledName; end: number } | undefined => {
    // A text's `concat` by `.call` (`String.prototype.concat.call(a, b)`): the join of its receiver and arguments.
    const concat = CONCAT_CALL.exec(m.slice(k, k + 48));
    if (concat) {
      const open = k + concat[0].length - 1;
      const given = argumentsAt(open);
      if (!given || given.length === 0 || skip(closeOf[open]! + 1) < end) return undefined;
      const parts = scannedNames(
        masked,
        given.map(([s]) => skip(s)),
        (at) => operand(at),
      );
      return parts.length === given.length ? { name: { kind: "join", parts }, end } : undefined;
    }
    const call = KEEPING_CALL.exec(m.slice(k, k + 32));
    if (!call) return undefined;
    const open = k + call[0].length - 1;
    const first = argumentsAt(open)?.[0];
    if (first === undefined || closeOf[open]! + 1 !== skip(closeOf[open]! + 1) || skip(closeOf[open]! + 1) < end) return undefined;
    const [reading] = scannedNames(masked, [skip(first[0])], (at) => operand(at));
    if (reading === undefined) return undefined;
    if (call[1] === "String") return { name: reading, end };
    const runs = switchRuns([reading]);
    if (runs === undefined) return { name: choiceOf([UNKNOWN_NAME, UNREAD_NAME]), end };
    return { name: choiceOf([UNKNOWN_NAME, ...runs.map((run): SpelledName => ({ kind: "join", parts: [UNKNOWN_NAME, textName(run), UNKNOWN_NAME] }))]), end };
  };
  const mixedOperand = (k: number, end: number): { name: SpelledName; end: number } | undefined => {
    const root = /^[A-Za-z_$][\w$]*/.exec(m.slice(k, k + MAX_KEY))?.[0];
    if (root === undefined || root === "new") return undefined;
    // Where it may come from, and what its own expression holds: its arguments, its callbacks' returns, the bodies of
    // the script's own function it calls.
    const named = ownReader!.regionRuns(root);
    // The script's own function the chain runs, directly or by `.call`, `.apply` or `bind` (round 3): its body.
    const after = skip(k + root.length);
    const runs = m[after] === "(" || /^\.\s*(?:call|apply|bind)\s*\(/.test(m.slice(after, after + 16));
    const called = runs ? bodiesNamed(root) : [];
    const held = ownReader!.rangeRuns([[k, end], ...called]);
    if (named === undefined || held === undefined) return { name: choiceOf([UNKNOWN_NAME, UNREAD_NAME]), end };
    const kept = [...new Set([...named, ...held])];
    // What a decoder or a character-code call in that body gives may be its value too (round 3): the script's own text
    // the scan cannot fold there is any text.
    const folded = foldsIn(called);
    if (kept.length === 0 && folded.length === 0) return undefined;
    const own = repeated(choiceOf([...kept.map(textName), ...folded]));
    appendSpelling(spellings, own);
    return { name: choiceOf([UNKNOWN_NAME, repeated(choiceOf([UNKNOWN_NAME, ...kept.map(textName), ...folded]))]), end };
  };
  let foldRangeWork = 0;
  /** The folds (a decoder's, a character-code call's) whose calls start in `ranges` and spell more than a value read at run time. */
  const foldsIn = (ranges: ReadonlyArray<readonly [number, number]>): SpelledName[] => {
    const out = new Set<SpelledName>();
    for (const [start, end] of ranges) {
      // Charge overlapping intervals together, including empty ones.
      foldRangeWork += 1 + Math.max(0, end - start);
      if (foldRangeWork > OPERAND_WORK * m.length + MAX_OWN_WORK) return [UNREAD_NAME];
      for (let offset = start; offset < end; offset++) {
        const fold = at.get(offset);
        if (fold && !allUnknown(fold.name)) out.add(fold.name);
      }
    }
    return [...out];
  };
  /**
   * What a list that holds a value read at run time gives where the walk reads it (round 8, the lead's ruling on the
   * straddle): a loop's variable or a callback's element is any of the list's elements, a join, a sum or a `reduce` of
   * it any number of them, each read by the join reader, so that a run-time part joined with the script's literal keeps
   * its place for the container form (no text of the script's to the text test). Undefined for any other value.
   */
  const runtimeList = (k: number, chain: { end: number; links: number }): { name: SpelledName; end: number } | undefined => {
    if (chain.links === 0) {
      const word = /^[A-Za-z_$][\w$]*/.exec(m.slice(k, k + MAX_KEY))![0];
      // A name's elements, read once a name (a callback's parameter many lists give stands in many places).
      let known = listedNames.get(word);
      if (known === undefined) {
        const sources = ownReader!.sources(word);
        const names = sources?.map(([s, e]) => elementsAt(s, e));
        known = names && names.every((name) => name !== undefined) ? choiceOf(names as SpelledName[]) : null;
        listedNames.set(word, known);
      }
      return known === null ? undefined : { name: known, end: chain.end };
    }
    let dot = -1;
    let method = "";
    for (let i = k, depth = 0; i < chain.end; i++) {
      const c = m[i]!;
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
      else if (depth === 0 && c === "." && m[i + 1] !== ".") {
        const link = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(m.slice(i + 1, i + 1 + MAX_KEY));
        if (link) [dot, method] = [i, link[1]!];
      }
    }
    if (dot < 0 || !(method === "join" || method === "reduce" || method === "reduceRight")) return undefined;
    const elements = elementsAt(k, dot);
    return elements === undefined ? undefined : { name: repeated(elements), end: chain.end };
  };
  /** A list's elements as the join reader reads each (see runtimeList): a literal's, a variable's that holds one, a map's (any too). */
  const elementReads = new Map<string, { value: SpelledName | undefined } | null>();
  const elementsAt = (start: number, end: number): SpelledName | undefined => {
    const [s, e] = inner(start, end);
    const key = `${s}:${e}`;
    const known = elementReads.get(key);
    // A list read while it is read (one that holds itself): any value.
    if (known !== undefined) return known === null ? UNKNOWN_NAME : known.value;
    elementReads.set(key, null);
    let out: SpelledName | undefined;
    const word = /^[A-Za-z_$][\w$]*/.exec(m.slice(s, s + MAX_KEY))?.[0];
    if (m[s] === "[" && closeOf[s] === e - 1) {
      // Each element a literal's text, any other a value the scan does not read (a run-time read among them).
      const names: SpelledName[] = [];
      for (let i = s + 1, depth = 0, from = s + 1; i < e; i++) {
        const c = m[i]!;
        if (c === "(" || c === "[" || c === "{") depth++;
        else if ((c === ")" || c === "]" || c === "}") && depth > 0) depth--;
        else if (depth === 0 && (c === "," || i === e - 1)) {
          const [a, b] = inner(from, i);
          const literal = stringAt.get(a);
          if (a < b) names.push(literal && literal.end === b ? textName(literal.value) : UNKNOWN_NAME);
          from = i + 1;
        }
      }
      out = names.length === 0 ? textName("") : choiceOf(names);
    } else if (word !== undefined && s + word.length === e) {
      const sites = context.assignedAt?.(word) ?? [];
      out =
        sites.length === 0
          ? undefined
          : choiceOf(sites.map((at) => (m[at] === "[" && closeOf[at]! >= 0 ? (elementsAt(at, closeOf[at]! + 1) ?? UNKNOWN_NAME) : UNKNOWN_NAME)));
    } else {
      // A list's copy or change (`map`, `filter`, `slice`, …): its receiver's elements, or any value besides.
      const copy = /\.\s*(?:map|filter|slice|concat|reverse|sort|flat|flatMap|fill)\s*\([^]*$/.exec(m.slice(s, e));
      const inside = copy ? elementsAt(s, s + copy.index) : undefined;
      out = inside === undefined ? undefined : choiceOf([inside, UNKNOWN_NAME]);
    }
    elementReads.set(key, { value: out });
    return out;
  };
  /** The last method a chain calls, or the member it reads last, with whether it is a call: its own links, not its arguments'. */
  const lastLink = (k: number, end: number): { name: string; call: boolean; open: number } | undefined => {
    let last: { name: string; call: boolean; open: number } | undefined;
    for (let i = k, depth = 0; i < end; i++) {
      const c = m[i]!;
      if (c === "(" || c === "[" || c === "{") {
        depth++;
        continue;
      }
      if (c === ")" || c === "]" || c === "}") {
        depth--;
        continue;
      }
      if (depth !== 0 || c !== "." || m[i + 1] === ".") continue;
      const link = /^\s*([A-Za-z_$][\w$]*)(\s*\()?/.exec(m.slice(i + 1, i + 1 + MAX_KEY));
      if (link) last = { name: link[1]!, call: link[2] !== undefined, open: i + link[0].length };
    }
    return last;
  };
  /** What a chain the scan does not spell gives where no name can be: a number, a truth, a JSON text. */
  const chainResult = (k: number, end: number): SpelledName | undefined => {
    const last = lastLink(k, end);
    if (!last) return undefined;
    if (last.name === "length" || (last.call && NUMBER_METHODS.has(last.name))) return NUMBER_TEXT;
    if (last.call && BOOLEAN_METHODS.has(last.name)) return BOOLEAN_TEXT;
    if (last.call && last.name === "stringify") return textName('"');
    if (last.call && last.name === "bind") return textName("function () { [code] }");
    // The script's own number in a base (review round 9, the lead's ruling): that base's digits, letters past ten.
    if (last.call && last.name === "toString") {
      const radix = radixAt(last.open);
      if (radix !== undefined && radix <= 10) return NUMBER_TEXT;
      if (radix !== undefined) return radixText(radix);
    }
    return undefined;
  };
  /**
   * A literal's chain of text methods, folded (round 8, the lead's ruling (A)): each method of FOLD_METHODS given
   * literals, numbers or patterns, run by the engine on each text the chain may be; undefined for any other chain.
   */
  const regexAt = new Map(masked.regexes.map((regex) => [regex.start, regex]));
  /**
   * The language's replacement run by `.call` or `.apply` on a literal (`String.prototype.replace.call('…', p, f)`,
   * `''.replace.apply('…', [p, f])`, FIX-292): that literal, the method, the `(` of the call, and the arguments the
   * replacement takes: `.call`'s others, `.apply`'s list's elements where the scan lists them (appliedList; else
   * undefined, which foldChain reads failing closed).
   */
  const calledReplacement = (
    k: number,
  ): { literal: { value: string; end: number }; method: string; open: number; args: Array<[number, number]> | undefined } | undefined => {
    const empty = stringAt.get(k);
    const owner = empty === undefined ? /^String\s*\.\s*prototype(?![\w$])/.exec(m.slice(k, k + 32)) : null;
    const head = empty !== undefined ? (empty.value === "" ? empty.end : -1) : owner ? k + owner[0].length : -1;
    if (head < 0) return undefined;
    const link = /^\s*\.\s*(replace(?:All)?)\s*\.\s*(call|apply)\s*\(/.exec(m.slice(head, head + MAX_KEY));
    if (!link) return undefined;
    const open = head + link[0].length - 1;
    const given = argumentsAt(open);
    const receiver = given?.[0];
    if (receiver === undefined) return undefined;
    const [s, e] = inner(receiver[0], receiver[1]);
    const literal = stringAt.get(s);
    if (literal === undefined || literal.end !== e) return undefined;
    const list = given![1];
    const args = link[2] === "call" ? given!.slice(1) : list === undefined ? [] : appliedList(list[0], list[1]);
    return { literal, method: link[1]!, open, args };
  };
  let appliedNameCounts: Map<string, number> | undefined;
  /**
   * The elements of a list given to `.apply` where the scan lists them (FIX-292): a literal's with no spread, or those
   * of a variable written once as such a literal and named nowhere else; undefined for any other list.
   */
  const appliedList = (start: number, end: number): Array<[number, number]> | undefined => {
    let [s, e] = inner(start, end);
    const word = /^[A-Za-z_$][\w$]*$/.exec(m.slice(s, e))?.[0];
    if (word !== undefined) {
      const sites = context.assignedAt?.(word) ?? [];
      if (!appliedNameCounts) {
        appliedNameCounts = new Map();
        for (const [id] of m.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)) appliedNameCounts.set(id, (appliedNameCounts.get(id) ?? 0) + 1);
      }
      const named = appliedNameCounts.get(word) ?? 0;
      if (sites.length !== 1 || named !== 2 || m[sites[0]!] !== "[" || closeOf[sites[0]!]! < 0) return undefined;
      [s, e] = [sites[0]!, closeOf[sites[0]!]! + 1];
    }
    if (m[s] !== "[" || closeOf[s] !== e - 1) return undefined;
    const elements = argumentsAt(s) ?? [];
    return elements.some(([a, b]) => a >= b || m.startsWith("...", skip(a))) ? undefined : elements;
  };
  /**
   * A replacement by a list the scan does not list, failing closed (FIX-292): the receiver's text as it stands, a value
   * the scan cannot read, or any word of the receiver's text with what a match left beside it, so a name the script's
   * own template spells whole keeps its form.
   */
  const unlistedReplacement = (text: string): SpelledName =>
    choiceOf([
      textName(text),
      UNKNOWN_NAME,
      ...[...new Set(text.match(/[\w$]+/g) ?? [])]
        .slice(0, MAX_PIECES)
        .map((word): SpelledName => ({ kind: "join", parts: [UNKNOWN_NAME, textName(word), UNKNOWN_NAME] })),
    ]);
  const foldChain = (k: number, end: number): SpelledName | undefined => {
    const called = calledReplacement(k);
    const literal = called?.literal ?? stringAt.get(k);
    if (literal === undefined) return undefined;
    let texts: unknown[] = [literal.value];
    // Once a replacement the scan cannot fold fills the text (FIX-292): its parts, the texts folded with a hole in each
    // match's place and what the replacement gives there.
    let parts: SpelledName[] | undefined;
    let j = literal.end;
    for (let links = 0; links < 64; links++) {
      let method: string;
      let open: number;
      let args: Array<[number, number]> | undefined;
      if (links === 0 && called !== undefined) {
        [method, open] = [called.method, called.open];
        args = called.args;
        // A list the scan does not list, where the call ends the chain: fail closed.
        if (args === undefined) return skip(closeOf[open]! + 1) >= end ? unlistedReplacement(literal.value) : undefined;
      } else {
        const dot = skip(j);
        if (dot >= end) break;
        if (m[dot] !== ".") return undefined;
        const name = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(m.slice(dot + 1, dot + 1 + MAX_KEY));
        if (!name) return undefined;
        [method, open] = [name[1]!, dot + name[0].length];
        args = argumentsAt(open);
      }
      // A text method after a replacement the scan cannot fold (FIX-292, review round 1's finding 6): the runs of a
      // switch method's name the parts hold, each with any text around it, as the walk's derivations keep them (kept).
      if (parts !== undefined && method !== "replace" && method !== "replaceAll" && keeps(method)) {
        parts = keptRuns(parts);
        if (parts === undefined) return undefined;
        if (!args) return undefined;
        j = closeOf[open]! + 1;
        continue;
      }
      // A list a split made, joined by a value the scan cannot fold (review round 1's finding 6): its elements with any
      // text between them.
      if (method === "split" && parts === undefined && args !== undefined && texts.every((text) => typeof text === "string")) {
        const values = args.map(([s, e]) => foldValueAt(s, e));
        if (values.some((value) => value === undefined)) return undefined;
        const results = foldTextCall(
          "split",
          texts as string[],
          values.map((value) => [value!.value]),
          foldBudget,
        );
        if (!results) return undefined;
        texts = results;
        j = closeOf[open]! + 1;
        continue;
      }
      if (method === "join" && parts === undefined && texts.length > 0 && texts.every((text) => Array.isArray(text)) && args !== undefined) {
        const separator = args[0] === undefined ? { value: "," } : foldValueAt(args[0][0], args[0][1]);
        if (separator !== undefined && typeof separator.value === "string") {
          texts = (texts as unknown[][]).map((list) =>
            list.map((element) => (element === null || element === undefined ? "" : String(element))).join(separator.value as string),
          );
          j = closeOf[open]! + 1;
          continue;
        }
        if (separator === undefined) {
          parts = [
            choiceOf(
              (texts as unknown[][]).map((list): SpelledName => ({
                kind: "join",
                parts: list.flatMap((element, i) => [...(i > 0 ? [UNKNOWN_NAME] : []), textName(String(element ?? ""))]),
              })),
            ),
          ];
          j = closeOf[open]! + 1;
          continue;
        }
      }
      if (!FOLD_METHODS.has(method) || texts.some((text) => typeof text !== "string")) return undefined;
      if (!args) return undefined;
      const replacing = method === "replace" || method === "replaceAll";
      const values: FoldValue[][] = [];
      for (const [s, e] of args) {
        const value = foldValueAt(s, e);
        if (value === undefined) break;
        values.push([value.value]);
      }
      if (replacing && args.length >= 2 && values.length >= 1 && (values.length < 2 || parts !== undefined)) {
        const filled = holedFold(method, parts ?? texts.map((text) => textName(text as string)), values[0]!, args[1]!);
        if (filled === undefined) return undefined;
        parts = filled;
        j = closeOf[open]! + 1;
        continue;
      }
      // A text method given a value the scan cannot fold (a pad's filler, a slice's bound): as after a replacement.
      if (parts === undefined && values.length < args.length && keeps(method)) {
        parts = keptRuns(texts.map((text) => textName(text as string)));
        if (parts === undefined) return undefined;
        j = closeOf[open]! + 1;
        continue;
      }
      if (parts !== undefined || values.length < args.length) return undefined;
      const results = foldTextCall(method, texts as string[], values, foldBudget);
      if (!results) return undefined;
      texts = [...new Set(results)];
      j = closeOf[open]! + 1;
    }
    if (parts !== undefined) return parts.length === 1 ? parts[0]! : { kind: "join", parts };
    return choiceOf(texts.map((text) => (text === null ? NULL_TEXT : text === undefined ? UNDEFINED_TEXT : textName(String(text)))));
  };
  /**
   * A replacement the scan cannot fold, by a pattern it can (FIX-292, as the walk's holedReplace): each known text of
   * `parts` folded with a hole in each match's place, the hole what the replacement at `given` gives (givenName); a value
   * read at run time, or the script's own text the scan cannot spell, stays itself. Undefined where a part or the fold
   * cannot be read so.
   */
  const holedFold = (method: string, parts: readonly SpelledName[], pattern: readonly FoldValue[], given: [number, number]): SpelledName[] | undefined => {
    const filled = givenName(given[0], given[1]);
    const out: SpelledName[] = [];
    for (const part of parts) {
      const known = textsOf(part);
      if (known === undefined) {
        if (part !== UNKNOWN_NAME && part !== UNREAD_NAME) return undefined;
        out.push(part);
        continue;
      }
      if (known.some((text) => text.includes(HOLE))) return undefined;
      const results = foldTextCall(method, known, [pattern, [HOLE]], foldBudget);
      if (!results) return undefined;
      const choices: SpelledName[] = [];
      for (const result of results) {
        if (typeof result !== "string") return undefined;
        const pieces = result.split(HOLE);
        const joined: SpelledName[] = [];
        pieces.forEach((piece, i) => {
          if (i > 0) joined.push(filled);
          if (piece !== "") joined.push(textName(piece));
        });
        choices.push(joined.length === 0 ? textName("") : joined.length === 1 ? joined[0]! : { kind: "join", parts: joined });
      }
      // One way: its pieces stand as parts of their own, which a later replacement folds again.
      const only = choices.length === 1 ? choices[0]! : undefined;
      if (only?.kind === "join") out.push(...only.parts);
      else out.push(choiceOf(choices));
    }
    return out;
  };
  /**
   * What a replacement gives at each match (FIX-292): a function's returns where the value holds one (written there, or
   * the script's own by its name, each of a choice), else the value; each read by the join reader, all of the script's
   * in one pass (read once; one read while they are read is unread, fail closed). A value that may hold a `$` (a
   * pattern of the receiver's text, which the engine expands) is the script's own text the scan cannot spell besides.
   */
  let givenNames: Map<number, SpelledName> | undefined;
  let readingGiven = false;
  /**
   * Each function body's own returns (review round 1's finding 7: one pass for all of them): where each `return`'s value
   * starts, by the body it stands in, the innermost (a nested function's returns are its own), keyed by the body's `{`.
   */
  let ownReturns: Map<number, number[]> | undefined;
  const returnsOf = (body: number): number[] => {
    if (ownReturns === undefined) {
      ownReturns = new Map();
      const bodies: Array<[number, number]> = [];
      for (const match of m.matchAll(FUNCTION_START)) {
        const open = match.index + match[0].length - 1;
        const brace = closeOf[open]! < 0 ? -1 : skip(closeOf[open]! + 1);
        if (brace >= 0 && m[brace] === "{" && closeOf[brace]! >= 0) bodies.push([brace, closeOf[brace]! + 1]);
      }
      for (const match of m.matchAll(/=>\s*\{/g)) {
        const brace = match.index + match[0].length - 1;
        if (closeOf[brace]! >= 0) bodies.push([brace, closeOf[brace]! + 1]);
      }
      bodies.sort((x, y) => x[0] - y[0]);
      const stack: Array<[number, number]> = [];
      let next = 0;
      for (const match of m.matchAll(/(?<![\w$.])return(?![\w$])\s*/g)) {
        const at = match.index;
        for (; next < bodies.length && bodies[next]![0] < at; next++) {
          while (stack.length > 0 && stack[stack.length - 1]![1] <= bodies[next]![0]) stack.pop();
          stack.push(bodies[next]!);
        }
        while (stack.length > 0 && stack[stack.length - 1]![1] <= at) stack.pop();
        const body = stack[stack.length - 1];
        const value = at + match[0].length;
        if (body === undefined || m[value] === ";" || m[value] === "}") continue;
        const list = ownReturns.get(body[0]);
        if (list) list.push(value);
        else ownReturns.set(body[0], [value]);
      }
    }
    return ownReturns.get(body) ?? [];
  };
  /** A function written at `a` (`function (…) {…}`, an arrow): its own returns' starts, an arrow's expression body; undefined for none. */
  const inlineReturns = (a: number): number[] | undefined => {
    const head = FUNCTION_HEAD.exec(m.slice(a, a + MAX_KEY));
    let close: number;
    if (head) close = closeOf[a + head[0].length - 1]!;
    else if (m[a] === "(") close = closeOf[a]!;
    else {
      const word = /^[A-Za-z_$][\w$]*/.exec(m.slice(a, a + MAX_KEY))?.[0];
      if (word === undefined || !m.startsWith("=>", skip(a + word.length))) return undefined;
      close = a + word.length - 1;
    }
    if (close < 0) return undefined;
    const after = skip(close + 1);
    if (head) return m[after] === "{" ? returnsOf(after) : undefined;
    if (!m.startsWith("=>", after)) return undefined;
    const body = skip(after + 2);
    return m[body] === "{" ? returnsOf(body) : [body];
  };
  const givenStarts = (s: number, e: number): { starts: number[]; called: boolean } => {
    const [a, b] = inner(s, e);
    const inline = inlineReturns(a);
    if (inline !== undefined) return { starts: inline, called: true };
    const starts: number[] = [];
    let called = false;
    const text = m.slice(a, b);
    // A function inside another value (a choice of functions): the returns in its text, read where they stand.
    if (/(?<![\w$.])function(?![\w$])|=>/.test(text)) {
      called = true;
      for (const match of text.matchAll(/(?<![\w$.])return(?![\w$])\s*/g)) {
        const at = a + match.index + match[0].length;
        if (m[at] !== ";" && m[at] !== "}") starts.push(at);
      }
      for (const match of text.matchAll(/=>\s*/g)) {
        const at = a + match.index + match[0].length;
        if (m[at] !== "{") starts.push(at);
      }
    }
    // The script's own functions by their names: their bodies' own returns.
    for (const word of text.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g))
      for (const [from] of bodiesNamed(word[0])) {
        called = true;
        starts.push(...returnsOf(from));
      }
    return { starts: called ? starts : [a], called };
  };
  const givenName = (s: number, e: number): SpelledName => {
    if (givenNames === undefined) {
      if (readingGiven) return UNREAD_NAME;
      readingGiven = true;
      try {
        const all: number[] = [];
        const sites: Array<[number, number[]]> = [];
        // A replacement's own (`t.replace(p, f)`), or one run by `.call` (`String.prototype.replace.call(t, p, f)`), whose
        // replacement is its third argument, or by `.apply`, the second element of the list the scan lists.
        for (const match of m.matchAll(/\.\s*replace(?:All)?\s*(?:\.\s*(call|apply)\s*)?\(/g)) {
          const args = argumentsAt(match.index + match[0].length - 1);
          const list = match[1] === "apply" ? args?.[1] : undefined;
          const given = match[1] === "apply" ? (list === undefined ? undefined : appliedList(list[0], list[1])?.[1]) : args?.[match[1] === undefined ? 1 : 2];
          if (given === undefined) continue;
          const { starts } = givenStarts(given[0], given[1]);
          sites.push([given[0], starts]);
          all.push(...starts);
        }
        const names = scannedNames(masked, all, (at) => operand(at));
        const byStart = new Map(all.map((at, i) => [at, names[i]!]));
        givenNames = new Map();
        for (const [site, starts] of sites) {
          const read = starts.map((at) => byStart.get(at) ?? UNREAD_NAME);
          const name = read.length === 0 ? UNDEFINED_TEXT : choiceOf(read);
          givenNames.set(site, holdsDollar(name) ? choiceOf([name, UNREAD_NAME]) : name);
        }
      } finally {
        readingGiven = false;
      }
    }
    return givenNames.get(inner(s, e)[0]) ?? givenNames.get(s) ?? UNREAD_NAME;
  };
  /** Whether a name may hold a `$`: a text that holds one, or a part the scan does not spell of the script's own. */
  const holdsDollar = (name: SpelledName): boolean => {
    const seen = new Set<SpelledName>();
    const left: SpelledName[] = [name];
    while (left.length > 0) {
      const next = left.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      if (seen.size > 256) return true;
      if (next.kind === "text") {
        if (next.text.includes("$")) return true;
      } else if (next.kind === "join") left.push(...next.parts);
      else if (next.kind === "choice") left.push(...next.of);
      else if (next.kind === "unread") return true;
    }
    return false;
  };
  const foldBudget = { calls: 0 };
  /** A literal argument's value: a text, a number, a pattern, `undefined`; undefined for any other. */
  const foldValueAt = (start: number, end: number): { value: FoldValue } | undefined => {
    const [s, e] = inner(start, end);
    const literal = stringAt.get(s);
    if (literal && literal.end === e) return { value: literal.value };
    const regex = regexAt.get(s);
    if (regex) {
      const flags = /^[A-Za-z]*/.exec(m.slice(regex.end, e))![0];
      return regex.end + flags.length === e ? { value: { source: regex.pattern, flags } } : undefined;
    }
    const text = m.slice(s, e).trim();
    if (text === "undefined") return { value: undefined };
    const number = NUMBER.test(text.replace(/^-/, "")) ? Number(text) : undefined;
    return number !== undefined && !Number.isNaN(number) ? { value: number } : undefined;
  };
  const reachedAt = (start: number): SpelledName[] | undefined => {
    const reader = (ownReader ??= buildOwnReader());
    const end = reader.valueEnd(start);
    if (end === undefined) return undefined;
    // An object's or a list's literal is read by its members and elements, each a value of its own.
    if ((m[start] === "{" || m[start] === "[") && closeOf[start]! + 1 >= back(end - 1) + 1) return [];
    return reader.reached(start, end, foldsIn);
  };
  const folds: ScanFolds = { at, unread, operand, spellings, reached: reachedAt };
  FOLDS.set(masked, folds);
  return folds;
}

/** The texts a decoding the scan folds makes, for the text test. */
export function decodedCalls(masked: MaskedSource): string[] {
  const out: string[] = [];
  for (const { name } of scanFolds(masked).at.values()) out.push(...(textsOf(name) ?? []));
  return out;
}

/** The words whose value is a text the one reader spells: a literal's. */
const KEYWORD_TEXTS: Readonly<Record<string, SpelledName>> = {
  null: NULL_TEXT,
  undefined: UNDEFINED_TEXT,
  true: textName("true"),
  false: textName("false"),
  NaN: textName("NaN"),
  Infinity: textName("Infinity"),
};

/** What a replacement the scan folds with a hole puts in each match's place (holedFold): no script's text holds it. */
const HOLE = "\uE000\uE001";
/** Parentheses around a chain followed out to the chain or template that reads it, at most. */
const MAX_GROUPS = 64;
/** A name grown by `+=` (its first letter tested first: the look back runs once a name); FIX-156's step 6 reads it too. */
export const GROWN = /(?=[A-Za-z_$])(?<![\w$.])(?<!\.\s*)[A-Za-z_$][\w$]*(?=\s*\+=(?!=))/g;
/** A call of a name (its first letter tested first), and a `new`. */
const CALLED_NAME = /(?=[A-Za-z_$])(?<![\w$.])(?<!\.\s*)([A-Za-z_$][\w$]*)(?=\s*\()/g;
const NEW_WORD = /(?<![\w$.])new(?=\s)/g;
/** A joining call's dot and name: a text's `concat`, a list's `join`, `reduce`'s sum. */
const JOINING_CALL = /\.\s*(?:concat|join|reduce|reduceRight)\s*\(/g;
/** Words that start no value the one reader reads as a join of literals: a function's or a class's, an operator's. */
const PRIMARY_KEYWORDS: ReadonlySet<string> = new Set([
  "function",
  "class",
  "new",
  "typeof",
  "void",
  "delete",
  "in",
  "of",
  "instanceof",
  "return",
  "this",
  "super",
  "yield",
  "await",
]);

/** Words before a bracket that make it a group or a literal, not a call or a member. */
const NOT_CALLEE: ReadonlySet<string> = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

/**
 * The strings a script builds with parts, as the scan's never check reads a table argument
 * (scan-names.ts, B-019's grammar in spelled.ts): each `+` chain, and each template with `${…}`,
 * read from where it starts, a variable as the choice of all its values and what the scan cannot
 * read (a call, a member, a parameter) as unknown. Each chain is read once, from its first
 * operand: the walk back from a `+` crosses one operand, by the brackets' matches. A chain or a
 * template that stands in parentheses (up to MAX_GROUPS deep) as an operand of another chain, or
 * first in a template's `${…}`, is read with it: the reader takes such operands in (past its own
 * nesting bound one is unread, which counts as listed).
 */
export function partialSpellings(masked: MaskedSource, mixedSilent = false): SpelledName[] {
  const { text: m } = masked;
  const n = m.length;
  const literalStart = new Map([...masked.strings, ...masked.templates].map((literal) => [literal.end - 1, literal.start]));
  const openOf = new Int32Array(n).fill(-1);
  const closeOf = new Int32Array(n).fill(-1);
  const open: number[] = [];
  for (let at = 0; at < n; at++) {
    const c = m[at]!;
    if (c === "(" || c === "[" || c === "{") open.push(at);
    else if ((c === ")" || c === "]" || c === "}") && open.length > 0) {
      const start = open.pop()!;
      openOf[at] = start;
      closeOf[start] = at;
    }
  }
  const word = /[\p{ID_Continue}$\u200c\u200d]/u;
  const before = (k: number): number => {
    let at = k - 1;
    while (at >= 0 && /\s/.test(m[at]!)) at--;
    return at;
  };
  const after = (k: number): number => {
    let at = k;
    while (at < n && /\s/.test(m[at]!)) at++;
    return at;
  };
  const wordStart = (k: number): number => {
    let at = k;
    while (at > 0 && word.test(m[at - 1]!)) at--;
    return at;
  };
  const endsOperand = (k: number): boolean =>
    k >= 0 && (word.test(m[k]!) ? !NOT_CALLEE.has(m.slice(wordStart(k), k + 1)) : literalStart.has(k) || m[k] === ")" || m[k] === "]");
  /** A binary `+` at `k`: not `++`, not `+=`, after an operand. */
  const plusAt = (k: number): boolean => m[k] === "+" && m[k - 1] !== "+" && m[k + 1] !== "+" && m[k + 1] !== "=" && endsOperand(before(k));
  /** Where the operand that ends at `k` starts: a literal, a name, and the members, calls and indexes of one. */
  const operandStart = (k: number): number => {
    let at = k;
    for (;;) {
      const literal = literalStart.get(at);
      if (literal !== undefined) at = literal;
      else if (m[at] === ")" || m[at] === "]") {
        if (openOf[at]! < 0) return at;
        at = openOf[at]!;
      } else if (word.test(m[at]!)) at = wordStart(at);
      else return at + 1;
      const previous = before(at);
      if (previous >= 0 && m[previous] === "." && !(m[previous - 1] === "." && m[previous - 2] === "."))
        at = before(m[previous - 1] === "?" ? previous - 1 : previous);
      else if ((m[at] === "(" || m[at] === "[" || m[at] === "`") && endsOperand(previous)) at = previous;
      else return at;
      if (at < 0) return 0;
    }
  };
  const holeFirst = new Set(masked.templates.flatMap((template) => template.holes.map((hole) => after(hole.start))));
  /** The expression at `k` is read with another: first in a `${…}`, or in parentheses that are a chain's operand. */
  const readWithAnother = (k: number): boolean => {
    for (let at = k, level = 0; level < MAX_GROUPS; level++) {
      if (holeFirst.has(at)) return true;
      const group = before(at);
      if (group < 0 || m[group] !== "(" || endsOperand(before(group)) || closeOf[group]! < 0) return false;
      if (plusAt(before(group)) || plusAt(after(closeOf[group]! + 1))) return true;
      at = group;
    }
    return false;
  };
  const starts = new Set<number>();
  for (let at = m.indexOf("+"); at !== -1; at = m.indexOf("+", at + 1)) {
    if (!plusAt(at)) continue;
    const start = operandStart(before(at));
    if (!plusAt(before(start)) && !readWithAnother(start)) starts.add(start);
  }
  for (const template of masked.templates) {
    if (template.holes.length > 0 && !plusAt(before(template.start)) && !readWithAnother(template.start)) starts.add(template.start);
  }
  // A name grown by `+=`, read whole from its target, and a joining call (`concat`, `join`, `reduce`), read from its
  // chain's start (review round 6).
  for (const match of m.matchAll(GROWN)) starts.add(match.index);
  for (const match of m.matchAll(JOINING_CALL)) {
    const end = before(match.index);
    if (end >= 0) starts.add(operandStart(end));
  }

  // Only a script of the class gets here (fallback.ts). Its own text names a target where it may spell one, a part the
  // scan cannot spell and a decoding it cannot fold as any text (the lead's ruling (A), round 8; rounds 2 to 4); a value
  // read at run time, or one the scan cannot read, is no text of the script's (the lead's ruling on the straddle): it
  // spells nothing, and the script's own parts around it are read as they join (textView).
  const folds = scanFolds(masked);
  const names = scannedNames(masked, [...starts], (k) => folds.operand(k));
  // Every value the script builds by a call or a `new` (round 8, the lead's ruling (A)), each read alone (its chain, no
  // further: a start per call that read on to the end of a sum would be quadratic): what the one reader reads of it.
  const built = new Set<number>();
  for (const match of m.matchAll(METHOD_CALL)) {
    const end = before(match.index);
    if (end >= 0 && m[match.index - 1] !== ".") built.add(operandStart(end));
  }
  for (const match of m.matchAll(CALLED_NAME)) if (!NOT_CALLEE.has(match[1]!) && !STATEMENT_HEADS.has(match[1]!)) built.add(match.index);
  for (const match of m.matchAll(NEW_WORD)) built.add(match.index);
  for (const k of built) {
    const value = folds.operand(k);
    if (value) names.push(value.name);
  }
  const unfolded = [...folds.at.values()].filter((fold) => MARKS.has(fold.name) || fold.name.kind !== "text").map((fold) => fold.name);
  return rewriteLeaves([...names, ...unfolded, ...(folds.unread ? [UNREAD_NAME] : [])], mixedSilent ? mixedSilentView : textView);
}

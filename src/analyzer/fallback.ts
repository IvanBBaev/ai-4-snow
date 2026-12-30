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
// names; any other receiver is looked up by the bare method name, as in api.ts (an entry with
// `bare: false` only in a script whose code or strings name its class). ECMAScript built-ins
// (`Object.create`, `JSON.parse`) have no effects.
//
// The never list (B-019) is matched too: a record write on a listed table whose receiver is
// typed by such an assignment (a literal table, or literals joined by `+`), a `setProperty` with
// such a name, a `GlideMultipleUpdate`/`GlideMultipleDelete` of such a table, and a write of
// `sys_properties` in a script with a string that names a listed property. A row narrowed to
// fields (by their names, or by a part of a name: FIX-274's `sys_user`) counts whatever fields the
// script sets: the scan cannot tell them, nor rule out one named at run time. And since only this
// scan judges such a script, it fails closed: when the text names a listed table or property
// anywhere (a whole word, in any case, a prefix pattern too) and the scan sees any write, that row
// is refused for the ops of the write. A write is the name of a record-write method anywhere
// outside strings and comments, called or not (also as a literal key, `gr['deleteRecord']`),
// `setProperty`, `GlideProperties.set`, a GlideMultiple* global, and a call whose method the scan
// cannot name (`gr[m]()`) or that runs a function with another `this` (`.call`, `.apply`,
// `.bind`), which counts as every op; a tagged template counts as a call.
// The update set's rows (B-259) are matched the same way: a member whose name a call matcher has,
// on a receiver typed by an assignment, a `new` right before it or a global name (any receiver for
// the patterns of every receiver); in a script whose text names the matcher's class, on every
// receiver the scan does not type as another known class (a parameter, a member path, `new` of a
// local alias), and a method called by its bare name (inside `with`); a global the script does not
// declare whose name holds a class word and that no catalogue names, and such a member of a
// namespace on any use, or of another value or global, in any case, on any use the scan cannot
// read as data (FIX-110: a comparison, a string, a log call, an ECMAScript method called directly,
// a test, the script's own result); a preference method with a name the scan spells (one it cannot
// spell in full fails closed); and every `sys_user_preference` record write, whose name the scan
// cannot tell. A computed call or a function run with another `this`, in a script whose text names
// a class of the call matchers, counts as every method of that class.
//
// A property write the scan cannot tell from a listed one is refused as well (FIX-048). The scan
// follows no variable to its value there: a name counts as known only when it is a literal, or
// literals joined by `+`, written in the call. Any other first argument, the method put anywhere
// but in a call, a write of a `sys_properties` record, and a record write the scan cannot tie to a
// table in a script that names `sys_properties`, may be a listed property's.
//
// WRITE-UNRESOLVED-TABLE (B-036) counts a record write whose record the scan cannot tie to tables
// it spells: the record is created there, or held in a variable whose every assignment creates one
// (`new GlideRecord('x_acme_t')`, `A4S.table(…)`, GlideQuery). A variable, of a record or of a
// table's name, is followed only when its name is plain (`isPlain`): every occurrence that may bind
// or write it is an assignment the scan lists, and each value of a table's name is spelled whole
// (`'x_acme_{0}'.replace(…)` is not). A parameter (of a method under any name too), a loop
// or catch variable, a pattern anywhere, a function or class of that name, a member of that name
// written (`this.gr = …`), and an identifier escape or an `import` in the script leave it open. So
// are a method taken without a call, `.call`, any write in a script with a `with`, a record class
// the script replaces and a GlideMultiple* global without a spelled table (fail closed); the rules
// of a tied table are reported at the write. The never list's own matching does not use that
// test: for it, more spellings is the strict side. The scan does not report what it cannot tell
// from ordinary code: a call of a computed member (`x[m]()`) on a value that is not created as a
// record (META-WRAPPER-INTERNAL refuses it), `f.call(x)` of a function not named as a write method,
// and `insert` or `update` of such a value read without a call, unless it is called in place or
// stored in a variable the script calls; nor those two words as an object's keys. Outside a frame
// an untied write is refused whatever the flags (`resolve: "none"`, FIX-159): the scan reads no table
// of the run's parameters, so it names none, and no `--allow` sends the write.
//
// It also reports PERF-HUGE-TABLE (FIX-006) when a string literal is a huge table's name, unless
// each query on that table has a `sys_created_on` window the scan can tie to it (FIX-125,
// scan-windows.ts). And it reports CORR-UPDATE-UNLOADED (FIX-088) for a write on a
// variable whose record no call in the text loads (scan-loads.ts). And a catalogued namespace
// (`sn_atf`) named anywhere in code, or spelled whole by a string, a template or literals joined by
// `+`, has the namespace's rule (EXEC-ATF, B-026): the scan cannot tell which of its members a
// script reaches.

import {
  CATALOGUE,
  NAMESPACES,
  closedClass,
  knownClass,
  lookupBareMethod,
  lookupMethod,
  serverGlobal,
  stripGlobal,
  tableEffects,
  textWords,
  type ArgCondition,
} from "./api.js";
import {
  dynamicFilters,
  hasKeyword,
  joinPieces,
  keywordAcross,
  keywordChains,
  opensValueScript,
  keywordMatches,
  partsShown,
  queryBodies,
  queryScriptVerdict,
  scriptContinuation,
  sequenceProblem,
  stringScriptProblem,
  type QueryPiece,
  type QueryRole,
  type QueryScript,
} from "./encoded-query.js";
import {
  NEVER_OPS,
  NEVER_PREFERENCE_TABLE,
  NEVER_RULES,
  neverCallHit,
  neverClassCallHits,
  neverClassWordHit,
  neverEveryReceiverCallHits,
  neverDropHits,
  neverEveryTableHits,
  neverExtensionPartInScript,
  neverHierarchyUnknownHits,
  neverKnowledgePlace,
  neverNamespaceHit,
  neverNamesIn,
  neverRecordKeys,
  neverRecordMentions,
  neverRecordTablesNamedIn,
  neverSpelledRecordTableHits,
  NEVER_RECORD_KEYS_MAX,
  isCustomerTable,
  isFieldMatcher,
  isNeverRecordKey,
  isNeverRecordTable,
  isNeverTextSearchField,
  NEVER_NULL_FILTERS,
  neverRecordKeyOperator,
  normalizeNeverClass,
  neverPreferenceHit,
  neverPreferenceRunTimeHits,
  neverPropertyHit,
  neverPropertyMentions,
  neverFieldNameHits,
  neverSpelledTableHits,
  neverTableHits,
  normalizeNeverName,
  type NeverHit,
  type NeverOp,
  type NeverMatcher,
  type NeverPlace,
  type NeverRecordMatcher,
  type NeverTableMatcher,
} from "../never/index.js";
import { HEAVY_RULE, POLICY_PROPERTY_RULE, type PolicyFinding, type RuleDef } from "./policy/prerun.js";
import { CONVERSION_NAMES, OWN_BUILT_INS, THIS_ARG_METHODS } from "./invocations.js";
import { QUERY_CLASSES, READ_ONLY_SINKS, WRAPPER_WRITES, escapeCounts, isListedMethod, isListedTable, recordClass, type EscapeKind } from "./record-escapes.js";
import { hugeTableTextFinding } from "./rules/perf.js";
import { ELEMENT_CALLBACKS } from "./rules/points-to.js";
import {
  computedMemberFinding,
  printPathFinding,
  printPathMember,
  SCOPE_MEMBERS,
  scopeMemberFinding,
  unloadedScanFinding,
  WRAPPER_INTERNALS,
  wrapperInternalFinding,
} from "./rules/correctness.js";
import {
  NEVER_DML_METHODS,
  neverCallEffect,
  neverClassEffect,
  neverClassReference,
  neverClassWordMember,
  isNamespaceName,
  CLASS_ARGUMENT_CALLEES,
  BUILTIN_METHODS,
  RECORD_CLASS_NAMES,
  PROPERTY_NAME_FIX,
  PROPERTY_ROW_FIX,
  USER_WORDS,
  classWordCounts,
  DATA_FUNCTIONS,
  DATA_METHODS,
  DATA_OWNERS,
  DATA_ROOT_NAMES,
  PRIMITIVE_METHODS,
  type ClassWordUse,
  neverGlobalOps,
  neverMentionEffect,
  neverNamespaceEffect,
  neverReferenceEffect,
  neverMethodOps,
  neverNamedEffect,
  neverRowWhat,
  neverPreferenceEffect,
  neverPreferenceRunTimeEffect,
  neverPropertyEffect,
  neverRecordEffect,
  neverRecordKeyEffect,
  recordQueryReason,
  neverDropEffect,
  neverDropRecordsEffect,
  neverHierarchyEffect,
  neverDropUnknownEffect,
  neverTableEffect,
  neverUnseenPropertyEffect,
  isTableDrop,
  dropsExtensions,
  isPlatformGlobal,
  type DataTrust,
  type NameSource,
  type UnseenName,
} from "./rules/never.js";
import { aroundText, bodyFindingKey, holdsLineContinuation, parseStop, queryBodyJudge, valueScriptsReplace, type QueryBodyJudge } from "./query-body.js";
import {
  argumentRole,
  CONDITION_CLASS_GLOBALS,
  CONDITION_METHODS,
  CONDITIONLESS_CLASSES,
  DATE_CLASSES,
  DATE_GETTERS,
  ECMASCRIPT_OBJECTS,
  HELPER_NAMES,
  QUERY_ARG_CLASSES,
  QUERY_ARG_METHODS,
  QUERY_METHODS,
  QUERY_RUNTIME_RULE,
  QUERY_SCRIPT_RULE,
  QUERY_SCRIPT_WHY,
  queryGrowthRule,
  queryScriptRule,
  reachesDefiner,
  RECORD_GETTERS,
  RUNTIME_FIX,
  shownScript,
} from "./rules/query-script.js";
import { UNRESOLVED_TABLE_RULE, unresolvedTableEffect } from "./rules/unresolved-table.js";
import { spellsJavascript } from "./rules/frame.js";
import { A4S_MEMBERS, runsCode } from "./params-trust.js";
import { JAVA_CLASS_MEMBER, JAVA_ROOTS } from "./java-roots.js";
import { unfollowedClass } from "./scan-class-object.js";
import { scanKeyManagement } from "./scan-key-management.js";
import { REFERENCE_OPS } from "./rules/reference-writes.js";
import { scanReferenceWrites } from "./scan-reference-writes.js";
// FIX-156 reads its own folds in `fallbackFindings` as `decodedCalls`: FIX-152's texts of the decoded calls are `decodedTexts` there.
import { GROWN, decodedCalls as decodedTexts, partialSpellings, unmodeledScan } from "./scan-unmodeled.js";
import { MAX_GROWTH_ALTERNATIVES, chainsAt, judgeGrowth, opensKeyword, outsideScripts } from "./value-growth.js";
import { neverTextHits } from "./never-text.js";
import { UNMODELED_RULE, unlistedMethodOf } from "./rules/unmodeled.js";
import { unloadedWrites } from "./scan-loads.js";
import { scannedNames, type ScannedFold } from "./scan-names.js";
import { scanText } from "./scan-text.js";
import { isMisread, windowedTables } from "./scan-windows.js";
import {
  FOLDED_PATTERN,
  foldBudget,
  foldCall,
  foldedFunction,
  foldSplitJoin,
  foldStringMethod,
  NUMERIC_LITERAL,
  numericValue,
  STRING_METHODS,
  type FoldArgument,
} from "./text-fold.js";
import { onlyCalledIn } from "./scope.js";
import type { Source } from "./source.js";
import { spelledNameTest, spellsCustomerOnly, textName, UNKNOWN_NAME, UNREAD_NAME, type SpelledName } from "./spelled.js";
import { DEFAULT_ES_LEVEL, ENGINE_VERSION, type Analysis, type AnalyzeOptions, type Finding, type WriteTargets } from "./types.js";

export const ANALYZER_INTERNAL = "ANALYZER-INTERNAL";

/** String tests whose literal argument never becomes part of the result (`q.indexOf('javascript:')`). */
const STRING_TESTS: ReadonlySet<string> = new Set(["indexOf", "lastIndexOf", "startsWith", "endsWith", "includes", "search", "match", "test", "split"]);

/** The classes of a call matcher (lower case) no method of which is confirmed to read: where the scan loses sight of one, any method may run (FIX-114). */
const UNCONFIRMED_CLASSES: ReadonlySet<string> = new Set(["glideupdatemanager2"]);

/** How many times the scan looks again for a keyword across literals after setting aside literals no text can join; past it, it does not pass. */
const MAX_ACROSS_ROUNDS = 64;

/** Brackets around a name the scan looks at to tell whether it is in a pattern or a list of parameters; past it, the name counts as one of them. */
const MAX_BRACKETS = 64;

/** How far back the scan looks for the variable a value is written to; past it, the value counts as called. */
const MAX_VALUE_SCAN = 512;

/** How far back the scan looks for the `(` of a literal's call; past it the literal is judged as a part. */
const MAX_ARGUMENTS_SCAN = 4096;

/** The record classes whose getters give field data, never the text of their arguments. */
const GETTER_CLASSES: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideAggregate"]);

/** Query and logging calls by their whole name, whose literal arguments no text can join. */
const ALONE_CALLS: ReadonlySet<string> = new Set([
  "A4S.count",
  "GlideQuery.parse",
  "GlideFilter",
  "GlideFilter.checkRecord",
  "gs.info",
  "gs.warn",
  "gs.error",
  "gs.debug",
  "gs.log",
  "gs.print",
  "gs.addInfoMessage",
  "gs.addErrorMessage",
]);

/** The text after a `javascript:` outside a string literal that a finding shows (cut again to 80 characters). */
const SHOWN_REST = 120;

/** Rules this module emits besides the catalogue's safety rules (PERF-HUGE-TABLE as perf.ts defines it). */
export const FALLBACK_RULES: readonly RuleDef[] = [
  { id: ANALYZER_INTERNAL, tier: "R", suppressible: false },
  { id: HEAVY_RULE, tier: "R", suppressible: false },
];

export interface StringLiteral {
  /** Offset of the opening quote. */
  start: number;
  /** Offset just past the closing quote. */
  end: number;
  /** The contents with escapes decoded. */
  value: string;
}

/** A template literal's parts (B-019): its strings, and its `${…}` code as offsets into the text. */
export interface TemplateParts {
  /** Offset of the opening backtick. */
  start: number;
  /** Offset just past the closing backtick, or the end of its line when it does not close. */
  end: number;
  /** The literal parts with escapes decoded, in order: one more than `holes`. */
  quasis: string[];
  /** The code of each `${…}`: from just after `${` to its `}`. */
  holes: Array<{ start: number; end: number }>;
}

/** A comment the masker found: a line comment to the end of its line, a block comment to its closing mark (B-020's trailer rule reads them). */
export interface CommentSpan {
  /** Offset of its opening mark. */
  start: number;
  /** Offset just past it: past a block comment's closing mark, or at the end of its line. */
  end: number;
  /** A block comment. */
  block: boolean;
  /** False for a block comment without a closing mark, which the masker ends at its line break (fail closed). */
  closed: boolean;
}

export interface MaskedSource {
  /** As long as the input: comments and literal contents are spaces, line breaks are kept. */
  text: string;
  /** The terminated `'…'` and `"…"` literals, in source order. */
  strings: StringLiteral[];
  /** The template literals, in the order they close. */
  templates: TemplateParts[];
  /** The comments, in source order. */
  comments: CommentSpan[];
  /** The regular expression literals, in source order: from the opening `/` to just past the closing one, and the pattern as written (FIX-113). */
  regexes: Array<{ start: number; end: number; pattern: string }>;
  /**
   * A slash the masker may read otherwise than the engine, either reading closing on its line
   * (FIX-141): after the `)` of a statement head, where it reads a division and the engine starts a
   * regular expression; after `}`, `++` or `--`, a member named like a keyword, a word that is a
   * keyword only in some places, or a number that ends in a dot, where it starts one and the
   * engine may read a division.
   */
  ambiguousSlash?: boolean;
}

// ---------------------------------------------------------------------------------------
// Masking

const REGEX_KEYWORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
/** Of those, the words that are keywords only in some places: elsewhere a name, which a division may follow. */
const CONTEXTUAL_KEYWORDS: ReadonlySet<string> = new Set(["of", "yield", "await"]);
/** The statements whose head a `(` opens, after which a slash starts a regular expression. */
const HEAD_WORDS: ReadonlySet<string> = new Set(["if", "while", "for", "with"]);
/** Words after which `[` opens an array literal or a pattern, not a member (FIX-041). */
const ARRAY_AFTER: ReadonlySet<string> = new Set([...REGEX_KEYWORDS, "var", "let", "const"]);
/** A computed key that is a number literal (`[0]`, `[-1]`, `[1e3]`): no member's name (FIX-041). */
const NUMBER_KEY = /^[-+]?\.?\d[\w.]*$/;
/** The keywords a value in parentheses may follow: `return (u[m])(n)`. */
const GROUP_KEYWORDS: ReadonlySet<string> = new Set("return typeof void delete new in of instanceof case do else throw yield await".split(" "));
const MAX_KEYWORD = Math.max(...[...GROUP_KEYWORDS].map((word) => word.length));
/** Parentheses read around an argument, at most. */
const MAX_GROUPS = 8;
/** Text read back from a member to the call it is an argument of, at most. */
const MAX_HEAD = 200;
/** Keywords a `(` may follow: no call of a method by its bare name. */
const CALL_KEYWORDS: ReadonlySet<string> = new Set([...REGEX_KEYWORDS, "if", "for", "while", "switch", "catch", "function", "with", "super", "import"]);
/** What EXEC-UNMODELED's scan finding says (FIX-152). */
const UNMODELED_SCAN_EFFECT =
  "a form the analyzer does not model, so a write or a never-list change behind it may pass as a read; it runs only once the user approves it, on a profile that is not protected";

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
  const comments: CommentSpan[] = [];
  const regexes: MaskedSource["regexes"] = [];
  const blank = (from: number, to: number): void => {
    for (let k = from; k < Math.min(to, n); k++) if (!isLineBreak(text[k])) out[k] = " ";
  };
  const lineEnd = (from: number): number => {
    let k = from;
    while (k < n && !isLineBreak(text[k])) k++;
    return k;
  };
  // Open template literals; `depth` counts the braces inside the current `${…}`; `from` is where
  // the current literal part (or `${…}`) starts.
  const templates: Array<{ start: number; depth: number; from: number; quasis: string[]; holes: Array<{ start: number; end: number }> }> = [];
  const parts: TemplateParts[] = [];
  let inTemplate = false;
  // The last significant token, for the regex-or-division choice: "" at the start, "w:<word>",
  // or a punctuator; a literal counts as ")".
  let prev = "";
  // Where that choice may differ from the engine's (FIX-141): the open parentheses, each marked
  // when it opens a statement head; whether the last token closes one, is a word read as a
  // member's name, is the second sign of `++` or `--`, or is a dot after a number; the word before
  // the last one (`for each (`).
  const heads: boolean[] = [];
  let closesHead = false;
  let isMemberWord = false;
  let isUpdate = false;
  let isNumberDot = false;
  let wordBefore = "";
  let ambiguousSlash = false;
  // The next "*/" at or after some earlier search start; -1 when there is none.
  let commentClose = -2;
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    if (inTemplate) {
      const top = templates[templates.length - 1]!;
      if (c === "`" || (isLineBreak(c) && top.start >= lineBoundFrom)) {
        templates.pop();
        top.quasis.push(decodeEscapes(text.slice(top.from, i)));
        parts.push({ start: top.start, end: c === "`" ? i + 1 : i, quasis: top.quasis, holes: top.holes });
        inTemplate = false;
        prev = ")";
        if (c === "`") i++;
      } else if (c === "$" && text[i + 1] === "{") {
        top.quasis.push(decodeEscapes(text.slice(top.from, i)));
        top.from = i + 2;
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
      comments.push({ start: i, end, block: false, closed: true });
      i = end;
    } else if (c === "/" && text[i + 1] === "*") {
      if (commentClose !== -1 && commentClose < i + 2) commentClose = text.indexOf("*/", i + 2);
      const end = commentClose === -1 ? lineEnd(i) : commentClose + 2;
      blank(i, end);
      comments.push({ start: i, end, block: true, closed: commentClose !== -1 });
      i = end;
    } else if (c === "/" && regexAllowed(prev)) {
      const end = regexEnd(text, i);
      if (end !== undefined) {
        blank(i + 1, end - 1);
        regexes.push({ start: i, end, pattern: text.slice(i + 1, end - 1) });
        const word = prev.startsWith("w:") ? prev.slice(2) : undefined;
        if (
          prev === "}" ||
          (word !== undefined && (isMemberWord || CONTEXTUAL_KEYWORDS.has(word))) ||
          ((prev === "+" || prev === "-") && isUpdate) ||
          (prev === "." && isNumberDot)
        )
          ambiguousSlash = true;
      }
      prev = end === undefined ? "/" : ")";
      closesHead = false;
      i = end ?? i + 1;
    } else if (c === "'" || c === '"') {
      let k = i + 1;
      while (k < n && text[k] !== c && text[k] !== "\n" && text[k] !== "\r") k += text[k] === "\\" ? 2 : 1;
      const closed = k < n && text[k] === c;
      blank(i + 1, k);
      if (closed) strings.push({ start: i, end: k + 1, value: decodeEscapes(text.slice(i + 1, k)) });
      prev = ")";
      closesHead = false;
      i = closed ? k + 1 : Math.min(k, n);
    } else if (c === "`") {
      templates.push({ start: i, depth: 0, from: i + 1, quasis: [], holes: [] });
      inTemplate = true;
      closesHead = false;
      i++;
    } else if (c === "{" || c === "}") {
      const top = templates[templates.length - 1];
      if (c === "}" && top && top.depth === 0) {
        top.holes.push({ start: top.from, end: i });
        top.from = i + 1;
        inTemplate = true;
      } else if (top) top.depth += c === "{" ? 1 : -1;
      prev = c;
      closesHead = false;
      i++;
    } else if (isWordChar(c)) {
      let k = i + 1;
      while (k < n && isWordChar(text[k]!)) k++;
      // `x.in`, not `...in`.
      isMemberWord = prev === "." && !isNumberDot && !spreadEndsAt(text, i);
      wordBefore = prev.startsWith("w:") ? prev.slice(2) : "";
      prev = `w:${text.slice(i, k)}`;
      closesHead = false;
      i = k;
    } else {
      if (c === "/" && prev === ")" && closesHead && regexEnd(text, i) !== undefined) ambiguousSlash = true;
      if (c === "(") {
        const word = prev.startsWith("w:") ? prev.slice(2) : "";
        heads.push(!isMemberWord && (HEAD_WORDS.has(word) || ((word === "each" || word === "await") && wordBefore === "for")));
      }
      closesHead = c === ")" && heads.pop() === true;
      isUpdate = (c === "+" || c === "-") && prev === c && text[i - 1] === c && !isUpdate;
      isNumberDot = c === "." && /^w:\d/.test(prev) && /\d/.test(text[i - 1] ?? "");
      prev = c;
      i++;
    }
  }
  return {
    text: out.join(""),
    strings,
    templates: parts,
    comments,
    regexes,
    ...(ambiguousSlash ? { ambiguousSlash } : {}),
    ...(templates.length > 0 ? { unterminatedTemplate: templates[0]!.start } : {}),
  };
}

/** Whether the last significant character before `k` ends a spread's `...`. */
function spreadEndsAt(text: string, k: number): boolean {
  let at = k - 1;
  while (at > 0 && isSpace(text[at])) at--;
  return text[at] === "." && text[at - 1] === "." && text[at - 2] === ".";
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

const ESCAPE = /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[0-3][0-7]{0,2}|[4-7][0-7]?|[^])/g;
const SIMPLE_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };

/** Decodes the escapes of a string literal or an identifier (`\u0065val` is `eval`). */
function decodeEscapes(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(ESCAPE, (_, e: string) => {
    if (e.startsWith("u{")) return String.fromCodePoint(Math.min(parseInt(e.slice(2, -1), 16), 0x10ffff));
    if ((e.startsWith("u") || e.startsWith("x")) && e.length > 1) return String.fromCharCode(parseInt(e.slice(1), 16));
    // A legacy octal escape (`\101` is `A`), which a script that does not parse may hold.
    if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8));
    return SIMPLE_ESCAPES[e] ?? (isLineBreak(e) ? "" : e);
  });
}

/** The text with every escape decoded, and for each decoded character the offset it starts at in `raw`. */
function decodeWithOffsets(raw: string): { text: string; at: number[] } {
  const out: string[] = [];
  const at: number[] = [];
  for (let i = 0; i < raw.length;) {
    if (raw[i] !== "\\" || i + 1 >= raw.length) {
      out.push(raw[i]!);
      at.push(i++);
      continue;
    }
    const rest = raw.slice(i + 1, i + 12);
    const found = /^(?:u\{([0-9a-fA-F]{1,8})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([0-3][0-7]{0,2}|[4-7][0-7]?)|(\r\n|[^]))/.exec(rest)!;
    const length = 1 + found[0].length;
    let value: string;
    if (found[1] !== undefined) value = parseInt(found[1], 16) > 0x10ffff ? raw.slice(i, i + length) : String.fromCodePoint(parseInt(found[1], 16));
    else if (found[2] !== undefined || found[3] !== undefined) value = String.fromCharCode(parseInt((found[2] ?? found[3])!, 16));
    else if (found[4] !== undefined) value = String.fromCharCode(parseInt(found[4], 8));
    else value = isLineBreak(found[5]![0]!) ? "" : (SIMPLE_ESCAPES[found[5]!] ?? found[5]!);
    for (const ch of value) {
      out.push(ch);
      at.push(i);
    }
    i += length;
  }
  return { text: out.join(""), at };
}

/**
 * Names of write methods that are as often a plain member or key of a value (`JSON.parse(s).update`,
 * `{ set: 1 }`): the finer reading of a call judges these, and the text scan gives them no tier by
 * their name alone (FIX-153). The never list still counts them as writes of the names it lists.
 */
const PLAIN_MEMBERS: ReadonlySet<string> = new Set(["update", "insert", "set"]);

/**
 * Literals the engine joins, as one run of text (FIX-153): the quotes between two literals, with a
 * `+` or nothing between them, a template's `${'literal'}` hole and a `.concat(` of a literal go.
 */
function joinLiterals(text: string): string {
  let out = text.replace(/\$\{\s*(['"])([^'"\\\n]*)\1\s*\}/g, "$2");
  for (let pass = 0; pass < 2; pass++) {
    out = out
      .replace(/(['"`])\s*\]\s*\.\s*join\s*\(\s*(?:''|""|``)\s*\)/g, "$1")
      .replace(/['"`]\s*\)\s*\.\s*concat\s*\(\s*['"`]/g, "")
      .replace(/(?:\.\s*concat\s*\(|\[)\s*(?:['"`][^'"`\\\n]*['"`]\s*,\s*)+['"`]/g, (m) => m.replace(/['"`]\s*,\s*['"`]/g, ""))
      .replace(/['"`]\s*(?:\+\s*|\.\s*concat\s*\(\s*)?['"`]/g, "");
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Matching the effect catalogue on the masked text

const WORD = /(?:[\p{ID_Continue}$\u200c\u200d]|\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\}))+/gu;
const WORD_AT = new RegExp(WORD.source, "uy");
const ASSIGNMENT = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=(?![=>])\s*(?:new\s+([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(\s*)?/g;
/**
 * Writes of a variable the scan cannot read (B-019): a compound assignment or `++`/`--`, and the
 * parameters, catch and loop variables a value reaches from elsewhere. The names are in the groups.
 */
const OTHER_WRITES: readonly RegExp[] = [
  /(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=)/g,
  /(?:\+\+|--)\s*([A-Za-z_$][\w$]*)|(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:\+\+|--)/g,
  /\bfunction\b[^(]{0,200}\(([^)]{0,2000})\)/g,
  /\(([^()]{0,2000})\)\s*=>/g,
  /([A-Za-z_$][\w$]*)\s*=>/g,
  /\bcatch\s*\(([^)]{0,200})\)/g,
  /\bfor\s*(?:each\s*)?\(\s*(?:var\s+|let\s+|const\s+)?([A-Za-z_$][\w$]*)\s+(?:in|of)\b/g,
];
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
/** A name that is called, directly, as a tag, or through `.call`, `.apply` or `.bind`. */
const CALLED_NAME = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:(?:\?\.\s*)?\(|`|(?:\?\s*)?\.\s*(?:call|apply|bind)\b)/g;
/** What may follow an expression that is the whole value of an assignment: the end of the expression, or the next statement's first word. */
const VALUE_END = /(?!(?:in|instanceof)\b)[;,)}\w$]/y;
/** What writes the name or member before it, a first `=` apart: a compound assignment, `++` or `--`, or the `in` or `of` of a loop head; sticky. */
/**
 * The names that reach the run's parameters past a write (FIX-159 review round 1, params-trust.ts): the
 * script's own `arguments` (the scan cannot tell a function's own), `caller` and `__parent__`, `eval`,
 * `Reflect`, `Proxy` and the writers of members.
 */
/** What a member's `getClass` does (FIX-159): EXEC-JAVA's effect on the text scan. */
const JAVA_CLASS_EFFECT = "hands out a Java object's class, and with it Java reflection";

const PARAMS_REACH_NAMES =
  "arguments|caller|__parent__|eval|Reflect|Proxy|defineProperty|defineProperties|setPrototypeOf|__defineGetter__|__defineSetter__|" +
  "getOwnPropertyDescriptors?|__lookupGetter__|__lookupSetter__|assign|extend|extendsObject";
const PARAMS_REACH = new RegExp(`(?<![\\w$])(?:${PARAMS_REACH_NAMES})(?![\\w$])`);
const PARAMS_REACH_KEY = new RegExp(`^(?:${PARAMS_REACH_NAMES})$`);
const WRITES_NAME = /\s*(?:(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=)|\+\+|--|(?:in|of)\b)/y;
/** `=`, not `==`, `===` or `=>`; sticky. */
const PLAIN_ASSIGN = /\s*=(?![=>])/y;
/**
 * Text the masker may read otherwise than Rhino: an XML literal, whose text may hold a quote, and
 * a regular expression after `)` or `]`, which it takes for a division.
 */
const MISREAD = /(?:[=(,[:?&|;{}]|(?<![\w$.])return)\s*<(?=[\p{L}>!?_@{])|[)\]]\s*\/(?![/*=])[^\n]{0,512}['"`]/u;
/** The names a parameter list (or a single name) binds: not those its defaults read (`a = SNC`, `{ b = f(x) }`), review round 3. */
function bindingNames(list: string): string[] {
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
  return kept.match(IDENTIFIER) ?? [];
}
/** A declaration of a name: the script's own, never a global of the platform (B-259). */
const DECLARATION = /(?<![\w$.])(?:var|let|const|function|class)\s+([A-Za-z_$][\w$]*)/g;
/** The end of an object pattern a value is assigned to (`var {…} = v`, `({…} = v)`), review round 3. */
const PATTERN_END = /\}\s*=(?![=>])/g;
/** A function's parameter list, whose object patterns bind names (review round 3); an arrow's is found by its `=>`. */
const PARAMETERS = /(?<![\w$.])function\b[^(]{0,200}\(/g;
const ARROW = /=>/g;
/** The names of the record's methods that may set its sys_id (FIX-156 review rounds 1 and 2). */
const SYS_ID_SETTER_NAMES: ReadonlySet<string> = new Set(["setValue", "setDisplayValue", "setNewGuidValue", "applyEncodedQuery", "applyTemplate"]);
const SYS_ID_SETTER = /(?<![\w$])(setValue|setDisplayValue|setNewGuidValue|applyEncodedQuery|applyTemplate)(?![\w$])/g;
/** A compound assignment of a name (`q += …`), to its `=` (FIX-156 review round 2). */
const COMPOUND_WRITE = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=)/g;
/** A call of a name, also of a member by it, through `call` or `apply` or optional, to its `(` (FIX-156 review round 2). */
const CALL_OF_NAME = /(?<![\w$])([A-Za-z_$][\w$]*)\s*(?:\.\s*(?:call|apply)\s*)?(?:\?\.\s*)?\(/g;
/** The head of a `with` statement, to its parenthesis. */
const WITH_HEAD = /(?<![\w$.])with\s*\(/g;
/** A word that is no member (`SNC`, not `o.SNC`). */
const FREE_WORD = new RegExp(`(?<![\\p{ID_Continue}$.\\\\])${WORD.source}`, "gu");
/** FREE_WORD at one offset only (sticky). */
const FREE_AT = new RegExp(FREE_WORD.source, "uy");
/** A member read (`.X`), not a spread. */
const MEMBER_WORD = new RegExp(`(?<!\\.)\\.\\s*(${WORD.source})`, "gu");
/** Keywords that stand before an operand, not in it (`new (f().X)()`, `return (a).X`). */
const OPERAND_KEYWORDS: ReadonlySet<string> = new Set([
  "new",
  "return",
  "typeof",
  "void",
  "delete",
  "in",
  "of",
  "instanceof",
  "case",
  "throw",
  "yield",
  "await",
  "else",
  "do",
  "if",
  "while",
  "for",
  "switch",
  "catch",
  "with",
  "function",
]);
/** The statements whose head is a parenthesised part before a block: no function. */
const STATEMENT_HEADS: ReadonlySet<string> = new Set(["if", "while", "for", "switch", "catch", "with"]);
/** Characters that continue an expression across a line break. */
const CONTINUES = /[.?:|&+\-*/%^=<>!,(]/;
/** `new`: what may name the table of a record, as the wrapper's `A4S.table(` may (`helperUses`). */
const NEW_AT = /(?<![\w$.])new\s+/g;
/**
 * The members the wrapper defines on `A4S` (protocol.ts, `prelude`; a protected instance's lacks
 * the write helpers): only these, read or called where they are named, hand nothing out (FIX-141).
 */
const A4S_OWN_MEMBERS: ReadonlySet<string> = new Set(["version", "params", "mustInsert", "mustUpdate", "table", "count", "assertSchema"]);
/**
 * The wrapper's helpers that make a record, or a count, on the table their first argument names:
 * on `A4S`, read only where called in place; on any receiver or none, their call is read (FIX-141).
 */
const TABLE_CALLS: ReadonlySet<string> = new Set(["table", "count"]);
/** The members that give their object, its class or its prototype, or define or look up its members: on a prototype, no read in place (FIX-141). */
const GIVES_OR_DEFINES: ReadonlySet<string> = new Set([
  "valueOf",
  "constructor",
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);
/** The names that reach an object's prototype, from which every object, `A4S` too, may inherit (FIX-141). */
const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(["__proto__", "getPrototypeOf", "setPrototypeOf"]);
/** A prototype named in a string (`o['prototype']`). */
const PROTOTYPE_TEXT = /\b(?:prototype|__proto__|getPrototypeOf|setPrototypeOf)\b/;
/** An XML literal's start (E4X), whose text the masker reads as code, slashes too: MISREAD's first form. */
const XML_START = /(?:[=(,[:?&|;{}]|(?<![\w$.])return)\s*<(?=[\p{L}>!?_@{])/u;
/** `Reflect.apply(f, this, [t])`: `f` may be the helper. */
const REFLECT_APPLY = /(?<![\w$.])Reflect\s*\.\s*apply\s*\(/g;
/** The arguments of a helper's `.call`, `.apply` or `.bind` read at most, to find its table's. */
const MAX_HELPER_ARGUMENTS = 64;
/** The names of the global object, which with `--raw` may hold the instance's own `A4S`. */
const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set(["this", "global", "globalThis"]);
/** The words that take an operand after them: what follows may be a value the script gives the helper. */
const OPERAND_WORDS = /(?<![\p{ID_Continue}$.])(?:return|yield|await|throw|case|in|of|typeof|void|delete|instanceof)(?![\p{ID_Continue}$])/gu;
/** The words that start a declaration. */
const DECLARES: ReadonlySet<string> = new Set(["var", "let", "const"]);
/** The values the scan reads as the helper's where it may be any name; past them, every listed table counts. */
const MAX_HELPER_VALUES = 1 << 12;
/** Ways one expression may spell kept at most; past it, the expression is unknown. */
const MAX_SPELLINGS = 16;
/** Variables followed inside one another at most. */
const MAX_SPELL_DEPTH = 8;
/**
 * Chains of `+` that spell a `javascript:` read inside one another at most (step 4); past it, one
 * is refused unread, which bounds the reading to a constant a character.
 */
const MAX_JOIN_NESTING = 32;
/** Words at which a chain of `+` ends: they end an expression, take a whole one after them, or bind looser than `+` (step 4). */
const CHAIN_WORDS: ReadonlySet<string> = new Set(["return", "throw", "case", "else", "do", "in", "instanceof", "var", "let", "const"]);
/** Characters of one operand the scan skips at most to find its end. */
const MAX_OPERAND = 512;
/**
 * A form through which the text scan reads no value in order (FIX-156 review round 10's finding 2): a list's join, fill
 * or callback, `concat`, `apply`, `call`, a computed call, an element written or appended to, a member appended to.
 */
const UNORDERED =
  /\.\s*(?:join|push|unshift|splice|concat|reduce|reduceRight|fill|copyWithin|map|flatMap|forEach|from|of|apply|call|bind)\b|\]\s*\(|\]\s*\+?=(?!=)|\.\s*[\w$]+\s*\+=/;

/**
 * A read of the run's parameters on the text scan (FIX-156's fold of FIX-NEW-file-value-continued): `A4S.params`, a
 * member of `A4S` by a name the scan cannot read, or `A4S` itself handed on; not a call of one of its other members.
 */
const PARAMETER_READ = /(?<![\w$])A4S(?![\w$])(?!\s*\??\.\s*(?!params(?![\w$]))[A-Za-z_$])/;
/** A word that may name a method, in code or in a string. */
const METHOD_WORD = /[A-Za-z_$][\w$]*/g;
/** A name a method may have: what a string handed to a call may name (FIX-112). */
const METHOD_NAME = /^[A-Za-z_$][\w$]*$/;
/** The longest text of a value that names a reflective getter or its owner (`globalThis.Reflect.getOwnPropertyDescriptor`, spaced). */
const MAX_GETTER_TEXT = 128;
/** The local aliases followed in a row to Reflect, Object or a getter (`var R = Reflect; var S = R;`); past them a name is not followed, and its alias reads one the scan cannot (FIX-112). */
const MAX_ALIAS_LINKS = 64;
/** The getters whose call reads a member, or holds it as its descriptor's `value` (FIX-112). */
const REFLECTIVE_GETTERS: ReadonlySet<string> = new Set(["Reflect.get", "Reflect.getOwnPropertyDescriptor", "Object.getOwnPropertyDescriptor"]);
/** The calls that hand out an object's members' values, by names the scan cannot tell (FIX-112). */
const REFLECTIVE_ENUMERATORS: ReadonlySet<string> = new Set(["Object.values", "Object.entries"]);
/** The classes whose first argument is a record's table. */
const RECORD_CLASSES: ReadonlySet<string> = new Set([
  "GlideRecord",
  "GlideRecordSecure",
  "GlideAggregate",
  "GlideQuery",
  "GlideMultipleUpdate",
  "GlideMultipleDelete",
]);
/** The platform's classes whose constructor's first argument can only be a table's name (FIX-287 review round 2). */
const NAMED_TABLE_CLASSES: ReadonlySet<string> = new Set([...RECORD_CLASSES, "TableUtils"]);
/** The wrapper's helpers whose first argument can only be a table's name, up to the call's `(`, and the class each makes its record with (FIX-287 review round 2). */
const A4S_TABLE_NAMING = /(?<![\w$.])A4S\s*\.\s*(table|count)\s*\(/g;
const A4S_NAMING_CLASS: Readonly<Record<string, string>> = { table: "GlideRecord", count: "GlideAggregate" };
/** `this`, `global` or `globalThis` given first to a call that writes its members by keys it is given (FIX-287 review round 2). */
const GLOBAL_WRITERS = /(?<![\w$])(?:assign|defineProperty|defineProperties|set)\s*\(\s*(?:this|global|globalThis)(?![\w$])/;
/** The `]` of a member written by a bracket, by any assignment but a pattern's default (FIX-287 review round 2). */
const BRACKET_WRITE = /\]\s*(?:[-+*/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)?=(?![=>])/g;
/** An assignment, compound or not, but no comparison and no arrow (FIX-287 review round 2). */
const ASSIGNS = /(?<![=!<>])=(?![=>])/;
/** The classes whose instances have record-write methods, and the calls that return one. */
const WRITABLE_CLASSES: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideQuery"]);
const WRITABLE_CALLS: ReadonlySet<string> = new Set(["A4S.table", "GlideQuery.parse"]);
/** A function's methods that run it with their first argument as `this`. */
const THIS_METHOD_NAMES: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** The writers of members, as the scan spells them, which a getter or a function they put on their first argument runs on (FIX-285). */
const WRITER_FUNCTIONS =
  /^(?:(?:global|globalThis|this)\.)?(?:Object\.(?:defineProperty|defineProperties|setPrototypeOf|assign)|Reflect\.(?:defineProperty|setPrototypeOf|set))$/;
/** The methods of a list that put their arguments into it (FIX-285). */
const LIST_FILLERS: ReadonlySet<string> = new Set(["push", "unshift", "splice", "fill"]);
/** Record-write methods whose name is an ordinary word too: named alone, they count only where the scan sees a way to take one. */
const COMMON_WRITE_NAMES: ReadonlySet<string> = new Set(["insert", "update"]);
/** The characters of a table name: a known part with any other cannot be part of one. */
const TABLE_NAME_PART = /^[A-Za-z0-9_]*$/;

/**
 * True when `new <name>(…)` may create a record, so its first argument may name a table: a
 * record class, or a class the scan does not know (the script's own, an alias, a computed one).
 * A class the catalogue or ECMAScript knows otherwise (`GlideDateTime`, `Error`, `Date`) does not.
 */
function mayCreateRecord(name: string): boolean {
  const bare = stripGlobal(name);
  if (RECORD_CLASSES.has(bare)) return true;
  return knownClass(bare) === undefined && serverGlobal(bare.split(".")[0]!) === undefined && !CATALOGUE.globals.some((entry) => entry.name === bare);
}
/** Longest member chain followed; longer chains are untyped receivers. */
const MAX_CHAIN = 8;
/**
 * A call the fold works out (text-fold.ts), as the scan reads it (FIX-156): where its expression
 * starts and ends, its text, whether no name of it may be replaced (`kept`), and whether the
 * language's specification fixes that text (`exact`, review round 3). Only a kept and exact text is
 * known; any other counts only where it holds javascript:.
 */
interface Decoded {
  start: number;
  end: number;
  value: string;
  kept: boolean;
  exact: boolean;
}
/** Distinct typed receivers kept per variable; past it the variable is also untyped. */
const MAX_RECEIVERS = 8;
/** The words of the language, and the names every script has, that name no code of the platform's or of another script's. */
const SCRIPT_WORDS: ReadonlySet<string> = new Set(
  (
    "break case catch class const continue debugger default delete do else export extends false finally for function if import in " +
    "instanceof let new null return super switch this throw true try typeof var void while with yield await of each undefined NaN " +
    "Infinity arguments get set static async"
  ).split(" "),
);
/** The script's own functions inside each other FIX-285's escape scan follows a record into; past it, the record counts as handed to code the scan does not read. */
const MAX_FOLLOW_DEPTH = 8;
/** The bodies of the script's own functions FIX-285's escape scan reads per script; past it, each further one counts as handed to code the scan does not read. */
const MAX_FOLLOWS = 4096;

/** A member key the scan reads: a number, or one string literal (masked to its quotes); sticky. */
const READ_KEY = /\s*(?:\d+|(['"])[^'"\n]*\1)\s*\]/y;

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
  /** The table the finding is about, when the scan knows it (B-259). */
  table?: string;
  fix?: string;
}

/** The safety findings of an unparseable script, in source order. */
export function fallbackFindings(
  source: Source,
  options: Pick<AnalyzeOptions, "raw" | "files" | "frame" | "knowledge" | "rollback" | "unread"> & { distrust?: boolean } = {},
  /** Where the scan leaves the sys_ids `before()` reads (FIX-273). */
  sink: { recordKeys?: string[] } = {},
): Finding[] {
  const masked = maskSource(source.text);
  const { text: m, strings, templates, regexes } = masked;
  const templateAt = new Map(templates.map((t) => [t.start, t]));
  const regexAt = new Map(regexes.map((r) => [r.start, r]));
  /** The templates by the offset of their closing backtick. */
  const templateClosing = new Map(templates.filter((t) => t.end - 1 > t.start && m[t.end - 1] === "`").map((t) => [t.end - 1, t]));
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

  // A `bare: false` entry of the catalogue (FIX-063) counts on a receiver the scan cannot type
  // when the script names its class: a word of its code, or of a string, a template's text or
  // literals joined by `+` (`'Glide' + 'Properties'`).
  let classWords: ReadonlySet<string> | undefined;
  const namesClass = (cls: string): boolean => {
    classWords ??= new Set([
      ...[...m.matchAll(WORD)].map((w) => decodeEscapes(w[0])),
      ...[...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings()].flatMap((text) => text.match(/[\w$]+/g) ?? []),
    ]);
    return classWords.has(cls.slice(cls.lastIndexOf(".") + 1));
  };
  /** Property-write methods too common to match on any receiver (`set`): on one the scan cannot type, their name is checked anyway. */
  const untypedPropertyMethods = new Set(CATALOGUE.methods.filter((e) => !e.bare && e.rule === "WRITE-PROPERTY").map((e) => e.method));

  // FIX-287: the instance's table hierarchy as the run's knowledge holds it, for the MFA row's tables.
  const place: NeverPlace = neverKnowledgePlace(options.knowledge?.schema);
  /** Record writes of a table whose hierarchy the run does not know, judged once the scan has read the text (FIX-287). */
  const hierarchyWrites: Array<{ offset: number; what: string; ops: readonly NeverOp[]; table: string; h: NeverHit<NeverTableMatcher> }> = [];
  /** Record writes the scan ties to a table, and those it ties to none on some receiver: the MFA row's coarse check reads the rest (FIX-287). */
  const typedAt = new Set<number>();
  const untypedAt = new Set<number>();
  let held: string | null | undefined;
  /** The starts of the literals that can only be a table's name, read once (FIX-287 review round 2). */
  let nameLiterals: ReadonlySet<number> | undefined;
  let keyedGlobal: boolean | undefined;
  const constructedOnly = new Map<string, boolean>();

  // Receivers typed by assignments: `gr = new GlideRecord('incident')`. Any other assignment
  // makes the variable untyped too.
  const variables = new Map<string, Map<string, Receiver>>();
  for (const match of m.matchAll(ASSIGNMENT)) {
    const receivers = variables.get(match[1]!) ?? new Map<string, Receiver>();
    const receiver: Receiver =
      match[2] === undefined ? { table: null } : { name: stripGlobal(match[2].replace(/\s+/g, "")), table: literalsAt(match.index + match[0].length) ?? null };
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

  /** The string value of the argument at `k` when it is literals joined by `+` (`'sys_' + 'audit'`), followed by `,` or `)`. */
  function literalsAt(k: number): string | undefined {
    let value = "";
    for (let at = k; ;) {
      const s = stringAt.get(at);
      if (!s) return undefined;
      value += s.value;
      const next = skip(s.end);
      if (m[next] === "," || m[next] === ")") return value;
      if (m[next] !== "+") return undefined;
      at = skip(next + 1);
    }
  }

  // Names the scan can spell (B-019): a literal, a template, literals and variables joined by `+`,
  // the branches of `?:`, `||`, `&&` and `??`, and a variable whose every assignment the scan can
  // spell. Any other part is unknown (null).
  type Spelling = Array<string | null>;
  const UNKNOWN_SPELLING: Spelling[] = [[null]];
  const assignedAt = new Map<string, number[]>();
  for (const match of m.matchAll(ASSIGNMENT)) {
    const name = match[1]!;
    const sites = assignedAt.get(name) ?? [];
    sites.push(skip(m.indexOf("=", match.index + name.length) + 1));
    assignedAt.set(name, sites);
  }
  const writtenOtherwise = new Set<string>();
  for (const pattern of OTHER_WRITES) {
    for (const match of m.matchAll(pattern)) {
      for (const group of match.slice(1)) for (const name of bindingNames(group ?? "")) writtenOtherwise.add(name);
    }
  }
  /** The names the script declares or assigns: its own, not the platform's (B-259). */
  const declared = new Set<string>([...assignedAt.keys(), ...writtenOtherwise]);
  for (const match of m.matchAll(DECLARATION)) declared.add(match[1]!);
  /** The script's own functions: declared by `function`, and by nothing else nor written (FIX-112). */
  const ownFunctions = new Set<string>();
  const otherDeclarations = new Set<string>();
  for (const match of m.matchAll(DECLARATION)) (match[0].startsWith("function") ? ownFunctions : otherDeclarations).add(match[1]!);
  for (const name of ownFunctions) if (assignedAt.has(name) || writtenOtherwise.has(name) || otherDeclarations.has(name)) ownFunctions.delete(name);
  const key = (spelling: Spelling): string => JSON.stringify(spelling);
  const union = (a: readonly Spelling[], b: readonly Spelling[]): Spelling[] => {
    const out = new Map<string, Spelling>();
    for (const spelling of [...a, ...b]) out.set(key(spelling), spelling);
    return out.size > MAX_SPELLINGS ? UNKNOWN_SPELLING : [...out.values()];
  };
  const joined = (a: Spelling, b: Spelling): Spelling => {
    const out = [...a];
    for (const part of b) {
      const last = out[out.length - 1];
      if (part !== null && typeof last === "string") out[out.length - 1] = last + part;
      else if (part !== null || last !== null) out.push(part);
    }
    return out;
  };
  const product = (a: readonly Spelling[], b: readonly Spelling[]): Spelling[] =>
    a.length * b.length > MAX_SPELLINGS
      ? UNKNOWN_SPELLING
      : union(
          [],
          a.flatMap((x) => b.map((y) => joined(x, y))),
        );

  /** Whether a value assigned to a variable ends at offset `end`: nothing goes on with it (a member, a call, an operator), on the next line either. */
  function isValueEnd(end: number): boolean {
    const after = skip(end);
    VALUE_END.lastIndex = after;
    return after >= m.length || VALUE_END.test(m);
  }

  /** The end of an operand the scan cannot spell: the next `+`, `,`, `?`, `:` or closing bracket outside brackets. */
  function operandEnd(k: number): number {
    let depth = 0;
    for (let at = k; at < m.length && at < k + MAX_OPERAND; at++) {
      const c = m[at]!;
      const literal = stringAt.get(at) ?? templateAt.get(at);
      if (literal) {
        at = literal.end - 1;
        continue;
      }
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) {
        if (depth === 0) return at;
        depth--;
      } else if (depth === 0 && (",;?:|&".includes(c) || (c === "+" && m[at + 1] !== "+" && m[at + 1] !== "=" && m[at - 1] !== "+"))) return at;
    }
    return Math.min(m.length, k + MAX_OPERAND);
  }

  /**
   * A record's table is being told (B-036), not the never list's names: there a name counts only
   * when it is plain (see `isPlain`), as a spelling too few hides a write. For the never list a
   * spelling too many is the strict side.
   */
  let tying = false;
  const spelledNames = new Map<string, Spelling[]>();
  const tiedNames = new Map<string, Spelling[]>();
  const spelling = new Set<string>();
  function variableSpellings(name: string, depth: number): Spelling[] {
    if (tying && !isPlain(name)) return UNKNOWN_SPELLING;
    const spelled = tying ? tiedNames : spelledNames;
    const known = spelled.get(name);
    if (known) return known;
    const sites = assignedAt.get(name);
    if (!sites || writtenOtherwise.has(name) || sites.length > MAX_SPELLINGS || spelling.has(name) || depth >= MAX_SPELL_DEPTH) return UNKNOWN_SPELLING;
    spelling.add(name);
    let out: Spelling[] = [];
    for (const at of sites) {
      const { spellings, end } = spellExpression(at, depth + 1);
      // `'x_acme_{0}'.replace(…)`: what is spelled is a part of the value.
      out = union(out, tying && !isValueEnd(end) ? UNKNOWN_SPELLING : spellings);
    }
    spelling.delete(name);
    spelled.set(name, out);
    return out;
  }

  function spellOperand(k: number, depth: number): { spellings: Spelling[]; end: number } {
    const literal = stringAt.get(k);
    if (literal) return { spellings: [[literal.value]], end: literal.end };
    const template = templateAt.get(k);
    if (template) {
      let out: Spelling[] = [[template.quasis[0] ?? ""]];
      template.holes.forEach((hole, i) => {
        const inner = depth < MAX_SPELL_DEPTH ? spellExpression(skip(hole.start), depth + 1) : undefined;
        const exact = inner !== undefined && skip(inner.end) >= hole.end;
        out = product(product(out, exact ? inner.spellings : UNKNOWN_SPELLING), [[template.quasis[i + 1] ?? ""]]);
      });
      return { spellings: out, end: template.end };
    }
    if (m[k] === "(") {
      const inner = spellExpression(skip(k + 1), depth);
      const close = skip(inner.end);
      return m[close] === ")" ? { spellings: inner.spellings, end: close + 1 } : { spellings: UNKNOWN_SPELLING, end: operandEnd(k) };
    }
    const word = wordAt(k);
    if (word !== undefined && !/^\d/.test(word)) {
      const after = m[skip(k + word.length)];
      if (after !== "." && after !== "(" && after !== "[" && after !== "`")
        return { spellings: variableSpellings(decodeEscapes(word), depth), end: k + word.length };
    }
    return { spellings: UNKNOWN_SPELLING, end: operandEnd(k) };
  }

  function spellSum(k: number, depth: number): { spellings: Spelling[]; end: number } {
    let out: Spelling[] = [[]];
    for (let at = k; ;) {
      const operand = spellOperand(at, depth);
      out = product(out, operand.spellings);
      const next = skip(operand.end);
      if (m[next] !== "+" || m[next + 1] === "+" || m[next + 1] === "=" || next <= at) return { spellings: out, end: operand.end };
      at = skip(next + 1);
    }
  }

  /** The ways the expression at `k` may spell, and where it ends. */
  function spellExpression(k: number, depth: number): { spellings: Spelling[]; end: number } {
    let { spellings: out, end } = spellSum(k, depth);
    for (;;) {
      const at = skip(end);
      if (m[at] === "?" && m[at + 1] !== "?" && m[at + 1] !== ".") {
        const consequent = spellExpression(skip(at + 1), depth);
        const colon = skip(consequent.end);
        if (m[colon] !== ":") return { spellings: UNKNOWN_SPELLING, end: colon };
        const alternate = spellExpression(skip(colon + 1), depth);
        return { spellings: union(consequent.spellings, alternate.spellings), end: alternate.end };
      }
      const pair = m.slice(at, at + 2);
      if (pair !== "||" && pair !== "&&" && pair !== "??") return { spellings: out, end };
      const right = spellSum(skip(at + 2), depth);
      out = union(out, right.spellings);
      end = right.end;
    }
  }

  /** Where the first argument of each `new …(` and table helper's call starts: the names a record's table may have. */
  function tableArguments(): number[] {
    const out: number[] = [];
    const argumentAt = (paren: number): void => {
      if (m[paren] === "(") out.push(skip(paren + 1));
    };
    for (const match of m.matchAll(NEW_AT)) {
      // The class: names, dots and computed members (`global['GlideRecord']`), then its `(`.
      let at = match.index + match[0].length;
      const names: string[] = [];
      let computed = false;
      for (let steps = 0; steps < MAX_CHAIN * 2; steps++) {
        const word = wordAt(at);
        if (word !== undefined) {
          names.push(decodeEscapes(word));
          at = skip(at + word.length);
        } else if (m[at] === "[") {
          computed = true;
          at = skip(operandEnd(at + 1) + 1);
        }
        if (m[at] === ".") at = skip(at + 1);
        else if (m[at] !== "[") break;
      }
      // A TableUtils's table, which its drops drop (FIX-154 review round 2).
      if (computed || mayCreateRecord(names.join(".")) || stripGlobal(names.join(".")) === "TableUtils") argumentAt(at);
    }
    const helper = helperUses();
    out.push(...helper.tables);
    // A call of a member named `table` or `count`, on any receiver or none, by a key the scan reads
    // too: its table, whatever the scan missed before it (text it misreads may hide a use of `A4S`).
    // So is a TableUtils drop's first argument, the table it drops (FIX-154 review round 2).
    for (const match of m.matchAll(WORD)) {
      const word = decodeEscapes(match[0]);
      if (!TABLE_CALLS.has(word) && !(word.startsWith("drop") && isDropName(word))) continue;
      // `function table(n)` declares it.
      if (!/(?<![\p{ID_Continue}$.])function\s*\*?\s*$/u.test(m.slice(Math.max(0, match.index - 16), match.index)))
        callArguments(match.index + match[0].length, out);
    }
    for (const key of [
      ...strings.filter((s) => TABLE_CALLS.has(s.value)),
      ...templates.filter((t) => t.holes.length === 0 && TABLE_CALLS.has(t.quasis[0] ?? "")),
    ]) {
      const close = skip(key.end);
      if (m[close] === "]") callArguments(close + 1, out);
    }
    // `Reflect.apply(f, this, [t])`: the first item of its third argument.
    for (const match of m.matchAll(REFLECT_APPLY)) {
      let k = skip(match.index + match[0].length);
      for (let i = 0; i < 2 && k < m.length; i++) {
        const close = argumentEnd(k);
        if (m[close] !== ",") break;
        k = skip(close + 1);
        if (i === 1 && m[k] === "[") out.push(skip(k + 1));
      }
    }
    if (helper.handedOut) everyExpression(out);
    return out;
  }

  /**
   * The table argument of a call of the value that ends at `end` (FIX-141): through parentheses
   * that close around it and `?.`, the call's first argument or the template it tags, the argument
   * after `this` of `.call`, `.apply` (its list's first item) or `.bind`, and the bound one's call.
   */
  function callArguments(end: number, out: number[]): void {
    let at = skip(end);
    while (m[at] === ")") at = skip(at + 1);
    if (m[at] === "?" && m[at + 1] === ".") at = skip(at + 2);
    if (m[at] === "(") out.push(skip(at + 1));
    else if (m[at] === "`") out.push(at);
    else if (m[at] === ".") {
      const method = wordAt(skip(at + 1));
      const paren = method === undefined ? -1 : skip(skip(at + 1) + method.length);
      if ((method !== "call" && method !== "apply" && method !== "bind") || m[paren] !== "(") return;
      let k = skip(paren + 1);
      for (let i = 0; k < m.length && m[k] !== ")"; i++) {
        if (i === 1) out.push(method === "apply" && m[k] === "[" ? skip(k + 1) : k);
        const close = argumentEnd(k);
        if (m[close] !== "," || i >= MAX_HELPER_ARGUMENTS) {
          k = close;
          break;
        }
        k = skip(close + 1);
      }
      if (method === "bind" && m[k] === ")" && m[skip(k + 1)] === "(") out.push(skip(skip(k + 1) + 1));
    }
  }

  /** The end of an argument that starts at `k`: the next `,` or closing bracket outside brackets. */
  function argumentEnd(k: number): number {
    let depth = 0;
    for (let at = k; at < m.length && at < k + MAX_OPERAND; at++) {
      const literal = stringAt.get(at) ?? templateAt.get(at);
      if (literal) {
        at = literal.end - 1;
        continue;
      }
      const c = m[at]!;
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) {
        if (depth === 0) return at;
        depth--;
      } else if (depth === 0 && (c === "," || c === ";")) return at;
    }
    return Math.min(m.length, k + MAX_OPERAND);
  }
  /** More values than the scan reads may be the helper's (see `everyExpression`): every listed table counts. */
  let everyTable = false;

  let helperRead: { tables: number[]; handedOut: boolean } | undefined;
  /**
   * The wrapper's `A4S` (FIX-141), read once. `A4S.table(…)` called in place (by `?.` too, or as a
   * tag) names its record's table, and a read or call of another member the wrapper defines hands
   * nothing out. Any other use may hand the helper to any name: `A4S` as a value or by a bracket
   * key, a member written (assigned, updated, deleted, bound), one the wrapper does not define
   * (the script's own, or its prototype's, gets `A4S` as `this`), `table` or `count` not called in
   * place, a member named `A4S` (of the global object, say), the word in a string, a template's
   * text or literals joined by `+`, the script's `arguments` outside its functions (the wrapper's
   * are `A4S`) or any function's read as a member, with `--raw` the global object as a value or by
   * a bracket key, and a prototype other than the script's own class's used otherwise than by a
   * read in place, as every object inherits from it. So may text the masker may misread hide one:
   * a slash it may read otherwise than the engine, or an XML literal. Names are read with their
   * escapes decoded; a value `typeof` reads alone is read for its type.
   */
  function helperUses(): { tables: number[]; handedOut: boolean } {
    if (helperRead) return helperRead;
    const tables: number[] = [];
    let handedOut =
      masked.ambiguousSlash === true ||
      XML_START.test(m) ||
      [...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings()].some(
        (text) => /\bA4S\b/.test(text) || PROTOTYPE_TEXT.test(text),
      );
    /** Whether the value from `start` to `end` is read by `typeof` alone: nothing goes on with it. */
    const typeOnly = (start: number, end: number): boolean => {
      const last = back(start - 1);
      return (
        last >= 5 && m.slice(last - 5, last + 1) === "typeof" && !/[\p{ID_Continue}$.]/u.test(m[last - 6] ?? " ") && !".[(?`".includes(m[skip(end)] ?? " ")
      );
    };
    for (const match of m.matchAll(WORD)) {
      if (handedOut) break;
      const name = decodeEscapes(match[0]);
      const start = match.index;
      const end = start + match[0].length;
      const before = back(start - 1);
      const isMember = m[before] === "." && m[before - 1] !== ".";
      // A function's own `arguments` hold what its call gives; the script's, or one read as a member, may be the wrapper's.
      if (name === "arguments") handedOut = isMember || !insideFunction(start);
      else if (PROTOTYPE_NAMES.has(name) || (name === "prototype" && !prototypeRead(start, end, isMember ? before : undefined))) handedOut = true;
      if (handedOut || (name !== "A4S" && !(options.raw && GLOBAL_OBJECT_NAMES.has(name)))) continue;
      if (isMember) {
        handedOut = name === "A4S";
        continue;
      }
      let dot = skip(end);
      if (m[dot] === "?" && m[dot + 1] === ".") dot++;
      const word = m[dot] === "." && m[dot + 1] !== "." ? wordAt(skip(dot + 1)) : undefined;
      if (word === undefined) {
        handedOut = !typeOnly(start, end);
        continue;
      }
      if (name !== "A4S") continue;
      const member = decodeEscapes(word);
      const memberEnd = skip(dot + 1) + word.length;
      if (!A4S_OWN_MEMBERS.has(member) || memberWritten(start, memberEnd)) {
        handedOut = true;
        continue;
      }
      if (!TABLE_CALLS.has(member)) continue;
      let call = skip(memberEnd);
      if (m[call] === "?" && m[call + 1] === ".") call = skip(call + 2);
      if (m[call] !== "(" && m[call] !== "`") handedOut = !typeOnly(start, memberEnd);
      else if (member === "table") tables.push(m[call] === "(" ? skip(call + 1) : call);
    }
    return (helperRead = { tables, handedOut });
  }

  /** Whether the member that stands from `start` to `end` is written there: assigned, updated, deleted, or bound by a pattern or a loop's head. */
  function memberWritten(start: number, end: number): boolean {
    WRITES_NAME.lastIndex = end;
    PLAIN_ASSIGN.lastIndex = end;
    if (WRITES_NAME.test(m) || PLAIN_ASSIGN.test(m)) return true;
    const before = back(start - 1);
    if ((m[before] === "+" || m[before] === "-") && m[before - 1] === m[before]) return true;
    return /(?<![\p{ID_Continue}$.])delete$/u.test(m.slice(Math.max(0, before - 6), before + 1)) || isBound(start, end) || isGroupWritten(start, end);
  }

  /**
   * Whether the `prototype` from `start` to `end` (a member after the `.` at `dot`) is the script's
   * own class's, or one read in place: a member that gives or defines nothing, and is not written.
   */
  function prototypeRead(start: number, end: number, dot: number | undefined): boolean {
    const owner = dot === undefined ? undefined : receiverBefore(dot);
    if (owner !== undefined && !owner.includes(".") && ownClass(owner)) return true;
    const next = skip(end);
    const word = m[next] === "." && m[next + 1] !== "." ? wordAt(skip(next + 1)) : undefined;
    return word !== undefined && !GIVES_OR_DEFINES.has(decodeEscapes(word)) && !memberWritten(start, skip(next + 1) + word.length);
  }

  /** Whether `name` is a class of the script's own: a function it declares, or a name it assigns only functions or `Class.create()` to. */
  function ownClass(name: string): boolean {
    if (ownFunctions.has(name)) return true;
    const sites = assignedAt.get(name);
    return sites !== undefined && !writtenOtherwise.has(name) && sites.every((at) => /^(?:function\b|Class\s*\.\s*create\s*\()/.test(m.slice(at, at + 24)));
  }

  /**
   * Where the helper may be any name (FIX-141): every value the script may give it, so every
   * expression the scan can tell the start of. After an opening bracket, a comma, a colon, a
   * choice's `?`, an assignment's `=`, an arrow's `=>` and the words that take an operand, and
   * each template a name or a call tags. Past MAX_HELPER_VALUES of them, every listed table
   * counts (see the caller).
   */
  function everyExpression(out: number[]): void {
    let count = 0;
    const add = (k: number): void => {
      // A declaration (`for (var i = 0; …)`) is no value; the values it assigns are read after their `=`.
      if (k >= m.length || DECLARES.has(wordAt(k) ?? "")) return;
      if (++count > MAX_HELPER_VALUES) everyTable = true;
      else out.push(k);
    };
    for (let k = 0; k < m.length && !everyTable; k++) {
      const c = m[k]!;
      if (c === "(" || c === "[" || c === ",") add(skip(k + 1));
      else if (c === ":" && m[k + 1] !== ":") add(skip(k + 1));
      else if (c === "?" && m[k + 1] !== "." && m[k + 1] !== "?" && m[k - 1] !== "?") add(skip(k + 1));
      else if (c === "=" && m[k + 1] !== "=" && !"=!<>".includes(m[k - 1] ?? " ")) add(skip(k + (m[k + 1] === ">" ? 2 : 1)));
      else if (c === "`" && templateAt.has(k) && /[\p{ID_Continue}$)\]]/u.test(m[back(k - 1)] ?? " ")) add(k);
    }
    for (const match of m.matchAll(OPERAND_WORDS)) add(skip(match.index + match[0].length));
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

  /** The class of `new <Class>(…)` that ends just before offset `dot` (`new GlideUpdateSet().set`), within a bounded look back. */
  function newBefore(dot: number): string | undefined {
    const close = back(dot - 1);
    if (m[close] !== ")") return undefined;
    // The `(` that the parentheses alone pair with it, within the look back (review round 5: a lookup).
    const open = parenOpenOf[close] ?? -1;
    if (open < 0 || open <= close - MAX_OPERAND) return undefined;
    // The dotted class name right before `(`, then `new` right before it.
    let k = back(open - 1);
    const names: string[] = [];
    while (names.length < MAX_CHAIN) {
      let start = k + 1;
      while (start > 0 && isWordChar(m[start - 1]!)) start--;
      const word = start <= k ? m.slice(start, k + 1) : "";
      if (word === "" || /^\d/.test(word)) return undefined;
      names.unshift(decodeEscapes(word));
      const before = back(start - 1);
      if (m[before] === "." && m[before - 1] !== ".") {
        k = back(before - 1);
        continue;
      }
      return before >= 2 && m.slice(before - 2, before + 1) === "new" && !isWordChar(m[before - 3] ?? " ") ? names.join(".") : undefined;
    }
    return undefined;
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
  const hit = (offset: number, rule: string, what: string, effect: string, table?: string): void => {
    // Each table a tier-X rule is about needs its own approval (B-260); a row of the never list has none, and one hit is enough.
    const key = table === undefined || NEVER_RULES.has(rule) ? `${offset}|${rule}` : `${offset}|${rule}|${table}`;
    const found = hits.get(key);
    if (!found) hits.set(key, { offset, rule, what, effects: [effect], ...(table !== undefined ? { table } : {}) });
    else if (!found.effects.includes(effect)) found.effects.push(effect);
  };

  interface UtilsCreation {
    /** Its tables, `[null]` for one made without a table; undefined where the scan cannot spell them. */
    tables: Array<string | null> | undefined;
    /** Where its table argument starts. */
    at: number | undefined;
    end: number;
  }
  /**
   * The TableUtils created at `k` (`new TableUtils('x_acme_tmp')`), as `creationAt` a record (review
   * round 4); undefined where the class may be another function.
   */
  function utilsCreationAt(k: number): UtilsCreation | undefined {
    if (wordAt(k) !== "new") return undefined;
    const chain = chainAt(k + "new".length);
    if (!chain || m[chain.end] !== "(" || stripGlobal(chain.name) !== "TableUtils") return undefined;
    const [root, ...members] = chain.name.split(".");
    if (isReplaced(root!) || isReplaced("TableUtils") || members.some((member) => rewrittenMembers.has(member))) return undefined;
    const close = brackets.get(chain.end);
    if (close === undefined) return undefined;
    const at = skip(chain.end + 1);
    return m[at] === ")" ? { tables: [null], at: undefined, end: close + 1 } : { tables: spelledTables(chain.end), at, end: close + 1 };
  }

  /** The TableUtils a plain variable holds, outside any `with`, when its every assignment creates one (as `variableRecord` a record). */
  function variableUtils(name: string): UtilsCreation[] | undefined {
    if (hasWith || name.includes(".")) return undefined;
    const sites = isPlain(name) ? (assignedAt.get(name) ?? []) : [];
    if (sites.length === 0 || sites.length > MAX_SPELLINGS) return undefined;
    const created = sites.map(utilsCreationAt);
    return created.every((c) => c !== undefined && isValueEnd(c.end)) ? (created as UtilsCreation[]) : undefined;
  }

  /** True for a TableUtils drop's name: a listed one, or one only the prefix row matches in a script that names the class. */
  function isDropName(name: string): boolean {
    return lookupBareMethod(name, namesClass).some((entry) => isTableDrop(entry) && (!entry.method.endsWith("*") || namesClass(entry.class)));
  }

  /**
   * A schema-changing method (`WRITE-SCHEMA`: `TableUtils`'s drops) named as a member, a key or a
   * bare word but not where the scan reads a call of it: through an optional call, parentheses,
   * `.bind`, `Reflect.apply`, a variable, a destructuring key, the prototype, or by its bare name
   * (inside `with`). It is reported as that rule, so `--force --write` does not send it under a
   * write's consent (B-035). A word only a prefix row matches (`dropdown`, `activated`) counts in a
   * script that names the row's class. A name in a plain string, such as a reflective read's key,
   * is not read.
   */
  function schemaNamed(offset: number, name: string, paren?: number): void {
    for (const entry of lookupBareMethod(name, namesClass)) {
      if (entry.rule !== "WRITE-SCHEMA" || (entry.method.endsWith("*") && !namesClass(entry.class))) continue;
      hit(offset, entry.rule, `${name} (named, not called)`, entry.effect);
      // A drop of a listed table is every write of it (FIX-154).
      if (isTableDrop(entry)) tableDropAt(offset, `${name} (named, not called)`, dropsExtensions(entry), paren, undefined, entry.method.endsWith("*"));
    }
  }

  /**
   * `executeNow` named where the scan reads no call of it on a receiver (taken into a variable,
   * handed to a function, a key, a bare name inside `with`): a run of a scheduled job, with its
   * tier, which may run a control's named job (FIX-154 review round 1), as a write method's name is
   * a write wherever it stands.
   */
  function jobNamed(offset: number, name: string): void {
    const entry = lookupBareMethod(name, namesClass).find((e) => e.rule === "EXEC-ASYNC-JOB" && e.method === "executeNow");
    if (!entry || entry.rule === null) return;
    hit(offset, entry.rule, `${name} (named, not called)`, entry.effect);
    jobRuns.push({ offset, what: `${name} (named, not called)` });
  }

  /** Writes of `sys_properties`, for the never list's property rows (B-019). */
  const propertyWrites: Array<{ offset: number; what: string }> = [];
  /** Writes that may be of a listed property: reported unless their line names one already. */
  const unseenWrites: Array<{ offset: number; what: string; unseen: UnseenName }> = [];
  /** Record writes the scan cannot tie to a table. */
  const untiedWrites: Array<{ offset: number; what: string }> = [];
  /** Every write the scan saw, for the never list's check of a script only the scan judges: `ops` absent for a property write. */
  const writes: Array<{ offset: number; what: string; ops?: readonly NeverOp[] }> = [];
  /** Runs of a scheduled job (`gs.executeNow(job)`), for a control's named records (FIX-154). */
  const jobRuns: Array<{ offset: number; what: string }> = [];
  /** FIX-273 review round 2: a key method named where the scan reads no call of it, whose arguments it does not read. */
  const keyMethodsUnread: Array<{ offset: number; how: string }> = [];
  /**
   * A key method named at `start`, where the scan reads no call of it on a record that may be one
   * of a control's named records (FIX-273 review round 2): taken without a call, called through
   * `call`, `apply` or a tag, or by its bare name inside `with`. A direct call is read where it is
   * made (`recordKeyWhy`). `GlideQuery.parse` counts as its own: on GlideQuery, or on any receiver
   * but an ECMAScript global's in a script that names GlideQuery.
   */
  function keyMethodUnread(start: number, raw: string, name: string, isMember: boolean, before: number): void {
    const call = callAfter(start + raw.length);
    if (!isMember) {
      if (hasWith && !declared.has(name) && call) keyMethodsUnread.push({ offset: start, how: `the ${name} it calls by its bare name inside with` });
      return;
    }
    if (call?.paren !== undefined) return;
    const dot = m[before - 1] === "?" ? before - 1 : before;
    const receiver = receiverBefore(dot);
    if (keyReceiverExempt(name, receiver)) return;
    if (!call && typeofOnly(start + raw.length, dot)) return;
    // Every record shares its methods (review round 3): one taken from a record of any table may run on a control's
    // named record. A value the scan cannot type counts where its method goes on as one, not where it is read as data.
    if (name !== "parse" && receiverTables(dot) === undefined && !call && !methodGoesOn(start + raw.length, dot)) return;
    keyMethodsUnread.push({ offset: start, how: call ? `the ${name} it calls through call, apply or a tag` : `the ${name} it takes without a call` });
  }

  /** A key method's receiver that holds no record's (FIX-273 review round 2): an ECMAScript global's, and for `parse` any but GlideQuery's. */
  function keyReceiverExempt(name: string, receiver: string | undefined): boolean {
    if (name === "parse")
      return !/^(?:global\.)?GlideQuery$/.test(receiver ?? "") && (receiver === undefined || /^(?:JSON|Date)$/.test(receiver) || !/\bGlideQuery\b/.test(m));
    return receiver !== undefined && serverGlobal(receiver.split(".")[0]!)?.id === "ecmascript";
  }

  /** A member that ends at `end`, of the operand before `dot`, read only for its type (`typeof r.queryNoDomain === 'function'`): it cannot run. */
  function typeofOnly(end: number, dot: number): boolean {
    const next = skip(end);
    if ((m[next] !== undefined && ".([`".includes(m[next]!)) || (m[next] === "?" && m[next + 1] === ".")) return false;
    const prev = back(operandStart(dot).head - 1);
    let from = prev;
    while (from > 0 && isWordChar(m[from - 1]!)) from--;
    return m.slice(from, prev + 1) === "typeof";
  }

  /**
   * Whether a member that ends at `end`, of the operand before `dot`, goes on as a method (FIX-273
   * review round 3): bound (`.bind`), handed to a call (an argument, `return`), stored (an array's
   * element, an object's value) or held in a variable the script calls, also as a conditional's
   * branch or an operand of `||`, `??` or the right of `&&`, which give it on whole; not read as
   * data (`if (x.get)`, `x.get.length`, `typeof x.get`) nor held in one it never calls.
   */
  function methodGoesOn(end: number, dot: number): boolean {
    const next = skip(end);
    if (m[next] === "." && m[next + 1] !== "." && wordAt(skip(next + 1)) === "bind") return true;
    const closes = next >= m.length || isLineBreak(m[next]) || ",)]};".includes(m[next] ?? "");
    const flowsOn = m[next] === ":" || (m[next] === "|" && m[next + 1] === "|") || (m[next] === "?" && m[next + 1] === "?");
    if (!closes && !flowsOn) return false;
    const head = operandStart(dot).head;
    const prev = back(head - 1);
    const c = m[prev];
    const wordEndingAt = (at: number): string => {
      let from = at;
      while (from > 0 && isWordChar(m[from - 1]!)) from--;
      return isWordChar(m[at] ?? " ") ? m.slice(from, at + 1) : "";
    };
    const handedAt = (paren: number): boolean => {
      const callee = back(paren - 1);
      const word = wordEndingAt(callee);
      return m[callee] === ")" || m[callee] === "]" || word === "return" || (word !== "" && !CALL_KEYWORDS.has(word));
    };
    const assignAt = (at: number): boolean => m[at] === "=" && !"=!<>".includes(m[at - 1] ?? " ") && m[at + 1] !== "=" && m[at + 1] !== ">";
    // `o.f = x.get` stores it; `f = x.get` holds it in a variable, which counts where the script calls it.
    const heldCalled = (assign: number): boolean => {
      const target = back(assign - 1);
      const held = wordEndingAt(target);
      if (held === "" || m[back(target - held.length)] === ".") return true;
      const escaped = held.replace(/\$/g, "\\$");
      return new RegExp(`(?<![\\w$.])${escaped}\\s*(?:\\(|\\.\\s*(?:call|apply|bind)\\s*\\()`).test(m);
    };
    if (flowsOn || c === "?" || (c === ":" && m[next] !== "," && m[next] !== "}") || (c === "|" && m[prev - 1] === "|") || (c === "&" && m[prev - 1] === "&")) {
      // Back past the whole expression, at its depth, to where its result goes; failing closed where that is unclear.
      let depth = 0;
      for (let at = head - 1; at >= 0; at--) {
        const ch = m[at]!;
        if (ch === ")" || ch === "]" || ch === "}") depth++;
        else if (ch === "(" || ch === "[" || ch === "{") {
          if (depth > 0) depth--;
          else return ch !== "(" || handedAt(at);
        } else if (depth > 0) continue;
        else if (ch === "," || ch === ";" || (ch === ">" && m[at - 1] === "=")) return true;
        else if (assignAt(at)) return heldCalled(at);
        else if (isWordChar(ch)) {
          const word = wordEndingAt(at);
          if (word === "return") return true;
          at -= word.length - 1;
        }
      }
      return true;
    }
    if (wordEndingAt(prev) === "return" || (c === ">" && m[prev - 1] === "=")) return true;
    if (c === "," || c === "[") return true;
    if (c === ":") return m[next] === "," || m[next] === "}";
    if (c === "(") return handedAt(prev);
    if (assignAt(prev)) return heldCalled(prev);
    return false;
  }
  /** Drops of a table and its extensions whose table the scan cannot show to be the customer's own (FIX-154). */
  const extensionDrops: Array<{ offset: number; what: string }> = [];
  /** Drops whose table the scan does not read (FIX-154 review round 1). */
  const untiedDrops: Array<{ offset: number; what: string }> = [];

  /**
   * A TableUtils drop (FIX-154): a write of every op of a table the scan cannot tell, refused where
   * the text names a listed one. Its table is read from the call's first argument, else from the
   * constructor's (`new TableUtils('x')`): a literal table's drop is every write of it, each row
   * that names it, its records', preferences' and properties' too (review round 1). A drop whose
   * table the scan does not read is judged where the text names `sys_properties` or a table of a
   * control's named records. A drop of a table and its extensions whose tables the scan does not
   * read as the customer's own (`x_`, `u_`) is also one of every listed table. `paren`: the call's
   * `(`, `dot` the `.` before the method; no `paren` where the scan reads no argument (through
   * `.call` or `.apply`, or a name taken without a call), whose drop of extensions counts as one
   * of every listed table, but for a word only the prefix row matches named where the scan reads
   * no call of it (`prefix`, such as a key `dropdown`). `own`: the receiver's name and the table it
   * is made with, where the scan reads it (`tu = new TableUtils('x')`), for a drop without a table
   * argument. A drop whose table the scan does not tie as it ties a record's (B-036: an argument
   * or a TableUtils made right there, or a plain variable's every one, outside any `with`) is
   * FIX-159's untied write (review rounds 3 and 4), refused whatever the flags: it deletes every
   * record of a table the scan cannot tell.
   */
  function tableDropAt(
    offset: number,
    what: string,
    extensions: boolean,
    paren: number | undefined,
    dot: number | undefined,
    prefix: boolean,
    own?: { name: string | undefined; table: string | null },
  ): void {
    writes.push({ offset, what, ops: NEVER_OPS });
    /** The names the never list reads for the table: a spelling too many is the strict side. */
    let tables: string[] | undefined;
    /** The tables the scan ties the drop to, as a record's (review round 4). */
    let tied: Array<string | null> | undefined;
    /** Where the table is spelled, when the scan reads that: the call's first argument, else the constructor's (or each of a variable's). */
    let spelledAt: number[] = [];
    if (paren !== undefined) {
      const literals = (at: number): string[] | undefined => {
        spelledAt = [at];
        const { spellings } = spellExpression(at, 0);
        return spellings.length > 0 && spellings.every((sp) => sp.every((part) => part !== null)) ? spellings.map((sp) => sp.join("")) : undefined;
      };
      const argument = skip(paren + 1);
      if (m[argument] !== ")") {
        tables = literals(argument);
        tied = spelledTables(paren);
      } else if (dot !== undefined) {
        const close = back(dot - 1);
        const open = m[close] === ")" ? (parenOpenOf[close] ?? -1) : -1;
        if (open >= 0 && m[skip(open + 1)] !== ")") tables = literals(skip(open + 1));
        else if (typeof own?.table === "string") tables = [own.table];
        // The TableUtils' own table: one made right before the dot, else the plain variable's every one.
        const start = chainStart(dot);
        const created = start === undefined ? undefined : utilsCreationAt(start);
        const held = created ? (skip(created.end) === dot ? [created] : undefined) : own?.name !== undefined ? variableUtils(own.name) : undefined;
        if (held && !created) spelledAt = held.flatMap((c) => (c.at === undefined ? [] : [c.at]));
        tied = held?.every((c) => c.tables !== undefined) ? [...new Set(held.flatMap((c) => c.tables!))] : undefined;
      }
    }
    if (tied?.includes(null)) tied = undefined;
    if (tied && !tables) tables = tied as string[];
    else if (tied) tables = [...new Set([...tables!, ...(tied as string[])])];
    if (tables)
      for (const table of tables) for (const h of neverDropHits(table, place)) hit(offset, h.row.rule, `${what} on ${table}`, neverDropEffect(table, h));
    // FIX-287: every op of a table whose hierarchy the run does not know, as a write of it; one the scan does not tie, the coarse check's.
    for (const table of tables ?? [])
      for (const op of NEVER_OPS)
        for (const h of neverHierarchyUnknownHits(table, op, place)) hierarchyWrites.push({ offset, what: `${what} on ${table}`, ops: NEVER_OPS, table, h });
    if (tied) typedAt.add(offset);
    if (!tied && !prefix) {
      hit(offset, UNRESOLVED_TABLE_RULE, what, unresolvedTableEffect(NEVER_OPS));
      untiedDrops.push({ offset, what });
      // In a script that names sys_properties, it may drop every property (FIX-048's check of a write it ties to no table).
      untiedWrites.push({ offset, what });
    }
    if (!extensions || (paren === undefined && prefix)) return;
    // A table built in parts whose every spelling starts with the customer's prefix is the customer's own (review round 3).
    if (!tables && spelledAt.length > 0 && spellsCustomerOnly(scannedNames(masked, spelledAt))) return;
    if (!tables || !tables.every(isCustomerTable)) extensionDrops.push({ offset, what });
  }

  /**
   * A property write: each name the scan can spell for it, against the property rows. The scan knows
   * neither scopes nor the order a script runs in, so only a name that stands there as a literal, or
   * as literals joined by `+`, is known not to be a listed one (FIX-048).
   */
  function propertyWrite(offset: number, what: string, paren: number | undefined, judged = true): void {
    writes.push({ offset, what });
    propertyName(offset, what, paren);
    if (!judged) return;
    if (paren === undefined || literalsAt(skip(paren + 1)) === undefined) unseenProperty(offset, what, "name");
  }

  /** A write that may be one of a listed property, for all the scan can tell (FIX-048). */
  function unseenProperty(offset: number, what: string, unseen: UnseenName): void {
    unseenWrites.push({ offset, what, unseen });
  }

  /** Each name the scan can spell for a property write's first argument, against the property rows. */
  function propertyName(offset: number, what: string, paren: number | undefined): void {
    if (paren === undefined) return;
    const { spellings, end } = spellExpression(skip(paren + 1), 0);
    if (m[skip(end)] !== "," && m[skip(end)] !== ")") return;
    for (const spelling of spellings) {
      const listed = spelling.every((part) => part !== null) ? neverPropertyHit(spelling.join("")) : undefined;
      if (listed) hit(offset, listed.row.rule, what, neverPropertyEffect(listed));
    }
  }

  // `set` as a member or a key may be GlideProperties.set however it is called or taken
  // (`o.set?.(…)`, `(o.set)(…)`, `var { set: s } = o`), and so may `o['set']` or a quoted key of
  // either property-write method: a property write for the check of a script only the scan judges,
  // as `setProperty` is anywhere (FIX-063).
  const keyBefore = (k: number): boolean => m[k] === "{" || m[k] === ",";
  for (const match of m.matchAll(WORD)) {
    const name = decodeEscapes(match[0]);
    if (!untypedPropertyMethods.has(name)) continue;
    const before = back(match.index - 1);
    const after = m[skip(match.index + match[0].length)];
    const member = m[before] === "." && m[before - 1] !== ".";
    if (member || (keyBefore(before) && (after === ":" || after === "," || after === "}" || after === "="))) writes.push({ offset: match.index, what: name });
  }
  for (const s of strings) {
    if (s.value !== "setProperty" && !untypedPropertyMethods.has(s.value)) continue;
    const before = back(s.start - 1);
    const after = m[skip(s.end)];
    if ((m[before] === "[" && after === "]") || (keyBefore(before) && after === ":")) writes.push({ offset: s.start, what: s.value });
  }
  // A schema-changing method under a quoted key (`{ 'drop': d } = tu`) or a quoted member name
  // (`tu['drop']`), which may take it without a call (B-035).
  for (const s of strings) {
    const before = back(s.start - 1);
    const after = m[skip(s.end)];
    if ((m[before] === "[" && after === "]") || (keyBefore(before) && after === ":")) {
      schemaNamed(s.start, s.value);
      jobNamed(s.start, s.value);
    }
    // FIX-273 review round 2: a key method named in brackets (`g['addQuery'](…)`), whose call's arguments the scan does not read.
    if (m[before] === "[" && after === "]" && SCAN_KEY_METHODS.has(s.value))
      keyMethodsUnread.push({ offset: s.start, how: `the ${s.value} it names in brackets` });
  }

  /** The never list's rows for a record write the scan found (B-019). */
  function neverWrite(offset: number, what: string, ops: readonly NeverOp[], table: string): void {
    typedAt.add(offset);
    for (const op of ops) {
      for (const h of neverTableHits(table, op, place)) {
        // FIX-287: a table the run's knowledge has extend the matcher's own.
        const shown = h.via !== undefined ? `${table}, which extends ${h.pattern}` : table;
        hit(offset, h.row.rule, what, neverTableEffect(ops, shown, h.row.rule, isFieldMatcher(h.matcher)), table);
      }
      // FIX-287: a table whose hierarchy the run does not know.
      for (const h of neverHierarchyUnknownHits(table, op, place)) hierarchyWrites.push({ offset, what, ops, table, h });
    }
    if (normalizeNeverName(table) === "sys_properties") {
      propertyWrites.push({ offset, what });
      unseenProperty(offset, what, "row");
    }
    // A user preference record (B-259): the scan cannot tell which preference it names.
    if (normalizeNeverName(table) === NEVER_PREFERENCE_TABLE)
      preferenceRunTime(offset, what, "(a sys_user_preference record) whose name the scan cannot tell", table);
  }

  /** A preference write whose name the scan cannot tell (B-259): the matchers that take one fail closed. */
  function preferenceRunTime(offset: number, what: string, why: string, table?: string): void {
    for (const h of neverPreferenceRunTimeHits()) hit(offset, h.row.rule, what, neverPreferenceRunTimeEffect(h, why), table);
  }

  /** A preference method's write (`setPreference(name, …)`, B-259): each name the scan can spell; one it cannot spell in full fails closed. */
  function preferenceWrite(offset: number, what: string, paren: number | undefined): void {
    writes.push({ offset, what });
    if (paren === undefined) return preferenceRunTime(offset, what, "whose name the scan cannot read");
    const { spellings, end } = spellExpression(skip(paren + 1), 0);
    if (m[skip(end)] !== "," && m[skip(end)] !== ")") return preferenceRunTime(offset, what, "whose name the scan cannot read");
    for (const spelling of spellings) {
      if (spelling.some((part) => part === null)) {
        preferenceRunTime(offset, what, "whose name the scan cannot read");
        continue;
      }
      const listed = neverPreferenceHit(spelling.join(""));
      if (listed) hit(offset, listed.row.rule, what, neverPreferenceEffect(listed));
    }
  }

  /** A --file's parameter as the scan spells it (FIX-273): `A4S.params.<name>`, also trimmed, or a plain variable whose every assignment is one (none with --raw or `with`). */
  function isParamsText(text: string): boolean {
    const PARAMS_TEXT = /^A4S\s*\.\s*params\s*\.\s*([A-Za-z_$][\w$]*)(\s*\.\s*trim\s*\(\s*\))?$/;
    if (options.raw === true || hasWith || !trustOfScan().params) return false;
    // Of a --file the run gives, read whole, whose text is neither blank nor a javascript: value (review round 5). The scan
    // cannot tell that `trim` is the platform's, so a trimmed one is none.
    const given = (spelled: string): boolean => {
      const match = PARAMS_TEXT.exec(spelled);
      const file = match && match[2] === undefined && options.files && Object.hasOwn(options.files, match[1]!) ? options.files[match[1]!] : undefined;
      return file !== undefined && file.trim() !== "" && !spellsJavascript(file);
    };
    if (PARAMS_TEXT.test(text)) return given(text);
    if (!/^[A-Za-z_$][\w$]*$/.test(text) || !isPlain(text)) return false;
    const sites = assignedAt.get(text) ?? [];
    return sites.length > 0 && sites.every((k) => given(m.slice(k, expressionEnd(k)).trim()));
  }

  /**
   * Why the script chooses a record that may be one of a control's named records by a key it reads
   * at run time, or by a part of a key (FIX-273), as the scan reads the calls and assignments on a
   * record of those tables or one it cannot type: a load (`get`), a filter (`addQuery`,
   * `addOrCondition`, `where`, `orWhere`), an encoded query, a field set (`setValue`,
   * `setDisplayValue`, an element's setter, `setNewGuidValue`), and an assignment of a key on a
   * record it types. A key it spells is known, and so is a --file's parameter; anything else is
   * read at run time. The first reason, or undefined;
   * the texts of the keys and encoded queries it spells go to `keyTexts`, whose sys_ids `before()` reads.
   */
  function recordKeyWhy(keyTexts: string[]): string | undefined {
    let runTime: string | undefined;
    let part: string | undefined;
    const argsAt = (paren: number): Array<{ start: number; end: number }> => {
      const out: Array<{ start: number; end: number }> = [];
      let k = skip(paren + 1);
      for (let i = 0; i < 4 && k < m.length && m[k] !== ")"; i++) {
        const end = argumentEnd(k);
        out.push({ start: k, end });
        if (m[end] !== ",") break;
        k = skip(end + 1);
      }
      return out;
    };
    /** The strings an argument always is, as the scan spells it; undefined when a part is not known. */
    const spelled = (arg: { start: number; end: number } | undefined): string[] | undefined => {
      if (!arg) return undefined;
      const { spellings, end } = spellExpression(arg.start, 0);
      if (skip(end) !== arg.end || spellings.some((spelling) => spelling.some((piece) => piece === null))) return undefined;
      return spellings.map((spelling) => spelling.join(""));
    };
    const textOf = (arg: { start: number; end: number } | undefined): string | undefined => {
      const texts = spelled(arg);
      return texts && texts.length === 1 ? texts[0] : undefined;
    };
    /** A key argument: a literal (a `javascript:` value the instance evaluates is read at run time) or a --file's parameter; another record's sys_id is read at run time (review round 5). */
    const keyKind = (arg: { start: number; end: number } | undefined): "known" | "javascript" | "runTime" => {
      if (!arg) return "runTime";
      // A list of keys (GlideQuery's `where(f, 'IN', [a, b])`): each of them.
      if (m[arg.start] === "[" && brackets.get(arg.start) !== undefined && skip(brackets.get(arg.start)! + 1) >= arg.end) {
        const kinds = arrayElementsOnScan(arg.start).map(keyKind);
        return kinds.length === 0 || kinds.includes("runTime") ? "runTime" : kinds.includes("javascript") ? "javascript" : "known";
      }
      const texts = spelled(arg);
      if (texts !== undefined) {
        keyTexts.push(...texts);
        return texts.some((text) => spellsJavascript(text)) ? "javascript" : "known";
      }
      return isParamsText(m.slice(arg.start, arg.end).trim()) ? "known" : "runTime";
    };
    const noteKey = (arg: { start: number; end: number } | undefined, how: string): void => {
      const kind = keyKind(arg);
      if (kind === "javascript") runTime ??= `${how}, a javascript: value the instance evaluates`;
      else if (kind === "runTime") runTime ??= how;
    };
    const noteQuery = (arg: { start: number; end: number } | undefined, tables: ReadonlyArray<string | null>): void => {
      const texts = spelled(arg);
      if (texts === undefined) {
        const text = arg ? m.slice(arg.start, arg.end).trim() : "";
        if (!arg || !isParamsText(text)) {
          runTime ??= "an encoded query the scan cannot read";
          return;
        }
        // A --file's encoded query: its parts from the file's text (every file's, where the scan cannot tell which).
        const name = /^A4S\s*\.\s*params\s*\.\s*([A-Za-z_$][\w$]*)/.exec(text)?.[1];
        const files = options.files ?? {};
        for (const file of name !== undefined ? (Object.hasOwn(files, name) ? [files[name]!] : []) : Object.values(files)) {
          const reason = recordQueryReason(file.trim(), tables);
          if (reason?.kind === "part") part ??= reason.why;
          else if (reason?.kind === "runTime") runTime ??= reason.why;
        }
        return;
      }
      keyTexts.push(...texts);
      for (const text of texts) {
        const reason = recordQueryReason(text, tables);
        if (reason?.kind === "part") part ??= reason.why;
        else if (reason?.kind === "runTime") runTime ??= reason.why;
      }
    };
    /** The keys of an object literal a GlideQuery write gives the record: each key field's value; a spread or a computed key may be any. */
    const noteObject = (open: number, tables: ReadonlyArray<string | null>): void => {
      for (let k = skip(open + 1), i = 0; i < 64 && k < m.length && m[k] !== "}"; i++) {
        const quoted = stringAt.get(k);
        const word = quoted ? undefined : wordAt(k);
        const key = quoted ? quoted.value : word !== undefined ? decodeEscapes(word) : undefined;
        const colon = skip(quoted ? quoted.end : k + (word?.length ?? 0));
        if (key === undefined || m[colon] !== ":") {
          runTime ??= "the fields of an object the scan cannot read";
          return;
        }
        const start = skip(colon + 1);
        const end = argumentEnd(start);
        if (tables.some((table) => isNeverRecordKey(table, key))) noteKey({ start, end }, `the ${key} it gives it`);
        if (m[end] !== ",") return;
        k = skip(end + 1);
      }
    };
    const CALL =
      /\.\s*(get|addQuery|addOrCondition|addCondition|where|orWhere|addNotNullQuery|addNullQuery|whereNotNull|orWhereNotNull|whereNull|orWhereNull|addEncodedQuery|applyEncodedQuery|query|_query|queryNoDomain|parse|setValue|setDisplayValue|setNewGuidValue|insert|update|updateMultiple|insertOrUpdate)\s*\(/g;
    for (const match of m.matchAll(CALL)) {
      const method = match[1]!;
      const dot = match.index;
      const paren = match.index + match[0].length - 1;
      // `GlideQuery.parse(table, query)`: a GlideQuery of that table, chosen by that encoded query (review round 1); in a
      // script that names GlideQuery, `parse` on any receiver but an ECMAScript global's, which may hold the class.
      if (method === "parse") {
        const receiver = receiverBefore(dot);
        if (!/^(?:global\.)?GlideQuery$/.test(receiver ?? "") && (receiver === undefined || /^(?:JSON|Date)$/.test(receiver) || !/\bGlideQuery\b/.test(m)))
          continue;
        const parseArgs = argsAt(paren);
        const named = spelled(parseArgs[0]);
        const parsed = named === undefined ? [null] : named.filter((table) => isNeverRecordTable(table));
        if (parsed.length > 0 && parseArgs.length >= 2) noteQuery(parseArgs[1], parsed);
        continue;
      }
      const typed = namedTables(dot);
      // A record the scan types to another table is none of them.
      if (typed !== undefined && !typed.some((table) => isNeverRecordTable(table))) continue;
      const tables: Array<string | null> = typed === undefined ? [null] : typed.filter((table) => isNeverRecordTable(table));
      const args = argsAt(paren);
      const keyAt = (i: number): boolean | undefined => {
        const field = textOf(args[i]);
        return field === undefined ? undefined : tables.some((table) => isNeverRecordKey(table, field));
      };
      /** A text search on the field argument `i`, which may match a part of a name, in any case (review round 1). */
      const searched = (i: number): boolean => {
        const field = textOf(args[i]);
        if (field === undefined || !isNeverTextSearchField(field)) return false;
        part ??= `a text search (${field.trim()}), which may match a part of a name`;
        return true;
      };
      if (method === "get" && args.length === 1) {
        if (typed !== undefined) noteKey(args[0], "the sys_id it loads it by");
        continue;
      }
      if ((method === "get" || method === "setValue" || method === "setDisplayValue") && args.length >= 2) {
        if (method === "get" && searched(0)) continue;
        const key = keyAt(0);
        if (key === undefined) runTime ??= "a field the scan cannot read";
        else if (key) noteKey(args[1], method === "get" ? `the ${textOf(args[0])} it loads it by` : `the ${textOf(args[0])} it gives it`);
        continue;
      }
      // A run of the query takes `addQuery`'s filter when it is given one (review round 2).
      if (SCAN_QUERY_RUNS.has(method) && args.length === 0) continue;
      if (
        (method === "addQuery" ||
          method === "addOrCondition" ||
          method === "addCondition" ||
          method === "where" ||
          method === "orWhere" ||
          SCAN_QUERY_RUNS.has(method)) &&
        args.length >= 2
      ) {
        if (searched(0)) continue;
        const key = keyAt(0);
        if (key === false) continue;
        if (key === undefined) {
          runTime ??= "a filter on a field the scan cannot read";
          continue;
        }
        const op = args.length >= 3 ? textOf(args[1]) : "=";
        if (op === undefined) runTime ??= `a filter on its ${textOf(args[0])} whose operator the scan cannot read`;
        else if (neverRecordKeyOperator(op) === "part") part ??= `a filter on its ${textOf(args[0])} with the operator ${op.trim()}`;
        else if (neverRecordKeyOperator(op) === "whole") noteKey(args[args.length - 1], `the ${textOf(args[0])} it selects it by`);
        continue;
      }
      // `addNotNullQuery(f)` is `f ISNOTEMPTY`, `addNullQuery(f)` is `f ISEMPTY`, as GlideQuery's `whereNotNull` and `whereNull` are (review round 1).
      const emptiness = NEVER_NULL_FILTERS.get(method);
      if (emptiness !== undefined) {
        if (args.length === 0 || searched(0)) continue;
        const key = keyAt(0);
        if (key === undefined) runTime ??= "a filter on a field the scan cannot read";
        else if (key && neverRecordKeyOperator(emptiness) === "part") part ??= `a filter on its ${textOf(args[0])} with ${method} (${emptiness})`;
        continue;
      }
      if (((method === "addQuery" || SCAN_QUERY_RUNS.has(method)) && args.length === 1) || method === "addEncodedQuery" || method === "applyEncodedQuery") {
        noteQuery(args[0], tables);
        continue;
      }
      if (method === "setNewGuidValue" && typed !== undefined) {
        noteKey(args[0], "the sys_id it gives it");
        continue;
      }
      // A GlideQuery write's object (`insert({ group: v })`): its keys; another object the scan cannot read on a query of such a table may give any.
      if (method === "insert" || method === "update" || method === "updateMultiple" || method === "insertOrUpdate") {
        if (args.length === 0) continue;
        if (m[args[0]!.start] === "{") noteObject(args[0]!.start, tables);
        else if (
          typed !== undefined &&
          /^new\s+GlideQuery\b/.test(m.slice(chainStart(dot) ?? dot, (chainStart(dot) ?? dot) + 24)) &&
          !stringAt.has(args[0]!.start)
        )
          runTime ??= "the fields of an object the scan cannot read";
        continue;
      }
      // An element's setter on a key of a record the scan types: `m.group.setValue(v)`.
      if ((method === "setValue" || method === "setDisplayValue") && args.length === 1) {
        const end = back(dot - 1);
        const field = wordAt(end) === undefined ? receiverBefore(dot)?.split(".").pop() : undefined;
        const name = field ?? receiverBefore(dot)?.split(".").pop();
        const ownerDot = name === undefined ? -1 : back(end - name.length);
        const owner = ownerDot >= 0 && m[ownerDot] === "." ? receiverTables(ownerDot) : undefined;
        if (name !== undefined && owner?.some((table) => isNeverRecordTable(table) && isNeverRecordKey(table, name)))
          noteKey(args[0], `the ${name} it gives it`);
      }
    }
    // An assignment of a key of a record the scan types: `m.group = v`.
    for (const match of m.matchAll(MEMBER_WORD)) {
      const field = decodeEscapes(match[1]!);
      const after = skip(match.index + match[0].length);
      if (m[after] !== "=" || m[after + 1] === "=" || m[after + 1] === ">") continue;
      const typed = receiverTables(match.index);
      if (!typed || !typed.some((table) => isNeverRecordTable(table) && isNeverRecordKey(table, field))) continue;
      const start = skip(after + 1);
      noteKey({ start, end: expressionEnd(start) }, `the ${field} it gives it`);
    }
    // Review round 2: a key method named where the scan reads no call of it, and a member by a name it cannot spell, which may be one.
    if (keyMethodsUnread.length > 0) runTime ??= `${keyMethodsUnread[0]!.how}, whose arguments the scan does not read`;
    // A member in brackets counts where it is called or handed on (`g[k](…)`, `f(g[k])`), not where it is read as data.
    const unreadMethod = unspelledMembers.some((offset) => {
      const brackets = bracketsOf.get(offset);
      if (!brackets) return true;
      const after = skip(brackets[1] + 1);
      return callAfter(brackets[1] + 1) !== undefined || m[after] === "," || m[after] === ")";
    });
    if (unreadMethod) runTime ??= "a member by a name the scan cannot spell, which may be a filter or a field set";
    return runTime !== undefined
      ? `that chooses such a record by a key it reads at run time (${runTime})`
      : part !== undefined
        ? `that chooses such a record by a part of a key (${part})`
        : undefined;
  }

  /**
   * Why a record write or a run of a scheduled job of the script may be of a control's named record
   * that no literal and no --file key pins (FIX-273's step 4, its draft control-records-unpinned
   * folded in by the lead's call of 19:30). In a script the analyzer cannot parse, no form pins a
   * record (review round 5, the lead's call of 02:10): each write the scan may tie to a table of the
   * named records, or cannot tie to a table, counts, and so does each run of a job.
   */
  function unpinnedOnScan(): string | undefined {
    const counted =
      writes.some((write) => write.ops !== undefined && writeMayBeNamedOnScan(write.offset)) ||
      jobRuns.some((run) => {
        // A run named in a javascript: value's script: that script is judged as one, its own job's key with it (FIX-113).
        const named = stringAt.get(run.offset);
        return !(run.what === "executeNow (named)" && named !== undefined && spellsJavascript(named.value));
      });
    return counted ? "a script the analyzer cannot parse, where no form pins a record: make it parse, and name the record by a literal or a --file" : undefined;
  }

  /** The elements of the array literal whose `[` is at `open`, at most 64; one the scan cannot bound ends the list as a hole. */
  function arrayElementsOnScan(open: number): Array<{ start: number; end: number }> {
    const out: Array<{ start: number; end: number }> = [];
    const close = brackets.get(open) ?? open;
    for (let k = skip(open + 1), i = 0; i < 64 && k < close; i++) {
      const end = argumentEnd(k);
      if (end <= k || end > close) return [];
      out.push({ start: k, end });
      if (m[end] !== ",") break;
      k = skip(end + 1);
    }
    return out;
  }

  /** The arguments of the call whose `(` is at `paren`, at most 4. */
  function callArgsOnScan(paren: number): Array<{ start: number; end: number }> {
    const out: Array<{ start: number; end: number }> = [];
    for (let k = skip(paren + 1), i = 0; i < 4 && k < m.length && m[k] !== ")"; i++) {
      const end = argumentEnd(k);
      out.push({ start: k, end });
      if (m[end] !== ",") break;
      k = skip(end + 1);
    }
    return out;
  }

  /** The start of the word that ends at `end`. */
  function wordStartBefore(end: number): number {
    let from = end;
    while (from > 0 && isWordChar(m[from - 1]!)) from--;
    return from;
  }

  /** Whether the record write at `offset` (its method's name) may be of a table of a control's named records: not where the scan types its record to other tables only. */
  function writeMayBeNamedOnScan(offset: number): boolean {
    const before = back(offset - 1);
    const word = wordAt(offset);
    if (m[before] !== "." || m[before - 1] === ".") {
      // A multiple write the script makes (`new GlideMultipleUpdate(t)`), of the tables it spells.
      const newAt = wordStartBefore(before);
      if (word === undefined || !SCAN_MULTIPLE_WRITES.has(word) || wordAt(newAt) !== "new" || newAt + "new".length !== before + 1) return true;
      const paren = skip(offset + word.length);
      const tables = m[paren] === "(" ? spelledTables(paren) : undefined;
      return tables === undefined || tables.some((table) => isNeverRecordTable(table));
    }
    const dot = m[before - 1] === "?" ? before - 1 : before;
    if (word === undefined || callAfter(offset + word.length)?.paren === undefined) return true;
    // The wrapper's own write helper (`A4S.mustUpdate(gr)`) writes the record it is given.
    if ((word === "mustUpdate" || word === "mustInsert") && receiverBefore(dot) === "A4S" && !isReplaced("A4S") && !helperInDoubt()) {
      const arg = callArgsOnScan(skip(offset + word.length))[0];
      const name = arg ? wordAt(arg.start) : undefined;
      if (!arg || name === undefined || skip(arg.start + name.length) !== arg.end) return true;
      const record = variableRecord(decodeEscapes(name));
      return !record || record.query || record.tables.some((table) => isNeverRecordTable(table));
    }
    const tables = namedTables(dot);
    return tables === undefined || tables.some((table) => isNeverRecordTable(table));
  }

  /** The part of a never message for a write no literal key pins (FIX-273). */
  function unpinnedHow(why: string | undefined): string | undefined {
    return why === undefined ? undefined : `that does not pin such a record by a literal or a --file's key (${why})`;
  }

  /** Members of receivers the scan cannot type, whose name a call matcher of a class has (B-259). */
  const untypedRefs: Array<{ offset: number; method: string }> = [];
  /** Computed calls and calls through `.call`, `.apply` or `.bind`: any method of any object (B-259). */
  const anyMethodCalls: number[] = [];

  /**
   * A receiver the scan types as a known class or object (review round 1): a variable whose every
   * assignment is `new` of a class or global a catalogue or the server globals name, or such a
   * global itself (`gs`, `GlideProperties`, `sn_ws.RESTMessageV2`). A parameter, a catch or loop
   * variable, a member path (`o.u`, `this.u`), `new` of a local alias or of a script include, and
   * anything else, may be any object.
   */
  function knownReceiver(receiver: string | undefined, receivers: readonly Receiver[]): boolean {
    if (receiver === undefined) return false;
    // An ECMAScript built-in (`JSON`, `Math`): its members are its own.
    if (receivers.length === 0) return true;
    if (!receiver.includes(".") && writtenOtherwise.has(receiver)) return false;
    return receivers.every((r) => {
      if (r.name === undefined) return false;
      if (knownClass(r.name) !== undefined || CATALOGUE.globals.some((e) => e.name === r.name) || CATALOGUE.methods.some((e) => e.class === r.name))
        return true;
      return !r.name.includes(".") && serverGlobal(r.name) !== undefined;
    });
  }

  // Class words (B-259, review round 3): any member of a namespace, or of a local that spells one,
  // counts on any use; a member of any other value, in any case, or a local holding one, counts on
  // any use the scan cannot read as data (FIX-110). Each structure below is built in one pass, or
  // once per word, so that the scan stays linear (B-209, review round 5): a walk the reads below
  // take is a lookup.

  const n = m.length;
  /** How far a pattern or a parenthesised part is read from where it starts; an expression is read whole (review round 8). */
  const REACH = MAX_OPERAND * 4;

  // Bracket pairs, of any kind against any kind as the walks count them, braces alone as a block's
  // end counts them, and parentheses alone as `newBefore` counts them; the next `{` from each offset.
  const closeOf = new Int32Array(n).fill(-1);
  const openOf = new Int32Array(n).fill(-1);
  const braceClose = new Int32Array(n).fill(-1);
  const parenOpenOf = new Int32Array(n).fill(-1);
  const nextBrace = new Int32Array(n + 1).fill(n);
  {
    const opens: number[] = [];
    const braces: number[] = [];
    const parens: number[] = [];
    for (let at = 0; at < n; at++) {
      const c = m.charCodeAt(at);
      if (c === 0x28 || c === 0x5b || c === 0x7b) {
        opens.push(at);
        if (c === 0x7b) braces.push(at);
        if (c === 0x28) parens.push(at);
      } else if (c === 0x29 || c === 0x5d || c === 0x7d) {
        const open = opens.pop();
        if (open !== undefined) {
          closeOf[open] = at;
          openOf[at] = open;
        }
        const brace = c === 0x7d ? braces.pop() : undefined;
        if (brace !== undefined) braceClose[brace] = at;
        const paren = c === 0x29 ? parens.pop() : undefined;
        if (paren !== undefined) parenOpenOf[at] = paren;
      }
    }
    for (let at = n - 1; at >= 0; at--) nextBrace[at] = m.charCodeAt(at) === 0x7b ? at : nextBrace[at + 1]!;
  }

  /** The offset of the bracket that closes the one at `open`, or -1 (within the reach). */
  function matchingClose(open: number): number {
    const close = closeOf[open] ?? -1;
    return close >= 0 && close < open + REACH ? close : -1;
  }

  /** The offset of the brace that closes the block opening at `open`, or the script's end. */
  function blockEnd(open: number): number {
    const close = braceClose[open] ?? -1;
    return close >= 0 ? close : n;
  }

  /** The offset of the bracket that opens the one that closes at `close`, or -1 (within the reach). */
  function matchingOpen(close: number): number {
    const open = openOf[close] ?? -1;
    return open >= 0 && open > close - REACH ? open : -1;
  }

  // Where the expression that starts at each offset ends, from the script's end back: a literal is
  // passed whole, a bracket of any kind opens or closes a level, and the expression ends at the
  // first closing bracket, `,` or `;`, or line break no operator continues, at its own level.
  // `endAt` holds that place, `closeAt` the first closing bracket at the level; -1 for none.
  const endAt = new Int32Array(n + 1).fill(-1);
  const closeAt = new Int32Array(n + 1).fill(-1);
  /** Where the string literal that starts at each offset ends; -1 where none starts. */
  const stringEnd = new Int32Array(n).fill(-1);
  for (const s of strings) if (s.start < n) stringEnd[s.start] = s.end;
  {
    const literalEnd = new Int32Array(n).fill(-1);
    for (const t of templates) if (t.start < n) literalEnd[t.start] = Math.min(t.end, n);
    for (const s of strings) if (s.start < n) literalEnd[s.start] = Math.min(s.end, n);
    const isSpaceCode = (c: number): boolean => c === 0x20 || (c >= 0x09 && c <= 0x0d) || (c > 0x7f && isSpace(String.fromCharCode(c)));
    // The last character before each offset that is not a space (`back`).
    const before = new Int32Array(n + 1).fill(-1);
    for (let at = 0; at < n; at++) before[at + 1] = isSpaceCode(m.charCodeAt(at)) ? before[at]! : at;
    let after = n;
    for (let at = n - 1; at >= 0; at--) {
      const c = m.charCodeAt(at);
      const skipTo = literalEnd[at]!;
      if (skipTo >= 0) {
        endAt[at] = endAt[skipTo]!;
        closeAt[at] = closeAt[skipTo]!;
      } else if (c === 0x29 || c === 0x5d || c === 0x7d) {
        endAt[at] = at;
        closeAt[at] = at;
      } else if (c === 0x28 || c === 0x5b || c === 0x7b) {
        const close = closeAt[at + 1]!;
        endAt[at] = close < 0 ? -1 : endAt[close + 1]!;
        closeAt[at] = close < 0 ? -1 : closeAt[close + 1]!;
      } else if (c === 0x2c || c === 0x3b || (isLineBreak(m[at]) && !CONTINUES.test(m[after] ?? "") && !CONTINUES.test(m[before[at]!] ?? ""))) {
        endAt[at] = at;
        closeAt[at] = closeAt[at + 1]!;
      } else {
        endAt[at] = endAt[at + 1]!;
        closeAt[at] = closeAt[at + 1]!;
      }
      if (!isSpaceCode(c)) after = at;
    }
  }

  /**
   * The end of the expression that starts at offset `k`: the next `,` or `;`, a closing bracket, or
   * a line break no operator continues, outside brackets; the script's end when none comes. Read
   * whole, however long (review round 8): a value cut at the reach once hid a namespace behind a
   * long string, a deep `?:` or a long argument list, and the windows it bounds are read through
   * the words' running counts, not word by word.
   */
  function expressionEnd(k: number): number {
    const end = k >= 0 && k < n ? endAt[k]! : -1;
    return end >= 0 ? end : n;
  }

  /**
   * Where the operand whose member is read at `dot` starts (`f(a).b[0]` in `f(a).b[0].X`): back over
   * calls, indexes, tagged templates and dotted names. `capped` when the look back stops before it
   * finds the start: past MAX_CHAIN * 2 steps, or at a bracket whose opener it cannot find; the
   * operand may then be a namespace (review round 7).
   */
  function operandStart(dot: number): { head: number; capped: boolean } {
    let k = back(dot - 1);
    let head = k + 1;
    for (let steps = 0; steps < MAX_CHAIN * 2 && k >= 0; steps++) {
      if (m[k] === ")" || m[k] === "]") {
        const open = matchingOpen(k);
        if (open < 0) return { head, capped: true };
        head = open;
        k = back(open - 1);
        // A call's function or an indexed value goes on; a keyword or an operator ends the operand.
        if (!isWordChar(m[k] ?? " ") && m[k] !== ")" && m[k] !== "]" && !templateClosing.has(k)) return { head, capped: false };
        continue;
      }
      // A tagged template is its tag's call (FIX-108): the tag goes on.
      const tagged = taggedTemplateEndingAt(k);
      if (tagged !== undefined) {
        head = tagged;
        k = back(tagged - 1);
        continue;
      }
      let w = k;
      while (w >= 0 && isWordChar(m[w]!)) w--;
      if (w === k || OPERAND_KEYWORDS.has(m.slice(w + 1, k + 1))) return { head, capped: false };
      head = w + 1;
      const before = back(w);
      if (m[before] !== "." || m[before - 1] === ".") return { head, capped: false };
      k = back(before - 1);
    }
    return { head, capped: k >= 0 };
  }

  /**
   * The start of the template that closes at `k` when something tags it (`` tag`…` ``, `` f()`…` ``),
   * so that its value is the tag's call's (FIX-108); undefined for no template, or one nothing tags
   * (a string).
   */
  function taggedTemplateEndingAt(k: number): number | undefined {
    const template = templateClosing.get(k);
    if (!template) return undefined;
    const before = back(template.start - 1);
    if (before < 0) return undefined;
    // A closing brace may end a function expression that tags it (fail closed).
    if (m[before] === ")" || m[before] === "]" || m[before] === "}" || templateClosing.has(before)) return template.start;
    if (!isWordChar(m[before]!)) return undefined;
    let w = before;
    while (w >= 0 && isWordChar(m[w]!)) w--;
    return OPERAND_KEYWORDS.has(m.slice(w + 1, before + 1)) ? undefined : template.start;
  }

  /** True when the word ending just before offset `start` is `new`. */
  const newAt = (start: number): boolean => {
    const k = back(start - 1);
    return m.slice(Math.max(0, k - 2), k + 1) === "new" && !isWordChar(m[k - 3] ?? " ");
  };

  /** The template holes by where their code starts: a value alone there is written as text, unless a tag takes it (FIX-110). */
  const holeAt = new Map<number, TemplateParts>();
  for (const template of templates) for (const hole of template.holes) holeAt.set(skip(hole.start), template);

  /** The word that ends at offset `k`, if one does. */
  const wordEndingAt = (k: number): string | undefined => {
    if (k < 0 || !isWordChar(m[k] ?? " ")) return undefined;
    let from = k;
    while (from > 0 && isWordChar(m[from - 1]!)) from--;
    return m.slice(from, k + 1);
  };

  /**
   * What the script may do to the functions and roots a class-word member goes to as data
   * (FIX-110), read once, as the walk reads it: a member written by the name of a global a data
   * function hangs on (`this.gs = f`), any member of `gs` or `JSON` written, one written by a name
   * the scan cannot read on them or on what may be the global object (any value, where `this` or
   * `global` is handed on), `gs` or `JSON` handed on, a
   * reflective writer or `with` may replace a data function or `JSON.parse`; `A4S.params` holds the
   * run's parameters only where each `A4S` reads a member and `A4S.params` is read for a member of
   * it, never written below, and where the script calls no member of `A4S.params` nor of `A4S` but
   * the wrapper's own, and names neither `arguments`, `caller`, `__parent__`, `eval`, `Reflect`,
   * `Proxy` nor a writer of members, and has no `with` (FIX-159 review round 1, params-trust.ts's
   * test as far as the text tells: the scan cannot tell a function's own `arguments`). A
   * `javascript:` value's script that writes such a root or member, or a record class, does so for
   * the whole script, and the parameters are then not trusted either (FIX-156, as never.ts reads it).
   */
  /** `this` or `global` used otherwise than for a member of it: any value may then be the global object. Where it is first, or -1 (FIX-265). */
  const passesGlobalAt =
    /(?<![\w$.])(?:this|global|globalThis)(?:\s*\??\.\s*global(?:This)?)*(?![\w$])(?!\s*(?:\??\.|\[))/.exec(m)?.index ??
    strings.find((s) => /^global(?:This)?$/.test(s.value) && m[back(s.start - 1)] === "[")?.start ??
    -1;
  const passesGlobal = passesGlobalAt >= 0;
  let scanTrust: DataTrust | undefined;
  function trustOfScan(): DataTrust {
    if (scanTrust) return scanTrust;
    if (options.distrust) return (scanTrust = { calls: false, json: false, params: false, records: false, globals: false });
    // FIX-265: where the global object or a platform global may change first (the earliest offset of a change
    // below), which a held write of a query's script value names.
    let firstChange = -1;
    /** Notes a change at `index`, keeping the first; true, for the flag it sets. */
    const noted = (index: number): true => {
      if (index >= 0 && (firstChange < 0 || index < firstChange)) firstChange = index;
      return true;
    };
    /** The offset of the first match of `pattern`, or -1. */
    const firstMatch = (pattern: RegExp): number => new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "")).exec(m)?.index ?? -1;
    // A record class's name written (`this.GlideRecord = f`, `GlideRecord = f`): the type is no proof (review round 2).
    // Declared too (`function GlideRecord() {}`): the scan's set of declared names holds the assigned and written ones (review round 3).
    let recordClassWritten = false;
    for (const name of RECORD_CLASS_NAMES) {
      if (assignedAt.has(name)) recordClassWritten = noted(Math.min(...assignedAt.get(name)!));
      else if (declared.has(name)) recordClassWritten = noted(firstMatch(new RegExp(`(?<![\\w$.])${name}(?![\\w$])`)));
    }
    let replaced = false;
    if (hasWith) replaced = noted(firstMatch(/(?<![\w$.])with\s*\(/));
    for (const writer of [
      /(?<![\w$])(?:defineProperty|defineProperties|setPrototypeOf|__defineGetter__|__defineSetter__)(?![\w$])/,
      /(?<![\w$.])(?:Object\s*\.\s*assign|Reflect\s*\.\s*set)(?![\w$])/,
    ]) {
      const at = firstMatch(writer);
      if (at >= 0) replaced = noted(at);
    }
    const writes = (end: number): boolean => {
      WRITES_NAME.lastIndex = end;
      PLAIN_ASSIGN.lastIndex = end;
      return WRITES_NAME.test(m) || PLAIN_ASSIGN.test(m);
    };
    const owner = (receiver: string | undefined): string | undefined => (receiver === undefined ? undefined : stripGlobal(receiver));
    const mayBeGlobal = (receiver: string | undefined): boolean => receiver === "this" || receiver === "global" || receiver === "globalThis";
    // A member written below `A4S`, or below a value the scan cannot spell, may change the run's parameters;
    // so may what reaches them past a write (params-trust.ts): the script's own `arguments`, the wrapper's
    // function, a direct `eval`, a writer of members, `with`.
    let params = !declared.has("A4S") && !hasWith && !PARAMS_REACH.test(decodeEscapes(m)) && !strings.some((s) => PARAMS_REACH_KEY.test(s.value));
    // FIX-265: what may change the global object or a platform global, before a query's script value runs.
    // The names the script declares, by a keyword or as a parameter: its own (the scan tells no scope).
    const ownNames = new Set<string>();
    let firstOwn = -1;
    for (const match of m.matchAll(DECLARATION)) {
      ownNames.add(match[1]!);
      if (firstOwn < 0) firstOwn = match.index;
    }
    for (const pattern of OTHER_WRITES.slice(2, 6)) {
      for (const match of m.matchAll(pattern)) {
        for (const group of match.slice(1)) for (const name of bindingNames(group ?? "")) ownNames.add(name);
        if (firstOwn < 0 || match.index < firstOwn) firstOwn = match.index;
      }
    }
    /**
     * The names the scripts of the script's `javascript:` values name (review round 1): the scan tells no
     * scope, so a name declared somewhere may still be a global one of them reads or calls, and an
     * assignment to it, or to a member of it, may change what it reads, whatever the declarations.
     */
    const valueNames = new Set<string>();
    for (const text of [
      ...strings.filter((s) => hasKeyword(s.value)).map((s) => s.value),
      ...templates.flatMap((t) => (t.quasis.some(hasKeyword) ? t.quasis : [])),
      ...regexes.filter((r) => hasKeyword(r.pattern)).map((r) => r.pattern),
    ])
      for (const word of text.matchAll(FREE_WORD)) valueNames.add(decodeEscapes(word[0]));
    /** A name the script writes or gives a member to that may be the global object's: not its own, or with `--raw` any. */
    const notOwn = (name: string): boolean => options.raw === true || !ownNames.has(name) || isPlatformGlobal(name);
    /** True when the name at `index` is declared there (`var x = …`): the wrapper's function's own, or with `--raw` an own name above. */
    const declaredThere = (index: number): boolean => /(?<![\w$.])(?:var|let|const)\s+$/.test(m.slice(Math.max(0, index - 12), index));
    /** True when the value that starts at `k` is a function: `function …`, an arrow, `async` either. */
    const functionAt = (k: number): boolean => {
      const at = wordAt(k) === "async" ? skip(k + 5) : k;
      const word = wordAt(at);
      if (word === "function") return true;
      if (m[at] === "(") return closeOf[at] !== undefined && m.startsWith("=>", skip(closeOf[at]! + 1));
      return word !== undefined && m.startsWith("=>", skip(at + word.length));
    };
    let globalsChanged = false;
    if (passesGlobal) globalsChanged = noted(passesGlobalAt);
    if (hasPattern) globalsChanged = noted([...m.matchAll(/[\]}]/g)].find((match) => isPattern(match.index))?.index ?? -1);
    if (options.raw === true && ownNames.size > 0) globalsChanged = noted(firstOwn);
    for (const match of m.matchAll(ASSIGNMENT)) {
      const name = match[1]!;
      // A name that may be the global object's, one a value's script names, or a function given to a name
      // that is not declared right there (review round 1): a hook a value's script may call.
      const value = skip(m.indexOf("=", match.index + name.length) + 1);
      if (notOwn(name) || (!declaredThere(match.index) && (valueNames.has(name) || functionAt(value)))) globalsChanged = noted(match.index);
    }
    // A compound write, `++`, `--` or a loop's name, of a name that may be the global object's or that a value's script names.
    for (const pattern of [OTHER_WRITES[0]!, OTHER_WRITES[1]!, OTHER_WRITES[6]!]) {
      for (const match of m.matchAll(pattern)) {
        const declaring = /\b(?:var|let|const)\s/.test(match[0]);
        for (const group of match.slice(1))
          for (const name of bindingNames(group ?? ""))
            if ((!ownNames.has(name) && notOwn(name)) || (!declaring && valueNames.has(name))) globalsChanged = noted(match.index);
      }
    }
    /** A member written on what may be the global object, a global, a value the scan cannot tell, or a name a value's script names. */
    const globalReceiver = (receiver: string | undefined): boolean =>
      receiver === undefined || mayBeGlobal(receiver) || notOwn(receiver.split(".")[0]!) || valueNames.has(receiver.split(".")[0]!);
    for (const match of m.matchAll(MEMBER_WORD)) {
      if (runsCode(decodeEscapes(match[1]!))) globalsChanged = noted(match.index);
      if (!writes(match.index + match[0].length)) continue;
      const receiver = owner(receiverBefore(match.index));
      if (globalReceiver(receiver)) globalsChanged = noted(match.index);
      if (DATA_ROOT_NAMES.has(decodeEscapes(match[1]!)) || (receiver !== undefined && DATA_OWNERS.has(receiver.split(".")[0]!))) replaced = noted(match.index);
      if (RECORD_CLASS_NAMES.has(decodeEscapes(match[1]!))) recordClassWritten = noted(match.index);
      if (receiver === undefined || receiver.split(".")[0] === "A4S") params = false;
    }
    for (let close = m.indexOf("]"); close !== -1; close = m.indexOf("]", close + 1)) {
      const open = openOf[close] ?? -1;
      if (open < 0 || !memberBracket(back(open - 1)) || !writes(close + 1)) continue;
      const receiver = owner(receiverBefore(open));
      const key = stringAt.get(skip(open + 1));
      const named = key && skip(key.end) === close ? key.value : NUMBER_KEY.test(m.slice(open + 1, close).trim()) ? "" : undefined;
      // A name the scan cannot read, on what may be the global object: any value the scan cannot type
      // (review round 2), so all but a local written only with an object or array literal or `new`.
      if (named !== undefined ? DATA_ROOT_NAMES.has(named) : mayBeGlobal(receiver) || passesGlobal || !literalLocal(receiver)) replaced = noted(open);
      if (named !== undefined && RECORD_CLASS_NAMES.has(named)) recordClassWritten = noted(open);
      if (receiver !== undefined && DATA_OWNERS.has(receiver.split(".")[0]!)) replaced = noted(open);
      if (receiver === undefined || receiver.split(".")[0] === "A4S") params = false;
      if (globalReceiver(receiver) || (named !== undefined && runsCode(named))) globalsChanged = noted(open);
    }
    for (const match of m.matchAll(FREE_WORD)) {
      const name = decodeEscapes(match[0]);
      // FIX-265: a platform global handed on may get a member written where the scan does not see it, and a
      // name that runs code from a string may write anything.
      if (runsCode(name)) globalsChanged = noted(match.index);
      if (isPlatformGlobal(name) && !ownNames.has(name) && handedOn(match.index, match.index + match[0].length)) globalsChanged = noted(match.index);
      if (name !== "A4S" && !DATA_OWNERS.has(name)) continue;
      const after = m[skip(match.index + match[0].length)];
      const read = (after === "." && m[skip(match.index + match[0].length) + 1] !== ".") || after === "[";
      // `gs` and `JSON` handed on may get a member written where the scan does not see it.
      if (DATA_OWNERS.has(name) && !read && !declared.has(name)) replaced = noted(match.index);
      if (name !== "A4S" || !params) continue;
      const chain = chainFrom(match.index, "A4S", match.index + match[0].length);
      // A call or a tag of a member of `A4S.params`, which has no methods of its own, or of `A4S` but the wrapper's own.
      const called = (i: number): boolean => i < chain.names.length && (m[skip(chain.ends[i]!)] === "(" || m[skip(chain.ends[i]!)] === "`");
      if (chain.names.length === 1) params = false;
      else if (chain.names[1] === "params") {
        const next = m[skip(chain.ends[1]!)];
        if ((next !== "." && next !== "[") || writes(chain.ends[chain.names.length - 1]!) || called(2)) params = false;
      } else if (!A4S_MEMBERS.has(chain.names[1]!) && called(1)) params = false;
    }
    // FIX-265's globals: what the script's own text may change. A value's script's own changes are read
    // by query-body.ts (`changing`), as on main; what such scripts replace drops the rest below.
    const globals = !replaced && !recordClassWritten && !globalsChanged;
    const first = globals || firstChange < 0 ? undefined : source.positionAt(firstChange);
    // FIX-156: what the scripts of the script's own `javascript:` values write, read as the parsed
    // path reads them (query-body.ts): a string's, a template part's, a pattern's.
    const keywordTexts = [...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...regexes.map((r) => r.pattern), ...joinedStrings()].filter(
      hasKeyword,
    );
    if (keywordTexts.length > 0) {
      const bodies = keywordTexts.map((text) => queryBodies(text, "either"));
      const writes = bodies.some((found) => found === undefined)
        ? { replaced: true, recordClassWritten: true }
        : valueScriptsReplace(bodies.flatMap((found) => (found ?? []).map((b) => b.body)));
      replaced ||= writes.replaced;
      recordClassWritten ||= writes.recordClassWritten;
      // Nor the parameters then, as on the parsed path (never.ts): a name the run does not pass is read through a prototype such a script may write.
      if (writes.replaced || writes.recordClassWritten) params = false;
    }
    return (scanTrust = {
      calls: !replaced,
      json: !replaced && !declared.has("JSON"),
      params,
      records: !replaced && !recordClassWritten,
      globals,
      ...(first ? { globalsAt: { ...first, snippet: source.snippet(first.line, first.column) } } : {}),
    });
  }
  /**
   * True when the word at `start`…`end` goes on as a value (FIX-265): not followed by a member, a
   * call, a tag or a comparison, nor after `new`, `typeof`, `instanceof` or a member's `.`.
   */
  function handedOn(start: number, end: number): boolean {
    const after = skip(end);
    if (m[after] === "." || m[after] === "[" || m[after] === "(" || m[after] === "`" || (m[after] === "?" && m[after + 1] === ".")) return false;
    if ((m[after] === "=" || m[after] === "!") && m[after + 1] === "=") return false;
    if (m[after] === "=" && m[after + 1] !== ">") return false;
    return !/(?:(?<![\w$])(?:new|typeof|instanceof)\s*|\.\s*)$/.test(m.slice(Math.max(0, start - 12), start));
  }
  /**
   * True when `name` is a local written only with an object or array literal or a `new` call, each
   * the whole value written (review round 3): no value the global object may be. Read once per name.
   */
  const literalLocals = new Map<string, boolean>();
  function literalLocal(name: string | undefined): boolean {
    if (name === undefined || name.includes(".")) return false;
    let known = literalLocals.get(name);
    if (known === undefined) {
      const sites = assignedAt.get(name) ?? [];
      known = isPlain(name) && sites.length > 0 && sites.every(wholeLiteral);
      literalLocals.set(name, known);
    }
    return known;
  }
  /** True when the expression that starts at `k` is an object or array literal, or a `new` call with its arguments, and nothing more. */
  function wholeLiteral(k: number): boolean {
    let open = -1;
    if (m[k] === "{" || m[k] === "[") open = k;
    else if (wordAt(k) === "new") {
      const start = skip(k + 3);
      const word = wordAt(start);
      const chain = word === undefined ? undefined : chainFrom(start, word, start + word.length);
      open = chain && !chain.capped ? skip(chain.ends[chain.names.length - 1]!) : -1;
      if (m[open] !== "(") open = -1;
    }
    const close = open >= 0 ? (closeOf[open] ?? -1) : -1;
    const closer = m[open] === "{" ? "}" : m[open] === "[" ? "]" : ")";
    return close > open && m[close] === closer && skip(close + 1) >= expressionEnd(k);
  }

  /** The name of the function called at the `(` at `paren` when it turns its arguments into text or a primitive (FIX-110): `gs.info(…)`, `String(…)`. */
  const dataCallAt = (paren: number): string | undefined => {
    const callee = receiverBefore(paren);
    if (callee === undefined || declared.has(callee.split(".")[0]!) || !trustOfScan().calls) return undefined;
    const name = stripGlobal(callee);
    return DATA_FUNCTIONS.has(name) ? name : undefined;
  };

  /**
   * How `JSON.stringify` at the `(` at `open` uses the value at its argument that `p` (`(` or `,`)
   * opens (FIX-110): it calls its replacer and hands the value to it, so only a first argument
   * beside no replacer, `null` or a list of literal names is data; the replacer goes through.
   */
  const stringifyUse = (open: number, p: string, a: number): ClassWordUse => {
    if (p !== "(") return "through";
    if (m[a] === ")") return "data";
    const replacer = skip(a + 1);
    const word = wordAt(replacer);
    const end = word === "null" ? skip(replacer + word.length) : m[replacer] === "[" ? skip((brackets.get(replacer) ?? replacer) + 1) : -1;
    const names = word === "null" || (m[replacer] === "[" && !/[\w$]/.test(m.slice(replacer + 1, brackets.get(replacer) ?? replacer)));
    return names && end > replacer && (m[end] === ")" || m[end] === ",") && (brackets.get(open) ?? -1) >= end ? "data" : "plain";
  };

  /**
   * Locals whose members hold no class (FIX-110): each is written only by the assignments the scan
   * lists (`isPlain`), with `new` of a record class (a record, whose members are its fields) or with
   * `JSON.parse(…)` (parsed data, read only for its members). Read once per name.
   */
  const dataLocals = new Map<string, boolean>();
  let readsOnly: Set<string> | undefined;
  function holdsNoClassLocal(name: string): boolean {
    let known = dataLocals.get(name);
    if (known !== undefined) return known;
    known = false;
    if (isPlain(name)) {
      const receivers = variables.get(name);
      if (receivers && receivers.size > 0 && [...receivers.values()].every((r) => r.name !== undefined && RECORD_CLASSES.has(r.name))) {
        // Not where the script may have replaced a record class (review round 2).
        known = trustOfScan().records;
      } else known = (assignedAt.get(name) ?? []).every((k) => parsedValue(k)) && notHandedOn(name);
    }
    dataLocals.set(name, known);
    return known;
  }
  /** True when the expression that starts at `k` is `JSON.parse(…)` and nothing more. */
  function parsedValue(k: number): boolean {
    const first = wordAt(k);
    if (first !== "JSON" || !trustOfScan().json) return false;
    const chain = chainFrom(k, first, k + first.length);
    const paren = chain.names.length === 2 && chain.names[1] === "parse" ? skip(chain.ends[1]!) : -1;
    const close = paren >= 0 && m[paren] === "(" ? (closeOf[paren] ?? -1) : -1;
    return close > paren && skip(close + 1) >= expressionEnd(k);
  }
  /**
   * True when every occurrence of a local reads a dotted member chain of it that nothing writes, or
   * writes the local itself: none hands it to code that may change it, and none changes it.
   */
  function notHandedOn(name: string): boolean {
    if (!readsOnly) {
      const handed = new Set<string>();
      for (let i = 0; i < wordStart.length; i++) {
        const after = skip(wordEnd[i]!);
        if (m[after] === "." && m[after + 1] !== ".") {
          const chain = chainFrom(wordStart[i]!, wordName[i]!, wordEnd[i]!);
          const end = chain.ends[chain.names.length - 1]!;
          WRITES_NAME.lastIndex = end;
          PLAIN_ASSIGN.lastIndex = end;
          if (!chain.capped && m[skip(end)] !== "[" && !WRITES_NAME.test(m) && !PLAIN_ASSIGN.test(m)) continue;
          handed.add(wordName[i]!);
          continue;
        }
        PLAIN_ASSIGN.lastIndex = wordEnd[i]!;
        if (PLAIN_ASSIGN.test(m)) continue;
        const before = wordEndingAt(back(wordStart[i]! - 1));
        if ((before === "var" || before === "let" || before === "const") && (m[after] === ";" || m[after] === ",")) continue;
        handed.add(wordName[i]!);
      }
      readsOnly = handed;
    }
    return !readsOnly.has(name);
  }

  /** True when the operand between `head` and `dot` is `JSON.parse(…)`: parsed data, whose members hold no class (FIX-110). */
  const parsedOperand = (head: number, dot: number): boolean => {
    const first = wordAt(head);
    if (first !== "JSON") return false;
    const chain = chainFrom(head, first, head + first.length);
    const paren = chain.names.length === 2 && chain.names[1] === "parse" ? skip(chain.ends[1]!) : -1;
    return paren >= 0 && m[paren] === "(" && closeOf[paren] === back(dot - 1) && trustOfScan().json;
  };

  /**
   * Where the script declares each name (`var`, `let`, `const`, each name of a list, a `function`
   * or `class` declaration; not a function or class expression's name, bound only inside it: review
   * round 3): a write of any other name is a global's (FIX-110).
   */
  let declarationSites: Map<string, number[]> | undefined;
  function declarations(): Map<string, number[]> {
    if (declarationSites) return declarationSites;
    const sites = new Map<string, number[]>();
    const add = (name: string, at: number): void => {
      const list = sites.get(name);
      if (list) list.push(at);
      else sites.set(name, [at]);
    };
    for (const match of m.matchAll(DECLARATION)) {
      if (!/^(?:var|let|const)/.test(match[0])) {
        // A declaration stands where a statement starts; anywhere else it is an expression.
        if (statementStart(match.index)) add(match[1]!, match.index);
        continue;
      }
      add(match[1]!, match.index);
      // The rest of a list: `var a = 1, b = 2;`, each value read whole.
      let k = match.index + match[0].length;
      for (;;) {
        let next = skip(k);
        if (m[next] === "=" && m[next + 1] !== "=") next = skip(expressionEnd(skip(next + 1)));
        if (m[next] !== ",") break;
        const word = wordAt(skip(next + 1));
        if (word === undefined) break;
        add(decodeEscapes(word), skip(next + 1));
        k = skip(next + 1) + word.length;
      }
    }
    return (declarationSites = sites);
  }
  /**
   * True when a statement surely starts at offset `at`: at the script's start, after `;`, a block's
   * brace (not a template hole's) or a line's end after a whole operand (review round 3). Anywhere
   * else a `function` or `class` may be an expression's, whose name binds only inside it.
   */
  function statementStart(at: number): boolean {
    const before = back(at - 1);
    if (before < 0) return true;
    const c = m[before]!;
    if (c === ";" || c === "}") return true;
    if (c === "{") return m[before - 1] !== "$";
    if (!/[\n\r\u2028\u2029]/.test(m.slice(before + 1, at))) return false;
    if (c === ")" || c === "]" || c === "'" || c === '"' || c === "`") return true;
    const word = wordEndingAt(before);
    return word !== undefined && !OPERAND_KEYWORDS.has(word);
  }
  /**
   * The innermost scope body (a function's or an arrow's, an index in `scopeBodies`, -1 at the
   * top level) around each declaration: one sweep over both in order (review round 3).
   */
  let siteBodies: Map<number, number> | undefined;
  function bodyOfSite(site: number): number {
    if (!siteBodies) {
      siteBodies = new Map();
      const sites = [...new Set([...declarations().values()].flat())].sort((a, b) => a - b);
      const order = scopeBodies.map((_, index) => index).sort((a, b) => scopeBodies[a]![0] - scopeBodies[b]![0]);
      // The bodies open at a site, each inside the one below it: braces nest.
      const open: number[] = [];
      const top = (): [number, number] | undefined => scopeBodies[open[open.length - 1] ?? -1];
      let next = 0;
      for (const at of sites) {
        for (; next < order.length && scopeBodies[order[next]!]![0] < at; next++) {
          while (open.length > 0 && top()![1] < scopeBodies[order[next]!]![0]) open.pop();
          open.push(order[next]!);
        }
        while (open.length > 0 && top()![1] <= at) open.pop();
        siteBodies.set(at, open.length > 0 ? open[open.length - 1]! : -1);
      }
    }
    return siteBodies.get(site) ?? -1;
  }
  /** Per name, `true` when it is declared at the top level, else the outermost bodies it is declared in, in order: read once per name. */
  const declarationScopes = new Map<string, true | Array<[number, number]>>();
  /**
   * True when `name` is declared where a write of it at offset `k` reaches the declaration: at the
   * top level, or in the function around `k` or one around that (review round 2). A name declared
   * only inside another function is a global's there.
   */
  function declaredFor(name: string, k: number): boolean {
    let scopes = declarationScopes.get(name);
    if (scopes === undefined) {
      let top = false;
      const spans: Array<[number, number]> = [];
      for (const site of declarations().get(name) ?? []) {
        const body = bodyOfSite(site);
        if (body < 0) top = true;
        else spans.push(scopeBodies[body]!);
      }
      spans.sort((a, b) => a[0] - b[0]);
      // Bodies nest or stand apart: the outermost ones hold the rest.
      const outermost: Array<[number, number]> = [];
      for (const span of spans) if (outermost.length === 0 || span[0] > outermost[outermost.length - 1]![1]) outermost.push(span);
      scopes = top || outermost;
      declarationScopes.set(name, scopes);
    }
    if (scopes === true) return true;
    const last = lastStartingBefore(scopes, k, false);
    return last >= 0 && k < scopes[last]![1];
  }
  /** The index of the last span in `spans` (in order of their starts) that starts before `k` (at `k` too when `inclusive`), or -1. */
  function lastStartingBefore(spans: ReadonlyArray<readonly [number, number]>, k: number, inclusive: boolean): number {
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (spans[mid]![0] < k || (inclusive && spans[mid]![0] === k)) low = mid + 1;
      else high = mid;
    }
    return low - 1;
  }

  /** The bodies of the script's `with` statements, merged where they meet, in order: read once (review round 3). */
  let withSpans: Array<[number, number]> | undefined;
  /** True when offset `k` stands inside the body of a `with` (FIX-110). */
  function insideWith(k: number): boolean {
    if (!hasWith) return false;
    if (!withSpans) {
      const spans: Array<[number, number]> = [];
      for (const match of m.matchAll(WITH_HEAD)) {
        const close = closeOf[match.index + match[0].length - 1] ?? -1;
        if (close < 0) continue;
        const from = skip(close + 1);
        spans.push([from, m[from] === "{" ? blockEnd(from) : expressionEnd(from)]);
      }
      spans.sort((a, b) => a[0] - b[0]);
      withSpans = [];
      for (const span of spans) {
        const last = withSpans[withSpans.length - 1];
        if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
        else withSpans.push([span[0], span[1]]);
      }
    }
    const last = lastStartingBefore(withSpans, k, true);
    return last >= 0 && k <= withSpans[last]![1];
  }

  /**
   * How the value written between `head` and `end` is used (FIX-110), as the walk's
   * {@link ClassWordUse}, by the text around it: an operator, a test, a statement's end, a
   * template's hole, a log call's or a string function's argument and the script's own `return`
   * outside a function make it data; a call or a tag of it is a call; `new`, `Reflect.construct`
   * and `instanceof` build it; `=` after a bare name, in a statement or a declaration, hands it to
   * that local; an array or object literal that holds it is data only where the literal is;
   * `||`, `??`, `?:`'s branches, an argument and anything else the scan cannot tell hand it on.
   */
  function scanUse(head: number, end: number): ClassWordUse {
    let held = false;
    for (let depth = 0; depth <= MAX_BRACKETS; depth++) {
      const use = scanUseAt(head, end);
      if (typeof use === "string") return held ? (use === "data" ? "data" : "plain") : use;
      held = true;
      head = use.open;
      end = use.close + 1;
    }
    return "plain";
  }

  /** {@link scanUse} at one level: the use, or the array or object literal that holds the value, by its brackets. */
  function scanUseAt(head: number, end: number): ClassWordUse | { open: number; close: number } {
    if (newAt(head)) return "construct";
    const opener = back(head - 1);
    if (m[opener] === "(" && CLASS_ARGUMENT_CALLEES.has(stripGlobal(receiverBefore(opener) ?? ""))) return "construct";
    const a = skip(end);
    const c = m[a];
    const next = m[a + 1];
    if (c === "(" || c === "`") return "call";
    if (c === "?") return next === "." ? "through" : next === "?" ? "plain" : "data";
    if (c === "|") return next === "|" ? "plain" : "data";
    if (c === "=") return next === ">" ? "plain" : "data";
    if (c !== undefined && "&!<>+-*/%^".includes(c)) return "data";
    const word = wordAt(a);
    if (word === "instanceof" || word === "in" || word === "of") return "data";
    if (c === "." || c === "[") return "plain";
    // At a closer, a line's end or the script's end: what stands before it decides.
    const ends = c === undefined || c === ";" || c === "}" || (word !== undefined && /[\n\r\u2028\u2029]/.test(m.slice(end, a)));
    const p = m[opener];
    if (p === undefined || p === ";" || p === "}" || p === ")") return ends ? "data" : "plain";
    if (p === "{") {
      const template = holeAt.get(head);
      if (!template) return ends ? "data" : "plain";
      const tag = back(template.start - 1);
      // A function expression's closing brace, or a template a tag ran before it, may tag it too (fail closed).
      return c === "}" && !isWordChar(m[tag] ?? " ") && m[tag] !== ")" && m[tag] !== "]" && m[tag] !== "}" && !templateClosing.has(tag) ? "data" : "plain";
    }
    if (p === ">" && m[opener - 1] === "=") return "plain";
    if (p === "&" || p === "|") return m[opener - 1] === p ? "plain" : "data";
    if ("!~+-*/%^<>".includes(p)) return "data";
    if (p === "=") {
      const q = m[opener - 1] ?? "";
      if ((q === "&" || q === "|" || q === "?") && m[opener - 2] === q) return "plain";
      if ("=!<>+-*/%^&|".includes(q)) return "data";
      // `x = v.X` as a statement or a declaration: the local holds it, and its own uses decide.
      const target = back(opener - 1);
      const name = wordEndingAt(target);
      // A parameter, a loop or catch variable is no such local: `arguments` may hand it on; nor is a
      // name the script does not declare, a global's. Inside `with`, the name may be the object's
      // member: only `let` or `const` binds it there.
      if (name === undefined || /^\d/.test(name) || writtenOtherwise.has(name)) return "plain";
      const before = back(target - name.length);
      const declaration = wordEndingAt(before);
      if (declaration === "let" || declaration === "const") return "alias";
      if (insideWith(target)) return "plain";
      if (declaration === "var") return "alias";
      if (!declaredFor(name, target)) return "plain";
      if (m[before] === ",") {
        // A declaration list, at the top or in a block (an argument's or an element's is handed on).
        const enclosing = around(target)[0];
        return enclosing === undefined || m[enclosing] === "{" ? "alias" : "plain";
      }
      return m[before] === undefined || m[before] === ";" || m[before] === "{" || m[before] === "}" ? "alias" : "plain";
    }
    if (p === "(" || p === ",") {
      const open = p === "(" ? opener : around(head)[0];
      if (open === undefined || (c !== ")" && c !== "," && c !== "]")) return "plain";
      if (m[open] === "[" && p === "," && !memberBracket(back(open - 1)) && closeOf[open]! > open) return { open, close: closeOf[open]! };
      if (m[open] !== "(" || c === "]") return "plain";
      const data = dataCallAt(open);
      if (data === "JSON.stringify") return stringifyUse(open, p, a);
      if (data !== undefined) return "data";
      const keyword = wordEndingAt(back(open - 1));
      return p === "(" && c === ")" && (keyword === "if" || keyword === "while" || keyword === "switch") ? "data" : "plain";
    }
    if (p === "[") {
      if (memberBracket(back(opener - 1))) return c === "]" ? "data" : "plain";
      return (c === "," || c === "]") && closeOf[opener]! > opener ? { open: opener, close: closeOf[opener]! } : "plain";
    }
    if (p === ":") {
      // An object literal's value: a name key stands right after `{` or `,`.
      const key = back(opener - 1);
      const open = around(head)[0];
      if (open === undefined || m[open] !== "{" || (c !== "," && c !== "}") || !(closeOf[open]! > open)) return "plain";
      const name = wordEndingAt(key);
      const beforeKey = name !== undefined ? back(key - name.length) : -1;
      return beforeKey >= 0 && (m[beforeKey] === "{" || m[beforeKey] === ",") ? { open, close: closeOf[open]! } : "plain";
    }
    const before = wordEndingAt(opener);
    if (before === "typeof" || before === "void" || before === "delete" || before === "case" || before === "in") return "data";
    if (before === "var" || before === "let" || before === "const") return "data";
    if (before === "instanceof") return "construct";
    if (before === "else" || before === "do") return ends ? "data" : "plain";
    if (before === "return") return ends && !insideFunction(head) ? "data" : "plain";
    return "plain";
  }

  /** True when the member read by a literal key between `open` and `close` (`v['UpdateSetMover']`) is used as a class: built by `new`, called, a tag's function, or a call through it (B-259). */
  function keyClassUse(open: number, close: number): boolean {
    const { head, capped } = operandStart(open);
    return capped || classUseFrom(head, close);
  }

  /**
   * True when the member that starts at offset `head` and ends at `close` is used as a class: built
   * by `new`, called, a tag's function, the first argument of a class's callee, or a call through
   * it; also in parentheses (`new (Reflect.get(o, 'X'))()`, FIX-112).
   */
  function classUseFrom(head: number, close: number): boolean {
    // Out through each pair of parentheses around it, without recursion.
    for (let from = head, to = close; ;) {
      const after = skip(to + 1);
      if (m[after] === "(" || m[after] === "`" || newAt(from)) return true;
      const paren = back(from - 1);
      if (m[paren] === "(" && CLASS_ARGUMENT_CALLEES.has(stripGlobal(receiverBefore(paren) ?? "")) && (m[after] === "," || m[after] === ")")) return true;
      if (m[after] === ".") {
        const word = wordAt(skip(after + 1));
        if (word === undefined) return false;
        const chain = chainFrom(skip(after + 1), decodeEscapes(word), skip(after + 1) + word.length);
        return chain.capped || chainClassUse(["", ...chain.names], [to + 1, ...chain.ends], 0, to + 1);
      }
      if (m[paren] !== "(" || m[after] !== ")" || closeOf[paren] !== after) return false;
      from = paren;
      to = after;
    }
  }

  /**
   * True when `names[index]` of the dotted chain that starts at offset `start` is used as a class
   * (B-259 review round 3): the chain built by `new` or as the first argument of `Reflect.construct`,
   * `Reflect.apply` or `Object.extendsObject`; called or a tag's function (also in parentheses);
   * its `prototype` read; a call through it, except an ECMAScript method called directly on it.
   */
  function chainClassUse(names: readonly string[], ends: readonly number[], index: number, start: number): boolean {
    if (newAt(start)) return true;
    const open = back(start - 1);
    if (m[open] === "(" && CLASS_ARGUMENT_CALLEES.has(stripGlobal(receiverBefore(open) ?? ""))) return true;
    const end = skip(ends[names.length - 1]!);
    const after = m[end];
    if (index === names.length - 1) return after === "(" || after === "`" || (after === ")" && m[skip(end + 1)] === "(");
    if (names[index + 1] === "prototype") return true;
    if (after !== "(" && after !== "`") return false;
    return !(index + 2 === names.length && after === "(" && BUILTIN_METHODS.has(names[index + 1]!));
  }

  /**
   * How `names[index]` of the dotted chain that starts at offset `head` is used (FIX-110): a
   * member read below it hands on a static member, `length` is data and `prototype` builds it; a
   * method called on it is a call of it (`call`, `apply`), an ECMAScript method's value goes on (a
   * primitive is data, and a call on it goes through the member), and any other method, and any
   * method of a static member below it, is a call through it; so is any method of a local that holds
   * one (`below`). A chain longer than the scan reads ends where it cannot tell.
   */
  function chainUse(names: readonly string[], ends: readonly number[], index: number, head: number, capped = false, below = false): ClassWordUse {
    if (newAt(head)) return "construct";
    for (let j = index + 1; j < names.length; j++) {
      const name = names[j]!;
      if (name === "length") return "data";
      if (name === "prototype") return "construct";
      const after = skip(ends[j]!);
      if (m[after] === "`") return "through";
      if (m[after] !== "(") continue;
      // A local that holds a static member below a class-word member is no member itself (review round 2).
      const direct = j === index + 1 && !below;
      if (!direct || (!DATA_METHODS.has(name) && name !== "valueOf")) return direct && (name === "call" || name === "apply") ? "call" : "through";
      const close = closeOf[after] ?? -1;
      if (close < 0) return "through";
      const use = scanUse(head, close + 1);
      if (use === "call" || use === "construct" || use === "through") return "through";
      return PRIMITIVE_METHODS.has(name) ? "data" : use;
    }
    return capped ? "plain" : scanUse(head, ends[names.length - 1]!);
  }

  /** How the member read by a literal key between `open` and `close` (`v['UpdateSetMover']`) is used (FIX-110): as {@link chainUse} reads a chain from it. */
  function keyUse(open: number, close: number): ClassWordUse {
    const { head, capped } = operandStart(open);
    return capped ? "plain" : useAfter(head, close);
  }
  /** How the member read from offset `head` to `close` is used, by its key or by reflection (FIX-112): as {@link chainUse} reads a chain from it. */
  function useAfter(head: number, close: number): ClassWordUse {
    const after = skip(close + 1);
    const word = m[after] === "." ? wordAt(skip(after + 1)) : undefined;
    if (word === undefined) return chainUse([""], [close + 1], 0, head);
    const chain = chainFrom(skip(after + 1), decodeEscapes(word), skip(after + 1) + word.length);
    return chainUse(["", ...chain.names], [close + 1, ...chain.ends], 0, head, chain.capped);
  }

  /** The dotted chain that starts with the word at offset `start`: its names and where each ends, up to MAX_CHAIN names (`capped` when it goes on). */
  function chainFrom(start: number, first: string, firstEnd: number): { names: string[]; ends: number[]; capped: boolean } {
    const names = [first];
    const ends = [firstEnd];
    let k = skip(firstEnd);
    while (m[k] === "." && m[k + 1] !== ".") {
      const w = skip(k + 1);
      const word = wordAt(w);
      if (word === undefined || /^\d/.test(word)) break;
      if (names.length === MAX_CHAIN) return { names, ends, capped: true };
      names.push(decodeEscapes(word));
      ends.push(w + word.length);
      k = skip(w + word.length);
    }
    return { names, ends, capped: false };
  }

  /**
   * In a chain longer than MAX_CHAIN, whose end the scan does not read (review round 6): a member it
   * read, whose use it cannot tell, counts as used as a class, in any case (FIX-110); a member past
   * the cap, read to the chain's end, counts as a namespace's (a class word in any case).
   */
  function classWordPastCap(chain: { names: readonly string[]; ends: readonly number[] }): { what: string; key: string } | undefined {
    for (let i = 1; i < chain.names.length; i++) {
      const key = chain.names[i]!;
      if (neverClassWordMember(key)) return { what: chain.names.slice(0, i + 1).join("."), key };
    }
    let k = skip(chain.ends[chain.ends.length - 1]!);
    while (m[k] === "." && m[k + 1] !== ".") {
      const w = skip(k + 1);
      const word = wordAt(w);
      if (word === undefined || /^\d/.test(word)) break;
      const key = decodeEscapes(word);
      if (neverClassWordMember(key)) return { what: `${chain.names.join(".")}….${key}`, key };
      k = skip(w + word.length);
    }
    return undefined;
  }

  /** A class-word hit for a chain past the cap (review round 6), where none is reported at `offset` yet: it adds nothing to one. */
  function pastCapHit(offset: number, what: string, key: string): void {
    const found = neverClassWordMember(key);
    if (found && !hits.has(`${offset}|${found.hit.row.rule}`)) classWordHit(offset, what, key);
  }

  /** A class-word hit at `offset`, for a member whose name holds a class word in any case (FIX-110) and that no catalogue names. */
  function classWordHit(offset: number, what: string, key: string): boolean {
    const found = neverClassWordMember(key);
    if (found) hit(offset, found.hit.row.rule, what, neverClassEffect(what, found.hit));
    return found !== undefined;
  }

  /** A destructuring pattern's binding: its key, the name it binds and where the key stands. */
  interface PatternBinding {
    key?: string;
    name?: string;
    offset: number;
  }
  /** A destructuring pattern between brackets: its bindings, and its nested patterns where they stand. */
  interface PatternNode {
    items: Array<PatternBinding | PatternNode>;
    /** A pattern longer than the reach, which the scan once did not read (review round 6): read, and taken as a namespace's. */
    doubtful: boolean;
  }
  const isPatternNode = (item: PatternBinding | PatternNode): item is PatternNode => "items" in item;
  /** Each pattern once, by its opening bracket. */
  const patternNodes = new Map<number, PatternNode>();

  /**
   * The keys a destructuring pattern between `open` and `close` binds, with the names they bind and
   * where each key stands (`{ a: { X: C }, Y }`: a, X→C, Y→Y), at any depth; a bound name is the
   * script's own. Read once per pattern, a nested one as its own, without recursion: a nested
   * pattern joins its parent at once and is read from a worklist, however deep (review round 7).
   */
  function patternNode(open: number, close: number): PatternNode {
    const known = patternNodes.get(open);
    if (known) return known;
    const root: PatternNode = { items: [], doubtful: matchingClose(open) < 0 };
    patternNodes.set(open, root);
    const work: Array<{ node: PatternNode; open: number; close: number }> = [{ node: root, open, close }];
    while (work.length > 0) {
      const { node, open: from0, close: to } = work.pop()!;
      const parts: Array<[number, number]> = [];
      let depth = 0;
      let from = from0 + 1;
      for (let at = from0 + 1; at < to; at++) {
        const c = m[at]!;
        if (depth === 0 && "([{".includes(c) && closeOf[at]! > at && closeOf[at]! < to) at = closeOf[at]!;
        else if ("([{".includes(c)) depth++;
        else if (")]}".includes(c)) depth--;
        else if (c === "," && depth === 0) {
          parts.push([from, at]);
          from = at + 1;
        }
      }
      parts.push([from, to]);
      for (const [a, b] of parts) {
        const k = skip(a);
        if (k >= b) continue;
        if (m.startsWith("...", k)) {
          const rest = wordAt(skip(k + 3));
          if (rest) node.items.push({ name: decodeEscapes(rest), offset: k });
          continue;
        }
        // The key: a name, a string, or a computed one (`[k]`, not known); an array pattern's element has none.
        let key: string | undefined;
        let keyEnd = k;
        const literal = stringAt.get(k);
        const word = m[k] === "{" || m[k] === "[" || literal ? undefined : wordAt(k);
        if (literal) {
          key = literal.value;
          keyEnd = skip(literal.end);
        } else if (word) {
          key = decodeEscapes(word);
          keyEnd = skip(k + word.length);
        } else if (m[k] === "[" && closeOf[k]! > k && m[skip(closeOf[k]! + 1)] === ":") keyEnd = skip(closeOf[k]! + 1);
        const valueAt = m[keyEnd] === ":" ? skip(keyEnd + 1) : key === undefined ? k : -1;
        if (valueAt < 0) {
          node.items.push({ key, name: key, offset: k });
          continue;
        }
        if (m[valueAt] === "{" || m[valueAt] === "[") {
          if (key !== undefined) node.items.push({ key, offset: k });
          const inner = closeOf[valueAt]!;
          if (inner > valueAt) {
            let child = patternNodes.get(valueAt);
            if (!child) {
              child = { items: [], doubtful: matchingClose(valueAt) < 0 };
              patternNodes.set(valueAt, child);
              work.push({ node: child, open: valueAt, close: inner });
            }
            node.items.push(child);
          }
          continue;
        }
        const name = wordAt(valueAt);
        node.items.push({ ...(key !== undefined ? { key } : {}), ...(name ? { name: decodeEscapes(name) } : {}), offset: k });
      }
    }
    return root;
  }

  /**
   * Each binding of a pattern and its nested ones, in the pattern's order (`reversed`: the other
   * way), skipping the patterns in `seen` and adding the ones it reads: a pattern read once is read.
   * `plain` leaves out the nested patterns longer than the reach.
   */
  function eachBinding(
    root: PatternNode,
    seen: Set<PatternNode>,
    visit: (binding: PatternBinding) => void,
    { reversed = false, plain = false }: { reversed?: boolean; plain?: boolean } = {},
  ): void {
    if (seen.has(root)) return;
    seen.add(root);
    const stack: Array<{ node: PatternNode; at: number }> = [{ node: root, at: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (top.at >= top.node.items.length) {
        stack.pop();
        continue;
      }
      const item = top.node.items[reversed ? top.node.items.length - 1 - top.at : top.at]!;
      top.at++;
      if (!isPatternNode(item)) visit(item);
      else if (!seen.has(item) && !(plain && item.doubtful)) {
        seen.add(item);
        stack.push({ node: item, at: 0 });
      }
    }
  }

  // The bodies of the script's functions (`function f(…) {…}`, a method's `m(…) {…}`), not an
  // arrow's: `this` outside them is the global object (review round 3). `fnDepth` counts the
  // bodies around each offset.
  const fnDepth = new Int32Array(n + 1);
  /** Each body a `var` is scoped to, from its `{` to its `}`: a function's (FIX-110), and an arrow's (review round 3). */
  const scopeBodies: Array<[number, number]> = [];
  {
    const open: Array<number | undefined> = [];
    const arrows: boolean[] = [];
    for (let at = 0; at < n; at++) {
      if (stringEnd[at]! >= 0) {
        at = stringEnd[at]! - 1;
        continue;
      }
      if (m[at] === "{") {
        const paren = back(at - 1);
        let body = false;
        if (m[paren] === ")") {
          const params = matchingOpen(paren);
          const w = back(params - 1);
          let ws = w;
          while (ws >= 0 && isWordChar(m[ws]!)) ws--;
          body = params >= 0 && ws < w && !STATEMENT_HEADS.has(m.slice(ws + 1, w + 1));
        }
        const arrow = !body && m[paren] === ">" && m[paren - 1] === "=";
        open.push(body || arrow ? at : undefined);
        arrows.push(arrow);
      } else if (m[at] === "}") {
        const from = open.pop();
        const arrow = arrows.pop();
        if (from !== undefined) {
          scopeBodies.push([from, at]);
          if (!arrow) {
            fnDepth[from + 1] = fnDepth[from + 1]! + 1;
            fnDepth[at] = fnDepth[at]! - 1;
          }
        }
      }
    }
    for (let at = 1; at <= n; at++) fnDepth[at] = fnDepth[at]! + fnDepth[at - 1]!;
  }
  function insideFunction(offset: number): boolean {
    return offset >= 0 && offset < n && fnDepth[offset]! > 0;
  }

  /** Locals written with a value that spells a namespace or the global object (`var s = SNC`): any member counts on any use. */
  const namespaceLocals = new Set<string>();
  /** Locals that may hold a class-word member, in any case (`var C = v.UpdateSetMover`, `var { UpdateSetMover: C } = v`): counted on any use but data (FIX-110). */
  const aliasKeys = new Map<string, string>();
  /** Locals that may hold a capitalised class-word member, as B-259 reads them: counted where they are used as a class. */
  const b259AliasKeys = new Map<string, string>();
  /**
   * Locals of {@link aliasKeys} whose value is a static member below the key's member
   * (`var h = v.X.helpers`): any method of them goes through it (review round 2).
   */
  const aliasBelow = new Set<string>();
  // Destructuring patterns, declared or assigned (`var {…} = v`, `({…} = v)`), nested too, and a
  // function's parameter patterns: a key of a value that spells a namespace counts at once; a
  // class-word key, in any case, binds a name counted on any use but data (FIX-110).
  // A pattern the scan once could not read, longer than the reach (review round 6), is read and
  // taken as destructured from a namespace: its keys count on any use, the names it binds are
  // namespace locals, and none becomes the script's own.
  const patterns: Array<{ node: PatternNode; source?: [number, number]; doubtful?: boolean }> = [];
  for (const match of m.matchAll(PATTERN_END)) {
    const open = openOf[match.index]!;
    if (open < 0) continue;
    const k = skip(match.index + match[0].length);
    const node = patternNode(open, match.index);
    patterns.push({ node, source: [k, expressionEnd(k)], ...(node.doubtful ? { doubtful: true } : {}) });
  }
  // FIX-273 review round 2: a key method taken by destructuring (`var { addQuery } = g`), whose call's arguments the
  // scan does not read; not from an ECMAScript global (`var { parse } = JSON`).
  for (const { node, source } of patterns) {
    const from = source ? m.slice(source[0], source[1]).trim() : "";
    if (/^[A-Za-z_$][\w$]*$/.test(from) && serverGlobal(from)?.id === "ecmascript") continue;
    eachBinding(node, new Set(), (binding) => {
      if (binding.key !== undefined && SCAN_KEY_METHODS.has(binding.key))
        keyMethodsUnread.push({ offset: binding.offset, how: `the ${binding.key} it takes by destructuring` });
    });
  }
  // A parameter list (a function's, then an arrow's, each in text order) is read from its `(`:
  // each `{…}` in it is a pattern, passed whole, up to a `{` that does not close. A `{` that lists
  // nested in each other read is one pattern, kept where the last list to read it stands: the
  // innermost function's, or the outermost arrow's, whose `=>` comes last. A list reads a `{` when
  // the `{`s it passes lead to it, and a list inside it then reads it too; whether they lead there
  // is a walk up a tree whose parent of a `{` is the next `{` after its pattern (review round 5).
  // The lists and their patterns are read twice: within the reach, as the scan always read them,
  // and without it; a `{` only the second reading reaches is a pattern the first could not read.
  const parameterRoots = (closeFrom: (open: number) => number, openFrom: (close: number) => number): Array<{ at: number; order: number }> => {
    const lists: Array<{ paren: number; close: number; arrow: boolean; order: number }> = [];
    for (const match of m.matchAll(PARAMETERS)) {
      const paren = match.index + match[0].length - 1;
      const close = closeFrom(paren);
      if (close > paren) lists.push({ paren, close, arrow: false, order: lists.length });
    }
    for (const match of m.matchAll(ARROW)) {
      const close = back(match.index - 1);
      const paren = m[close] === ")" ? openFrom(close) : -1;
      if (paren >= 0) lists.push({ paren, close, arrow: true, order: lists.length });
    }
    if (lists.length === 0) return [];
    const braces: number[] = [];
    for (let at = nextBrace[0]!; at < n; at = nextBrace[at + 1]!) braces.push(at);
    const indexOf = new Map(braces.map((at, i) => [at, i]));
    // The `{` a list passes to after a pattern, as an index; -1 where the walk stops.
    const parentOf = braces.map((at) => {
      const close = closeFrom(at);
      return close < 0 ? -1 : (indexOf.get(nextBrace[close + 1]!) ?? -1);
    });
    const firstChild = new Int32Array(braces.length).fill(-1);
    const nextSibling = new Int32Array(braces.length).fill(-1);
    for (let i = braces.length - 1; i >= 0; i--) {
      const parent = parentOf[i]!;
      if (parent < 0) continue;
      nextSibling[i] = firstChild[parent]!;
      firstChild[parent] = i;
    }
    const enter = new Int32Array(braces.length);
    const leave = new Int32Array(braces.length);
    let clock = 0;
    for (let root = braces.length - 1; root >= 0; root--) {
      if (parentOf[root]! >= 0) continue;
      const stack = [root];
      enter[root] = clock++;
      while (stack.length > 0) {
        const top = stack[stack.length - 1]!;
        const child = firstChild[top]!;
        if (child >= 0) {
          firstChild[top] = nextSibling[child]!;
          enter[child] = clock++;
          stack.push(child);
        } else {
          leave[top] = clock;
          stack.pop();
        }
      }
    }
    /** True when the list reads the `{` of index `i`: it closes, and the `{`s the list passes from its first lead to it. */
    const reads = (list: { paren: number; close: number }, i: number): boolean => {
      const first = indexOf.get(nextBrace[list.paren + 1]!);
      return first !== undefined && braces[i]! < list.close && closeFrom(braces[i]!) >= 0 && enter[i]! <= enter[first]! && enter[first]! < leave[i]!;
    };
    // The lists around each `{`, outermost first, of each kind (lists nest, as brackets do).
    const byParen = [...lists].sort((a, b) => a.paren - b.paren);
    const functions: typeof lists = [];
    const arrows: typeof lists = [];
    const kept: Array<{ at: number; order: number }> = [];
    let next = 0;
    braces.forEach((at, i) => {
      for (; next < byParen.length && byParen[next]!.paren < at; next++) {
        const list = byParen[next]!;
        const stack = list.arrow ? arrows : functions;
        while (stack.length > 0 && stack[stack.length - 1]!.close < list.paren) stack.pop();
        stack.push(list);
      }
      for (const stack of [functions, arrows]) while (stack.length > 0 && stack[stack.length - 1]!.close <= at) stack.pop();
      // An outer list that reads the `{` makes each list inside it read it too: the reading arrows
      // are the innermost ones.
      let lo = 0;
      let hi = arrows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (reads(arrows[mid]!, i)) hi = mid;
        else lo = mid + 1;
      }
      const innermost = functions[functions.length - 1];
      if (lo < arrows.length) kept.push({ at, order: arrows[lo]!.order });
      else if (innermost && reads(innermost, i)) kept.push({ at, order: innermost.order });
    });
    return kept.sort((a, b) => a.order - b.order || a.at - b.at);
  };
  const withinReach = parameterRoots(matchingClose, matchingOpen);
  for (const { at } of withinReach) patterns.push({ node: patternNode(at, matchingClose(at)) });
  const readWithin = new Set(withinReach.map(({ at }) => at));
  for (const { at } of parameterRoots(
    (open) => closeOf[open] ?? -1,
    (close) => openOf[close] ?? -1,
  )) {
    if (!readWithin.has(at)) patterns.push({ node: patternNode(at, closeOf[at]!), doubtful: true });
  }
  const bound = new Set<string>();
  const declaredPatterns = new Set<PatternNode>();
  for (const { node, doubtful } of patterns) {
    if (doubtful) continue;
    eachBinding(
      node,
      declaredPatterns,
      (binding) => {
        if (binding.name === undefined) return;
        declared.add(binding.name);
        bound.add(binding.name);
      },
      { plain: true },
    );
  }
  /** The patterns taken as destructured from a namespace for their length: the roots, and those nested in any pattern. */
  const doubtfulPatterns = [...patterns.filter((root) => root.doubtful).map(({ node }) => node), ...[...patternNodes.values()].filter((node) => node.doubtful)];
  const doubtfulNames: string[] = [];
  const doubtfulSeen = new Set<PatternNode>();
  for (const node of doubtfulPatterns) {
    eachBinding(node, doubtfulSeen, (binding) => {
      if (binding.name === undefined) return;
      bound.add(binding.name);
      doubtfulNames.push(binding.name);
    });
  }

  // The words outside members (`SNC`, not `o.SNC`), once each, as FREE_WORD reads them: where each
  // starts and ends, its name, and whether it may give a namespace: `this` outside a function, or
  // a namespace's name the script does not declare (`static`), or a local that may hold one, when
  // no call ends the chain it starts (`x_acme_tools.Util.make()` gives what the call returns).
  const namespaceNames = new Map<string, boolean>();
  const namespaceName = (word: string): boolean => {
    let known = namespaceNames.get(word);
    if (known === undefined) namespaceNames.set(word, (known = isNamespaceName(word)));
    return known;
  };
  const wordStart: number[] = [];
  const wordEnd: number[] = [];
  const wordRaw: string[] = [];
  const wordName: string[] = [];
  /** 0: the word gives no namespace; 1: it does; 2: it does once it is a namespace local. */
  const wordGives: number[] = [];
  const wordsOf = new Map<string, number[]>();
  /** True when no call ends the chain the word `name` starts at `at` (`raw` as written). */
  const uncalled = (at: number, raw: string, name: string): boolean => {
    const chain = chainFrom(at, name, at + raw.length);
    return m[skip(chain.ends[chain.names.length - 1]!)] !== "(";
  };
  for (const match of m.matchAll(FREE_WORD)) {
    const name = decodeEscapes(match[0]);
    const at = match.index;
    let gives = 0;
    if (name === "this") gives = !insideFunction(at) && uncalled(at, match[0], name) ? 1 : 0;
    else if (namespaceName(name) && !declared.has(name)) gives = uncalled(at, match[0], name) ? 1 : 0;
    else if ((assignedAt.has(name) || bound.has(name)) && uncalled(at, match[0], name)) gives = 2;
    if (gives === 2) {
      const words = wordsOf.get(name);
      if (words) words.push(wordStart.length);
      else wordsOf.set(name, [wordStart.length]);
    }
    wordStart.push(at);
    wordEnd.push(at + match[0].length);
    wordRaw.push(match[0]);
    wordName.push(name);
    wordGives.push(gives);
  }
  /** The first index whose value is at least (`after`: more than) `value`, in an ascending list. */
  const firstIndex = (values: readonly number[], value: number, after = false): number => {
    let lo = 0;
    let hi = values.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[mid]! < value || (after && values[mid]! === value)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  /** The words a window between `from` and `to` holds whole: their first index and one past their last. */
  const wordsIn = (from: number, to: number): [number, number] => {
    const first = firstIndex(wordStart, from);
    return [first, Math.max(first, firstIndex(wordEnd, to, true))];
  };
  /** The word a window reads cut at its end `to` (`x_acme_tools` cut to `x_acme_to`): where it stands, as written and its name. */
  const cutWord = (from: number, to: number): { at: number; raw: string; name: string } | undefined => {
    const i = firstIndex(wordEnd, to, true);
    if (i >= wordStart.length || wordStart[i]! >= to || wordStart[i]! < from) return undefined;
    WORD_AT.lastIndex = 0;
    const raw = WORD_AT.exec(m.slice(wordStart[i], to))?.[0];
    return raw ? { at: wordStart[i]!, raw, name: decodeEscapes(raw) } : undefined;
  };
  /** True when a word gives a namespace now (a cut word's chain cannot end in a call). */
  const givesNamespace = (at: number, name: string): boolean =>
    name === "this" ? !insideFunction(at) : namespaceLocals.has(name) || (namespaceName(name) && !declared.has(name));

  // A namespace passes from local to local (`var s = SNC; var t = s;`, `var { Tools: T } = SNC`):
  // each assignment's value and each pattern's source is a window; a window that holds a word
  // giving a namespace makes its names namespace locals, which may make more windows do so. The
  // windows are kept by where they start, in a tree of the farthest end among the windows not yet
  // spelling one, so that a new local's words find every window around them at once.
  const windows: Array<{ from: number; to: number; name?: string; node?: PatternNode }> = [];
  for (const [name, sites] of assignedAt) for (const k of sites) windows.push({ from: k, to: expressionEnd(k), name });
  for (const { node, source } of patterns) if (source) windows.push({ from: source[0], to: source[1], node });
  const order = Array.from(windows.keys()).sort((a, b) => windows[a]!.from - windows[b]!.from);
  const starts = order.map((w) => windows[w]!.from);
  const leafOf = new Int32Array(windows.length);
  let leaves = 1;
  while (leaves < order.length) leaves *= 2;
  const reach = new Int32Array(2 * leaves).fill(-1);
  order.forEach((w, j) => {
    reach[leaves + j] = windows[w]!.to;
    leafOf[w] = j;
  });
  for (let j = leaves - 1; j >= 1; j--) reach[j] = Math.max(reach[2 * j]!, reach[2 * j + 1]!);
  const windowSpells = new Uint8Array(windows.length);
  const queue: string[] = [];
  const namedPatterns = new Set<PatternNode>();
  const addLocal = (name: string): void => {
    if (namespaceLocals.has(name)) return;
    namespaceLocals.add(name);
    queue.push(name);
  };
  const spells = (w: number): void => {
    if (windowSpells[w]) return;
    windowSpells[w] = 1;
    let j = leaves + leafOf[w]!;
    reach[j] = -1;
    for (j >>= 1; j >= 1; j >>= 1) reach[j] = Math.max(reach[2 * j]!, reach[2 * j + 1]!);
    const window = windows[w]!;
    if (window.name !== undefined) addLocal(window.name);
    else
      eachBinding(window.node!, namedPatterns, (binding) => {
        if (binding.name !== undefined) addLocal(binding.name);
      });
  };
  /** Every window not yet spelling a namespace that holds the word between `start` and `end`. */
  const windowsAround = (start: number, end: number): number[] => {
    const count = firstIndex(starts, start, true);
    const found: number[] = [];
    const stack = count > 0 ? [1, 0, leaves] : [];
    while (stack.length > 0) {
      const hi = stack.pop()!;
      const lo = stack.pop()!;
      const node = stack.pop()!;
      if (lo >= count || reach[node]! < end) continue;
      if (node >= leaves) found.push(order[node - leaves]!);
      else stack.push(2 * node, lo, (lo + hi) >> 1, 2 * node + 1, (lo + hi) >> 1, hi);
    }
    return found;
  };
  // The names a pattern too long for the reach binds are namespace locals from the start.
  for (const name of doubtfulNames) addLocal(name);
  const givingNow = new Int32Array(wordStart.length + 1);
  for (let i = 0; i < wordStart.length; i++) givingNow[i + 1] = givingNow[i]! + (wordGives[i] === 1 ? 1 : 0);
  const cutWaiting = new Map<string, number[]>();
  windows.forEach(({ from, to }, w) => {
    const [first, last] = wordsIn(from, to);
    if (givingNow[last]! - givingNow[first]! > 0) return spells(w);
    const cut = cutWord(from, to);
    if (!cut) return;
    if (givesNamespace(cut.at, cut.name)) return spells(w);
    const waiting = cutWaiting.get(cut.name);
    if (waiting) waiting.push(w);
    else cutWaiting.set(cut.name, [w]);
  });
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (name === "this") continue;
    for (const i of wordsOf.get(name) ?? []) for (const w of windowsAround(wordStart[i]!, wordEnd[i]!)) spells(w);
    for (const w of cutWaiting.get(name) ?? []) spells(w);
  }

  // Each word's final answer, for the windows read from here on.
  const giving = new Int32Array(wordStart.length + 1);
  for (let i = 0; i < wordStart.length; i++)
    giving[i + 1] = giving[i]! + (wordGives[i] === 1 || (wordGives[i] === 2 && namespaceLocals.has(wordName[i]!)) ? 1 : 0);

  /**
   * True when an expression's text may give a namespace or the global object (`SNC`, `x_acme_tools`,
   * `global.SNC`, a branch of `?:` or `||`, a local that holds one, `this` outside a function): a
   * namespace's name outside a member, not called (`x_acme_tools.Util.make()` gives what the call
   * returns). The window's first word counts even where the text before it makes it a member
   * (`...a.b().X`), and its last as cut at its end.
   */
  function spellsNamespace(from: number, to: number): boolean {
    if (to <= from) return false;
    FREE_AT.lastIndex = from;
    const whole = FREE_AT.test(m) ? undefined : wordAt(from);
    if (whole) {
      WORD_AT.lastIndex = 0;
      const raw = from + whole.length <= to ? whole : WORD_AT.exec(m.slice(from, to))?.[0];
      if (raw) {
        const name = decodeEscapes(raw);
        if (givesNamespace(from, name) && uncalled(from, raw, name)) return true;
      }
    }
    const [first, last] = wordsIn(from, to);
    if (giving[last]! - giving[first]! > 0) return true;
    const cut = cutWord(from, to);
    return cut !== undefined && givesNamespace(cut.at, cut.name);
  }

  // The member reads (`.X`) once, as MEMBER_WORD reads them: the class-word keys, in any case, a
  // value may be or come from (`v.UpdateSetMover`, a static member of it, what an ECMAScript method
  // of it gives; not `v.Commits.length`, a primitive, nor what `tx.commit()` returns), and for
  // each read the last such key up to it (FIX-110).
  const memberDot: number[] = [];
  const memberKey: number[] = [];
  const memberEnd: number[] = [];
  const memberName: string[] = [];
  const lastKeyBy: number[] = [-1];
  /** B-259's reading beside it: the capitalised class-word keys a value may be (not called nor read further), and the last such key up to each read. */
  const lastB259KeyBy: number[] = [-1];
  const b259Key = (key: string): boolean => /^[A-Z]/.test(key) && neverClassReference(undefined, key) !== undefined;
  /** True when a member's name holds a class word that no catalogue names. */
  const classWordKey = (key: string): boolean => neverClassWordMember(key) !== undefined;
  /** True when the member that ends at `end` gives its value, or one that comes from it, on: not called, and not read for `length` or a primitive. */
  const givesOn = (end: number): boolean => {
    const after = skip(end);
    if (m[after] === "(" || m[after] === "`") return false;
    if (m[after] !== "." || m[after + 1] === ".") return true;
    const word = wordAt(skip(after + 1));
    if (word === undefined) return true;
    return word !== "length" && !(PRIMITIVE_METHODS.has(word) && m[skip(skip(after + 1) + word.length)] === "(");
  };
  for (const match of m.matchAll(MEMBER_WORD)) {
    const end = match.index + match[0].length;
    const key = decodeEscapes(match[1]!);
    const gives = classWordKey(key) && givesOn(end);
    lastKeyBy.push(gives ? memberDot.length : lastKeyBy[lastKeyBy.length - 1]!);
    const after = m[skip(end)];
    const b259Gives = after !== "." && after !== "[" && after !== "(" && after !== "`" && b259Key(key);
    lastB259KeyBy.push(b259Gives ? memberDot.length : lastB259KeyBy[lastB259KeyBy.length - 1]!);
    memberDot.push(match.index);
    memberKey.push(end - match[1]!.length);
    memberEnd.push(end);
    memberName.push(key);
  }
  /**
   * True when the last class-word member of the expression between `from` and `to` is followed by a
   * static member's read (`.helpers`, not a call): the value stands below it.
   */
  function staticBelow(from: number, to: number): boolean {
    const i = firstIndex(memberEnd, to, true);
    const last = lastKeyBy[i]!;
    if (last < 0 || memberDot[last]! < from) return false;
    const after = skip(memberEnd[last]!);
    if (m[after] !== "." || m[after + 1] === ".") return false;
    const word = wordAt(skip(after + 1));
    return word !== undefined && m[skip(skip(after + 1) + word.length)] !== "(" && skip(after + 1) < to;
  }
  /** The last class-word key an expression's text between `from` and `to` gives as its value, or one that comes from it: what a local written with it may hold. */
  function lastClassWordMember(from: number, to: number): string | undefined {
    if (to <= from) return undefined;
    const i = firstIndex(memberEnd, to, true);
    if (i < memberDot.length && memberDot[i]! >= from && memberDot[i]! < to && memberKey[i]! < to) {
      WORD_AT.lastIndex = 0;
      const raw = WORD_AT.exec(m.slice(memberKey[i], to))?.[0];
      const key = raw === undefined ? undefined : decodeEscapes(raw);
      if (key !== undefined && classWordKey(key)) return key;
    }
    const last = lastKeyBy[i]!;
    return last >= 0 && memberDot[last]! >= from ? memberName[last] : undefined;
  }

  /** The last capitalised class-word key an expression's text between `from` and `to` gives as its value, as B-259 reads it. */
  function lastB259Member(from: number, to: number): string | undefined {
    if (to <= from) return undefined;
    const i = firstIndex(memberEnd, to, true);
    if (i < memberDot.length && memberDot[i]! >= from && memberDot[i]! < to && memberKey[i]! < to) {
      WORD_AT.lastIndex = 0;
      const raw = WORD_AT.exec(m.slice(memberKey[i], to))?.[0];
      const key = raw === undefined ? undefined : decodeEscapes(raw);
      if (key !== undefined && b259Key(key)) return key;
    }
    const last = lastB259KeyBy[i]!;
    return last >= 0 && memberDot[last]! >= from ? memberName[last] : undefined;
  }

  for (const [name, sites] of assignedAt) {
    for (const k of sites) {
      const end = expressionEnd(k);
      const key = lastClassWordMember(k, end);
      if (key !== undefined) {
        aliasKeys.set(name, key);
        if (staticBelow(k, end)) aliasBelow.add(name);
      }
      const b259 = lastB259Member(k, end);
      if (b259 !== undefined) b259AliasKeys.set(name, b259);
    }
  }
  // A key destructured from a value that spells a namespace counts at once, once per binding.
  // Otherwise a class-word key, in any case, binds a name counted on its uses (FIX-110): of the
  // patterns read in order, the last binding of a name decides, so they are read back from the
  // last, a nested pattern once. One whose value is a nested pattern takes the member where the
  // scan does not follow it, and counts at once.
  const fromNamespace = patterns.map(({ source, doubtful }) => doubtful === true || (source !== undefined && spellsNamespace(source[0], source[1])));
  const destructuredPatterns = new Set<PatternNode>();
  const destructuredKey = (binding: PatternBinding): void => {
    if (binding.key) classWordHit(binding.offset, `${binding.key} (destructured)`, binding.key);
  };
  patterns.forEach(({ node }, i) => {
    if (fromNamespace[i]) eachBinding(node, destructuredPatterns, destructuredKey);
  });
  for (const node of doubtfulPatterns) eachBinding(node, destructuredPatterns, destructuredKey);
  const aliasPatterns = new Set<PatternNode>();
  const decided = new Set<string>();
  // B-259's reading beside it: a capitalised class-word key binds a name counted where it is used as a class.
  const b259Patterns = new Set<PatternNode>();
  const b259Decided = new Set<string>();
  for (let i = patterns.length - 1; i >= 0; i--) {
    if (fromNamespace[i]) continue;
    eachBinding(
      patterns[i]!.node,
      b259Patterns,
      (binding) => {
        if (!binding.key || !binding.name || b259Decided.has(binding.name) || !b259Key(binding.key)) return;
        b259Decided.add(binding.name);
        b259AliasKeys.set(binding.name, binding.key);
      },
      { reversed: true, plain: true },
    );
  }
  for (let i = patterns.length - 1; i >= 0; i--) {
    if (fromNamespace[i]) continue;
    eachBinding(
      patterns[i]!.node,
      aliasPatterns,
      (binding) => {
        if (!binding.key || !classWordKey(binding.key)) return;
        if (!binding.name) {
          classWordHit(binding.offset, `${binding.key} (destructured)`, binding.key);
          return;
        }
        if (decided.has(binding.name)) return;
        decided.add(binding.name);
        aliasKeys.set(binding.name, binding.key);
      },
      { reversed: true, plain: true },
    );
  }
  // A bare name inside `with` on a value that spells a namespace (`with (SNC) { … }`) may be the
  // namespace's member, declared or not: any use (review round 3). A word read in an earlier body
  // is not read again.
  const nextUnread = new Int32Array(wordStart.length + 1).map((_, i) => i);
  const unread = (i: number): number => {
    let root = i;
    while (nextUnread[root]! !== root) root = nextUnread[root]!;
    while (nextUnread[i]! !== root) {
      const up = nextUnread[i]!;
      nextUnread[i] = root;
      i = up;
    }
    return root;
  };
  const withWord = (at: number, raw: string, name: string): void => {
    // A capitalised one too, written there as well (FIX-110), as the walk counts it.
    if (m[skip(at + raw.length)] !== ":") classWordHit(at, `${name} (inside with)`, name);
  };
  for (const match of m.matchAll(WITH_HEAD)) {
    const paren = match.index + match[0].length - 1;
    // The object read whole, however long (review round 8).
    const close = closeOf[paren] ?? -1;
    if (close < 0 || !spellsNamespace(paren + 1, close)) continue;
    const bodyAt = skip(close + 1);
    const bodyEnd = m[bodyAt] === "{" ? blockEnd(bodyAt) : expressionEnd(bodyAt);
    for (let i = unread(firstIndex(wordStart, bodyAt)); i < wordStart.length && wordEnd[i]! <= bodyEnd; i = unread(i + 1)) {
      withWord(wordStart[i]!, wordRaw[i]!, wordName[i]!);
      nextUnread[i] = i + 1;
    }
    const cut = cutWord(bodyAt, bodyEnd);
    if (cut) withWord(cut.at, cut.raw, cut.name);
  }

  /** A member `method` of `receiver` against the update set's call matchers (B-259). */
  function callReference(offset: number, method: string, receiver: string | undefined): void {
    if (method === "prototype") return;
    const receivers = receiversOf(receiver);
    for (const r of receivers) {
      const h = neverCallHit(r.name, method);
      if (h) hit(offset, h.row.rule, `${method}()`, neverCallEffect(h));
    }
    if (!knownReceiver(receiver, receivers)) untypedRefs.push({ offset, method });
  }

  // Which tables a written record is on (B-036): see the module comment.
  const brackets = new Map<number, number>();
  /** Each bracket's offset in source order, and the bracket that is open just past it; the one each opening bracket is directly in. */
  const marks: number[] = [];
  const openAt: Array<number | undefined> = [];
  const outer = new Map<number, number | undefined>();
  const openings: number[] = [];
  for (let k = 0; k < m.length; k++) {
    if ("([{".includes(m[k]!)) {
      outer.set(k, openings[openings.length - 1]);
      openings.push(k);
      marks.push(k);
      openAt.push(k);
    } else if (")]}".includes(m[k]!) && openings.length > 0) {
      const open = openings.pop()!;
      brackets.set(open, k);
      brackets.set(k, open);
      marks.push(k);
      openAt.push(openings[openings.length - 1]);
    }
  }
  /** Any name may be a member of the object of a `with`, so no record is tied. */
  const hasWith = /(?<![\w$.])with\s*\(/.test(m);
  const patternAt = new Map<number, boolean>();
  /** Whether the bracket that closes at `close` is a pattern: what it names is written. */
  const isPattern = (close: number): boolean => {
    let answer = patternAt.get(close);
    if (answer === undefined) patternAt.set(close, (answer = closesPattern(close)));
    return answer;
  };
  const closesPattern = (close: number): boolean => {
    if (!/[\]}]/.test(m[close] ?? "")) return false;
    const rest = skip(close + 1);
    if (!(m[rest] === "=" && m[rest + 1] !== "=" && m[rest + 1] !== ">") && !/^(?:of|in)$/.test(wordAt(rest) ?? "")) return false;
    const before = back((brackets.get(close) ?? 0) - 1);
    // After `)` or `}`, `[a] = b` may be a member's write or a statement of its own (fail closed).
    return m[close] === "}" || m[before] === ")" || m[before] === "}" || !memberBracket(before);
  };
  /** A pattern takes members (`var { update } = gr`, `[gr] = list`): it writes variables the scan does not list. */
  const hasPattern = [...m.matchAll(/[\]}]/g)].some((match) => isPattern(match.index));

  const bindings = new Map<number, "all" | "ends" | undefined>();
  /**
   * Whether the parenthesis at `open` may hold names it binds or writes: the parameters of a
   * function, a method (under any name, `if` and a string too) or an arrow function, a catch or
   * `let` clause, or a name in parentheses that is assigned.
   */
  const bindsNames = (open: number): "all" | "ends" | undefined => {
    if (!bindings.has(open)) bindings.set(open, bindingKind(open));
    return bindings.get(open);
  };
  const bindingKind = (open: number): "all" | "ends" | undefined => {
    const close = brackets.get(open);
    let word = back(open - 1);
    const wordStart = (end: number): number => {
      let from = end + 1;
      while (from > 0 && isWordChar(m[from - 1]!)) from--;
      return from;
    };
    // A parenthesis never closed, as a syntax error leaves one: only a member's call surely holds no parameters.
    if (close === undefined) return m[back(wordStart(word) - 1)] === "." ? undefined : "all";
    for (let steps = 0; steps < 2; steps++) {
      const from = wordStart(word);
      const text = m.slice(from, word + 1);
      if (text === "function" || (steps === 0 && (text === "catch" || text === "let"))) return "all";
      word = back(from - 1);
      if (m[word] === "*") word = back(word - 1);
    }
    const after = skip(close + 1);
    return m[after] === "{" || (m[after] === "=" && m[after + 1] !== "=") ? "ends" : undefined;
  };
  /** The open brackets around offset `k`, innermost first; one more than MAX_BRACKETS at most. */
  const around = (k: number): number[] => {
    let low = 0;
    let high = marks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (marks[middle]! < k) low = middle + 1;
      else high = middle;
    }
    const out: number[] = [];
    for (let at = low > 0 ? openAt[low - 1] : undefined; at !== undefined && out.length <= MAX_BRACKETS; at = outer.get(at)) out.push(at);
    return out;
  };
  /** Whether what stands between `start` and `end` is in a pattern or among the names a parenthesis binds. */
  const isBound = (start: number, end: number): boolean => {
    const enclosing = around(start);
    if (enclosing.length > MAX_BRACKETS) return true;
    const next = m[skip(end)];
    for (const open of enclosing) {
      if (m[open] !== "(") {
        if (isPattern(brackets.get(open) ?? -1)) return true;
        // `if (seen[t]) {`: the key of a member is only read.
        if (m[open] === "[" && memberBracket(back(open - 1))) return false;
        continue;
      }
      const binds = bindsNames(open);
      return binds === "all" || (binds === "ends" && (next === undefined || ",)=]}".includes(next)));
    }
    return false;
  };

  /**
   * Whether the word between `start` and `end` is a name a pattern or a parameter list binds, not a
   * use of it (FIX-110): bound there, and standing where a name does (after `(`, `,`, `{`, `[`, `:`
   * or `...`, before `,`, `)`, `]`, `}` or a default's `=`). A default value's words are uses, and
   * so is anything past the brackets the scan reads.
   */
  const bindingName = (start: number, end: number): boolean => {
    const enclosing = around(start);
    if (enclosing.length === 0 || enclosing.length > MAX_BRACKETS || !isBound(start, end)) return false;
    // Out from the name to the bracket that binds it, each level's element holds no `=` before it:
    // past one, the name is a default value's word.
    let from = start;
    for (const open of enclosing) {
      for (let k = back(from - 1); k > open; k = back(k - 1)) {
        const c = m[k]!;
        if (c === ",") break;
        if (c === ")" || c === "]" || c === "}") {
          const inner = brackets.get(k);
          if (inner === undefined || inner <= open) return false;
          k = inner;
          continue;
        }
        if (c === "=" && !"=!<>".includes(m[k - 1] ?? " ") && m[k + 1] !== "=" && m[k + 1] !== ">") return false;
      }
      if (m[open] === "(" ? bindsNames(open) !== undefined : isPattern(brackets.get(open) ?? -1)) break;
      from = open;
    }
    const before = back(start - 1);
    const after = skip(end);
    const opens = "(,{[:".includes(m[before] ?? " ") || (m[before] === "." && m.slice(before - 2, before + 1) === "...");
    const closes = ",)]}".includes(m[after] ?? " ") || (m[after] === "=" && m[after + 1] !== "=" && m[after + 1] !== ">");
    return opens && closes;
  };

  /** Whether the script writes a member of what may be the global object under a name the scan cannot read (`this[k] = v`): any variable may be it. */
  let unnamedWrite = false;
  /** Whether the script writes a member of any value under a name the scan cannot read (`gr[k] = f`, `GlideRecord.prototype[k] = f`): any method may be replaced (FIX-285). */
  let anyUnnamedWrite = false;
  /** Member names the script writes. */
  const rewrittenMembers = new Set<string>();
  /** Names some occurrence of which may bind or write them otherwise than by the assignments `assignedAt` lists. */
  let boundNames: Set<string> | undefined;
  function findBoundNames(): Set<string> {
    const out = new Set<string>();
    const isWrite = (end: number): boolean => {
      WRITES_NAME.lastIndex = end;
      PLAIN_ASSIGN.lastIndex = end;
      return WRITES_NAME.test(m) || PLAIN_ASSIGN.test(m) || (m[skip(end)] === "=" && m[skip(end) + 1] === ">");
    };
    const isUpdated = (start: number): boolean => {
      const before = back(start - 1);
      return (
        ((m[before] === "+" || m[before] === "-") && m[before - 1] === m[before]) ||
        (isWordChar(m[before] ?? " ") && /(?<![\w$.])(?:delete|function|class|import|as)$/.test(m.slice(Math.max(0, before - 9), before + 1))) ||
        // `function* gr()`.
        (m[before] === "*" && /(?<![\w$.])function\s*$/.test(m.slice(Math.max(0, before - 24), before)))
      );
    };
    for (const match of m.matchAll(WORD)) {
      const name = match[0];
      if (/^\d/.test(name) || rewrittenMembers.has(name)) continue;
      let start = match.index;
      let end = start + name.length;
      const before = back(start - 1);
      if (m[before] === "." && m[before - 1] !== ".") {
        // A member of that name, of the global object perhaps: `this.gr = …`, `[global.gr] = …`.
        const from = chainStart(m[before - 1] === "?" ? before - 1 : before);
        if (from === undefined ? isWrite(end) : isWrite(end) || isUpdated(from) || isBound(from, end) || isGroupWritten(from, end)) {
          out.add(name);
          rewrittenMembers.add(name);
        }
        continue;
      }
      let isGrouped = false;
      while (m[back(start - 1)] === "(" && m[skip(end)] === ")") {
        start = back(start - 1);
        end = skip(end) + 1;
        isGrouped = true;
      }
      WRITES_NAME.lastIndex = end;
      const isOtherWrite = isGrouped ? isWrite(end) : WRITES_NAME.test(m) || (m[skip(end)] === "=" && m[skip(end) + 1] === ">");
      if (isOtherWrite || isUpdated(start) || isBound(match.index, match.index + name.length)) out.add(name);
    }
    // `global['gr'] = …`, and a member under a name the scan cannot read.
    for (let close = m.indexOf("]"); close !== -1; close = m.indexOf("]", close + 1)) {
      const open = brackets.get(close);
      if (open === undefined || !memberBracket(back(open - 1))) continue;
      const from = chainStart(open);
      const written = isWrite(close + 1) || (from !== undefined && (isUpdated(from) || isBound(from, close + 1) || isGroupWritten(from, close + 1)));
      if (!written) continue;
      const key = stringAt.get(skip(open + 1));
      if (key && skip(key.end) === close) {
        out.add(key.value);
        rewrittenMembers.add(key.value);
      } else if (!NUMBER_KEY.test(m.slice(open + 1, close).trim())) {
        anyUnnamedWrite = true;
        const root = from === undefined ? undefined : wordAt(from);
        // `this.global[k]` too: that member is the global object.
        const isGlobal = /(?:^|\.)\s*(?:this|global|globalThis)\s*$/.test(m.slice(Math.max(from ?? 0, open - 32), open));
        unnamedWrite ||= passesGlobal || isGlobal || root === undefined || /^(?:this|global|globalThis)$/.test(root);
      }
    }
    return out;
  }
  /** `(this.gr) = …`: what is in the parentheses is written. */
  function isGroupWritten(start: number, end: number): boolean {
    let from = start;
    let to = end;
    while (m[back(from - 1)] === "(" && m[skip(to)] === ")") {
      from = back(from - 1);
      to = skip(to) + 1;
    }
    if (from === start) return false;
    WRITES_NAME.lastIndex = to;
    PLAIN_ASSIGN.lastIndex = to;
    return WRITES_NAME.test(m) || PLAIN_ASSIGN.test(m);
  }
  /** An identifier with an escape may be any name, and text the masker may misread may hold any write: no name is plain. */
  const mayRename = m.includes("\\") || /(?<![\w$.])import(?![\w$])/.test(m);
  const isOpaque = mayRename || MISREAD.test(m);
  /**
   * Whether a name is only ever written by the assignments the scan lists (B-036): no occurrence
   * of it is a parameter, a loop or catch variable, in a pattern, a function or class of the
   * script, written in another way, or a member of that name written, which may be the global
   * object's. Fails closed: `if (gr) {` reads as a method named `if`.
   */
  function isPlain(name: string): boolean {
    if (isOpaque || hasPattern) return false;
    boundNames ??= findBoundNames();
    return !boundNames.has(name) && !writtenOtherwise.has(name) && !unnamedWrite;
  }
  /** Whether a platform global may be another value: the script writes or binds its name. */
  const isReplaced = (name: string): boolean => assignedAt.has(name) || !isPlain(name);

  interface Creation {
    tables: string[];
    /** A GlideQuery: its other methods give the query back. */
    query: boolean;
    /** Just past the call's `)`. */
    end: number;
  }

  const tablesAt = new Map<number, string[] | undefined>();
  /** Every name the first argument of the call at `paren` may spell; undefined when the scan cannot spell one. */
  function spelledTables(paren: number): string[] | undefined {
    if (hasWith) return undefined;
    if (tablesAt.has(paren)) return tablesAt.get(paren);
    tying = true;
    const { spellings, end } = spellExpression(skip(paren + 1), 0);
    tying = false;
    const isWhole = m[skip(end)] === "," || m[skip(end)] === ")";
    const tables = isWhole && spellings.every((sp) => sp.length > 0 && !sp.includes(null)) ? spellings.map((sp) => sp.join("")) : undefined;
    tablesAt.set(paren, tables);
    return tables;
  }

  /**
   * The `(` of a call of the helper at `chain` through a form the scan reads as its call, where the
   * helper may be any name (FIX-224): a member named `table` of a value other than `A4S` (an alias,
   * `api.table(…)`), the name alone (a destructuring, `var { table } = A4S`), or a key in brackets
   * (`A4S['table'](…)`). Its record is the helper's or anything: tied to its table, and in doubt.
   */
  function helperFormCall(chain: { name: string; end: number }): number | undefined {
    if (!helperInDoubt()) return undefined;
    const name = stripGlobal(chain.name);
    if (m[chain.end] === "(") return name !== "A4S.table" && (name === "table" || name.endsWith(".table")) ? chain.end : undefined;
    if (m[chain.end] !== "[") return undefined;
    const keyAt = skip(chain.end + 1);
    const template = templateAt.get(keyAt);
    const key = stringAt.get(keyAt) ?? (template && template.holes.length === 0 ? { value: template.quasis[0] ?? "", end: template.end } : undefined);
    const close = key === undefined ? -1 : skip(key.end);
    if (key?.value !== "table" || m[close] !== "]") return undefined;
    const paren = skip(close + 1);
    return m[paren] === "(" ? paren : undefined;
  }

  let windowHelper: ((name: string) => boolean) | undefined;
  /**
   * The helper's calls whose record the window check may take, as `A4S.table(…)`'s (FIX-224): an
   * allow-list, so a value the script gives the name `table` itself, which may scan its table inside,
   * is never taken for the helper. Only where the helper may be any name, and only through `A4S`
   * by the key `table` in brackets, an alias whose every write gives it `A4S` (`api.table(…)`,
   * `api['table'](…)`), or the name of `var { table } = A4S`. Anything that may give a member or a name
   * `table` another value turns it off for every call: `with`; a member `table` written, or one under a
   * name the scan cannot read; a writer of members or a prototype; the text `table` in a string or a
   * template other than as the key of such a call, in literals joined, or a key from a template with a
   * hole; the pattern's value other than `A4S` alone; and, for the destructured
   * name, a use of the word other than that pattern and plain calls (a parameter, a loop's or a catch's
   * variable, a declaration, a function or a method so named).
   */
  function windowHelperCall(): (name: string) => boolean {
    if (windowHelper) return windowHelper;
    const none = (): boolean => false;
    boundNames ??= findBoundNames();
    const keyOfCall = (at: number, end: number): boolean => m[skip(end)] === "]" && m[skip(skip(end) + 1)] === "(" && m[back(at - 1)] === "[";
    if (
      !helperInDoubt() ||
      hasWith ||
      anyUnnamedWrite ||
      rewrittenMembers.has("table") ||
      /(?<![\p{ID_Continue}$])(?:defineProperty|defineProperties|assign|setPrototypeOf|create|fromEntries|__define[GS]etter__|__proto__|prototype|Reflect)(?![\p{ID_Continue}$])/u.test(
        m,
      ) ||
      strings.some((s) => s.value.includes("table") && !(s.value === "table" && keyOfCall(s.start, s.end))) ||
      templates.some((t) => t.quasis.some((q) => q.includes("table")) && !(t.holes.length === 0 && t.quasis[0] === "table" && keyOfCall(t.start, t.end))) ||
      // A key whose holes may spell the name (`{ [`${'ta'}ble`]: f }`).
      templates.some((t) => t.holes.length > 0 && m[back(t.start - 1)] === "[") ||
      joinedStrings().some((text) => text.includes("table"))
    )
      return (windowHelper = none);
    /** A variable whose every write gives it `A4S`, and that nothing binds otherwise. */
    const aliasOfHelper = (name: string): boolean => {
      const sites = assignedAt.get(name);
      return (
        name !== "A4S" &&
        sites !== undefined &&
        sites.length > 0 &&
        !boundNames!.has(name) &&
        !writtenOtherwise.has(name) &&
        sites.every((at) => wordAt(at) === "A4S" && isValueEnd(at + "A4S".length))
      );
    };
    const PATTERN = /\{\s*table\s*\}\s*=\s*A4S(?![\p{ID_Continue}$])/gu;
    const matches = [...m.matchAll(PATTERN)];
    const patterns = matches.map((match) => match.index + match[0].indexOf("table"));
    // `A4S` alone is the value (`= A4S ? o : A4S` destructures `o`'s too).
    let destructured = matches.length === 1 && isValueEnd(matches[0]!.index + matches[0]![0].length);
    for (const match of m.matchAll(WORD)) {
      if (!destructured) break;
      if (decodeEscapes(match[0]) !== "table" || match.index === patterns[0]) continue;
      const before = back(match.index - 1);
      if (m[before] === "." && m[before - 1] !== ".") continue;
      const paren = skip(match.index + match[0].length);
      const close = m[paren] === "(" ? brackets.get(paren) : undefined;
      const after = close === undefined ? "" : m.slice(skip(close + 1), skip(close + 1) + 2);
      destructured =
        close !== undefined &&
        !after.startsWith("{") &&
        after !== "=>" &&
        !/(?<![\p{ID_Continue}$.])(?:function|var|let|const|get|set|async)\s*\*?\s*$/u.test(m.slice(Math.max(0, match.index - 16), match.index));
    }
    return (windowHelper = (name) => {
      const [root, member, ...rest] = name.split(".");
      if (name === "table") return destructured;
      return rest.length === 0 && member === "table" && (root === "A4S" || aliasOfHelper(root!));
    });
  }

  /** The record created at offset `k`, when the scan can spell every name its table may have. */
  function creationAt(k: number): Creation | undefined {
    const isNew = wordAt(k) === "new";
    const chain = chainAt(isNew ? k + "new".length : k);
    if (!chain) return undefined;
    const form = isNew ? undefined : helperFormCall(chain);
    if (form !== undefined) {
      const tables = spelledTables(form);
      const close = brackets.get(form);
      if (!tables || close === undefined) return undefined;
      inDoubt.add(tables);
      throughForm.add(tables);
      return { tables, query: false, end: close + 1 };
    }
    if (m[chain.end] !== "(") return undefined;
    const name = stripGlobal(chain.name);
    if (!(isNew ? WRITABLE_CLASSES : WRITABLE_CALLS).has(name)) return undefined;
    // `GlideRecord = …`, `global.GlideRecord = …` and `A4S.table = …` give another function.
    const [root, ...members] = chain.name.split(".");
    const replaced = isReplaced(root!) || isReplaced(name.split(".")[0]!) || members.some((member) => rewrittenMembers.has(member));
    const isHelper = !isNew && name === "A4S.table";
    if (replaced && !isHelper) return undefined;
    const tables = spelledTables(chain.end);
    const close = brackets.get(chain.end);
    if (!tables || close === undefined) return undefined;
    // The wrapper's helper where it may not be the wrapper's, or makes its record with another
    // class: its record or anything (FIX-141).
    if (isHelper && (replaced || helperInDoubt() || isReplaced("GlideRecord") || rewrittenMembers.has("GlideRecord"))) inDoubt.add(tables);
    return { tables, query: name.startsWith("GlideQuery"), end: close + 1 };
  }
  /** The tables of a record that may also be any other value (FIX-141): a write of it is one on a table the scan cannot resolve too. */
  const inDoubt = new WeakSet<readonly string[]>();
  /** The tables of a record the helper makes through a form other than `A4S.table(…)` (FIX-224): they type it for no never row's key. */
  const throughForm = new WeakSet<readonly string[]>();
  /** Where the wrapper's helpers may not be the wrapper's: with `--raw`, or where the script hands `A4S` out (FIX-141). */
  function helperInDoubt(): boolean {
    return options.raw === true || helperUses().handedOut;
  }

  /** The offset past the calls chained from `end` (`.where(…).limit(1)`). */
  function chainEnd(end: number): number {
    for (let at = end; ;) {
      const dot = skip(at);
      const word = m[dot] === "." ? wordAt(skip(dot + 1)) : undefined;
      if (word === undefined) return at;
      const close = brackets.get(skip(skip(dot + 1) + word.length));
      if (close === undefined || close < dot) return at;
      at = close + 1;
    }
  }

  const variableRecords = new Map<string, { tables: string[]; query: boolean } | undefined>();
  /** The tables of the records a variable holds, when its every assignment creates one. */
  function variableRecord(name: string): { tables: string[]; query: boolean } | undefined {
    if (variableRecords.has(name)) return variableRecords.get(name);
    const sites = isPlain(name) ? (assignedAt.get(name) ?? []) : [];
    // Past the bound the variable is not tied, so the scan stays linear.
    const created = sites.length > MAX_SPELLINGS ? [] : sites.map(creationAt);
    const whole = created.every((c) => c !== undefined && isValueEnd(c.query ? chainEnd(c.end) : c.end));
    const known = whole && created.length > 0 ? (created as Creation[]) : undefined;
    const record = known && { tables: [...new Set(known.flatMap((c) => c.tables))], query: known.every((c) => c.query) };
    if (record && known.some((c) => inDoubt.has(c.tables))) inDoubt.add(record.tables);
    if (record && known.some((c) => throughForm.has(c.tables))) throughForm.add(record.tables);
    variableRecords.set(name, record);
    return record;
  }

  /** Back over the calls and members chained before the `.` or `[` at `dot`: the offset of the name, or the `new`, they start at. */
  function chainStart(dot: number): number | undefined {
    let k = back(dot - 1);
    for (let steps = 0; steps <= MAX_CHAIN * 2; steps++) {
      if (m[k] === ")") k = back((brackets.get(k) ?? 0) - 1);
      let from = k + 1;
      while (from > 0 && isWordChar(m[from - 1]!)) from--;
      if (from > k) return undefined;
      const before = back(from - 1);
      if (m[before] === "." && m[before - 1] !== ".") {
        k = back(before - (m[before - 1] === "?" ? 2 : 1));
        continue;
      }
      const newAt = before - 2;
      return newAt >= 0 && wordAt(newAt) === "new" && !isWordChar(m[newAt - 1] ?? " ") ? newAt : from;
    }
    return undefined;
  }

  /** `x.update?.(…)`: a call `callAfter` does not read. */
  const isOptionalCall = (end: number): boolean => m[skip(end)] === "?" && m[skip(end) + 1] === "." && m[skip(skip(end) + 2)] === "(";
  let calledNames: ReadonlySet<string> | undefined;
  /**
   * Whether `insert` or `update`, ordinary words too, is read at `dot` as a record's method (`end`
   * is just past the member): from a record the script creates, or called or stored in a variable
   * the script calls (`(x.update)()`, `u = x.update; u()`).
   */
  function isCommonWriteTaken(dot: number, end: number): boolean {
    const start = chainStart(dot);
    if (start === undefined) return true;
    if (isCreatedRecord(start)) return !isDiscarded(start, end);
    return isCalledLater(start, end);
  }
  /** Whether the name or the creation at `start` may be a record the script creates: a record class, or one the scan does not know. */
  function isCreatedRecord(start: number): boolean {
    const chain = chainAt(wordAt(start) === "new" ? start + "new".length : start);
    // A computed or parenthesized class.
    if (!chain) return true;
    if (wordAt(start) === "new") return mayCreateRecord(chain.name);
    if (WRITABLE_CALLS.has(stripGlobal(chain.name)) && m[chain.end] === "(") return true;
    return holdsCreated(decodeEscapes(wordAt(start) ?? ""));
  }
  const createdIn = new Map<string, boolean>();
  /** Whether some assignment of a variable creates a record (see `isCreatedRecord`). */
  function holdsCreated(name: string): boolean {
    let holds = createdIn.get(name);
    if (holds === undefined) {
      holds =
        [...(variables.get(name)?.values() ?? [])].some((r) => r.name !== undefined && mayCreateRecord(r.name)) ||
        (assignedAt.get(name) ?? []).some((at) => WRITABLE_CALLS.has(stripGlobal(chainAt(at)?.name ?? "")));
      createdIn.set(name, holds);
    }
    return holds;
  }
  /** Whether the member from `start` to `end` is a statement of its own, whose value goes nowhere. */
  function isDiscarded(start: number, end: number): boolean {
    const before = back(start - 1);
    const after = skip(end);
    return (before < 0 || ";{}".includes(m[before]!)) && (after >= m.length || ";}".includes(m[after]!));
  }
  /** Whether the value from `start` to `end` is called in parentheses, or written to a variable the script calls. */
  function isCalledLater(start: number, end: number): boolean {
    if (isThisCall(end)) return true;
    calledNames ??= new Set([...m.matchAll(CALLED_NAME)].map((match) => match[1]!));
    let k = back(start - 1);
    for (const first = k; k >= 0; k = back(k - 1)) {
      if (first - k > MAX_VALUE_SCAN) return true;
      const c = m[k]!;
      if (")]}".includes(c)) {
        const open = brackets.get(k);
        // A `}` may end the statement before this one.
        if (open === undefined || c === "}") return false;
        k = open;
      } else if (c === "(") {
        const close = brackets.get(k);
        if (close === undefined) return true;
        // `(x.update)()`; not the call of a function the value is given to, nor what follows it.
        if (close >= end && !isCallParen(k) && (callAfter(close + 1) || isOptionalCall(close + 1) || isThisCall(close + 1))) return true;
      } else if (c === "=" && m[k - 1] !== "=" && m[k + 1] !== "=" && !"!<>".includes(m[k - 1] ?? " ")) {
        if (m[k + 1] === ">") return false;
        let to = back(k - 1);
        while (to >= 0 && "|&?".includes(m[to]!)) to = back(to - 1);
        let from = to + 1;
        while (from > 0 && isWordChar(m[from - 1]!)) from--;
        const name = m.slice(from, to + 1);
        // `(u) = …`: which variable is not read.
        if (name === "" ? m[to] === ")" : m[back(from - 1)] !== "." && calledNames.has(name)) return true;
        k = from;
      } else if (c === ";" || c === "{" || c === "[") return false;
    }
    return false;
  }
  /** Whether the `(` at `open` is a call's, or a statement's (`if (`), and no expression in parentheses. */
  function isCallParen(open: number): boolean {
    const before = back(open - 1);
    if (before < 0) return false;
    if (")]".includes(m[before]!)) return true;
    if (!isWordChar(m[before]!)) return false;
    let from = before;
    while (from > 0 && isWordChar(m[from - 1]!)) from--;
    return !REGEX_KEYWORDS.has(m.slice(from, before + 1));
  }
  /** Whether `.call`, `.apply` or `.bind` follows offset `end`, after `?.` or by a literal name too. */
  function isThisCall(end: number): boolean {
    let k = skip(end);
    if (m[k] === "?" && m[k + 1] === ".") k = skip(k + 2);
    else if (m[k] === ".") k = skip(k + 1);
    else if (m[k] !== "[") return false;
    const name = m[k] === "[" ? stringAt.get(skip(k + 1))?.value : decodeEscapes(wordAt(k) ?? "");
    return name === "call" || name === "apply" || name === "bind";
  }

  /**
   * Where the helper's call by the key `table` in brackets that ends before the `.` or `[` at `dot`
   * starts (`A4S['table'](t).insert()`, FIX-224), where the helper may be any name; undefined for any
   * other call by a key, which stays untied.
   */
  function keyedCallStart(dot: number): number | undefined {
    if (!helperInDoubt()) return undefined;
    const close = back(dot - 1);
    const paren = m[close] === ")" ? brackets.get(close) : undefined;
    const bracket = paren === undefined ? -1 : back(paren - 1);
    const open = m[bracket] === "]" ? brackets.get(bracket) : undefined;
    const start = open === undefined ? undefined : chainStart(open);
    const created = start === undefined ? undefined : creationAt(start);
    return created && throughForm.has(created.tables) ? start : undefined;
  }

  /** The tables of the record whose member the `.` or `[` at `dot` reads; undefined when the scan cannot tie it. */
  function receiverTables(dot: number): string[] | undefined {
    const start = hasWith ? undefined : (chainStart(dot) ?? keyedCallStart(dot));
    if (start === undefined) return undefined;
    const created = creationAt(start);
    if (created) return created.query || skip(created.end) === dot ? created.tables : undefined;
    const name = wordAt(start);
    const held = name === undefined ? undefined : variableRecord(decodeEscapes(name));
    return held && (held.query || skip(start + name!.length) === dot) ? held.tables : undefined;
  }

  /**
   * {@link receiverTables} for the never rows' keys, which take a record typed to tables none of whose
   * rows names as none of them: not a record the helper makes through another form (FIX-224), which
   * those rows read as one whose table the scan cannot tell, as before it was tied.
   */
  function namedTables(dot: number): string[] | undefined {
    const tables = receiverTables(dot);
    return tables && !throughForm.has(tables) ? tables : undefined;
  }

  /** The tables of the record a wrapper helper gets (`A4S.mustUpdate(gr)`). */
  function argumentTables(paren: number | undefined): string[] | undefined {
    if (paren === undefined || hasWith) return undefined;
    const at = skip(paren + 1);
    const isWhole = (end: number): boolean => m[skip(end)] === "," || m[skip(end)] === ")";
    const created = creationAt(at);
    const name = created ? undefined : wordAt(at);
    const tables = created
      ? isWhole(created.end)
        ? created.tables
        : undefined
      : name !== undefined && isWhole(at + name.length)
        ? variableRecord(decodeEscapes(name))?.tables
        : undefined;
    // A helper that may not be the wrapper's writes its record or anything (FIX-141).
    const mayNotBe = isReplaced("A4S") || helperInDoubt() || rewrittenMembers.has("mustInsert") || rewrittenMembers.has("mustUpdate");
    if (!tables || !mayNotBe) return tables;
    const copy = [...tables];
    inDoubt.add(copy);
    return copy;
  }

  /** A write of a record of `sys_properties`: the scan cannot tell which row it is (FIX-048). */
  function rowWrite(offset: number, what: string, tables: readonly string[] | undefined): void {
    if (tables?.some((table) => normalizeNeverName(table) === "sys_properties")) unseenProperty(offset, what, "row");
  }

  /** A record write on `tables`: the rules of each, or WRITE-UNRESOLVED-TABLE when the scan cannot tie the record. */
  function tableWrite(offset: number, what: string, ops: readonly NeverOp[], tables: readonly string[] | undefined): void {
    if (!tables || inDoubt.has(tables)) {
      hit(offset, UNRESOLVED_TABLE_RULE, what, unresolvedTableEffect(ops));
      untiedWrites.push({ offset, what });
      if (!tables) return;
    }
    rowWrite(offset, what, tables);
    // The never list's rows come from the text's names (below), whatever the write is tied to.
    for (const table of tables) {
      for (const t of tableEffects(table)) for (const rule of t.rules) hit(offset, rule, `${what} on ${table}`, t.effect, table);
    }
  }

  /** The end of a record created at offset `k` (`new GlideRecord(…)`, `A4S.table(…)`), whether or not the scan can spell its table or the class may be replaced. */
  function createdAt(k: number): number | undefined {
    const isNew = wordAt(k) === "new";
    const chain = chainAt(isNew ? k + "new".length : k);
    if (!chain || m[chain.end] !== "(" || !(isNew ? WRITABLE_CLASSES : WRITABLE_CALLS).has(stripGlobal(chain.name))) return undefined;
    const close = brackets.get(chain.end);
    return close === undefined ? undefined : close + 1;
  }

  const recordVariables = new Map<string, boolean>();
  /** A variable the script assigns a record it creates, at one assignment at least (FIX-285). */
  function holdsRecord(name: string): boolean {
    let known = recordVariables.get(name);
    if (known === undefined) recordVariables.set(name, (known = (assignedAt.get(name) ?? []).some((k) => createdAt(k) !== undefined)));
    return known;
  }

  /**
   * True when what stands from `start` to `end` is used as a value of its own: not its members' owner,
   * nor assigned, declared or destructured (`var { a: x } = gr` reads its members); stored in a member
   * (`o[k] = gr`) it is.
   */
  function usedWhole(start: number, end: number): boolean {
    const after = skip(end);
    if ((m[after] === "." && m[after + 1] !== ".") || m[after] === "[") return false;
    if (m[after] === "=" && m[after + 1] !== "=" && m[after + 1] !== ">") return false;
    const before = back(start - 1);
    if (m[before] === "=" && "}]".includes(m[back(before - 1)] ?? "") && isPattern(back(before - 1))) return false;
    return !/(?:^|[^\w$])(?:var|let|const)\s*$/.test(m.slice(Math.max(0, start - 8), start));
  }

  let letGo: boolean | undefined;
  /**
   * Whether the script lets a record it creates go where the scan does not follow it (FIX-285): a
   * variable that holds one, or one created where no variable takes it, used as a value of its own (an
   * argument, an element, an object's value, a value returned, thrown or stored, a test: fail closed).
   */
  function recordLetGo(): boolean {
    if (letGo !== undefined) return letGo;
    for (let i = 0; i < wordName.length; i++) {
      const [name, start] = [wordName[i]!, wordStart[i]!];
      if (name === "new" || name === "A4S") {
        const created = createdAt(start);
        const before = back(start - 1);
        const taken = m[before] === "=" && !"=!<>".includes(m[before - 1] ?? "");
        if (created !== undefined && !taken && usedWhole(start, created)) return (letGo = true);
      } else if (holdsRecord(name) && usedWhole(start, wordEnd[i]!)) return (letGo = true);
    }
    return (letGo = false);
  }

  /**
   * A receiver from `at` to `end` that may be any value (FIX-285): not a literal, a value made in place,
   * an operator's result, a platform global the script gives no other value (`gs`, `mayRebind`), or a
   * variable that keeps literals to itself (`var rows = []`, `keepsLiterals`). The global object (`this`
   * outside a function, `global`) holds what the script and other code put there, a record too.
   */
  function mayBeAny(at: number, end: number): boolean {
    const text = m.slice(at, end).trim();
    if (text === "" || /^(?:null|undefined|true|false|NaN|Infinity|\d[\w.]*)$/.test(text)) return false;
    if (text === "this" || text === "arguments" || ((text === "global" || text === "globalThis") && !declared.has(text))) return true;
    if (/^[A-Za-z_$][\w$]*$/.test(text)) {
      if (serverGlobal(text) !== undefined && !mayRebind(text) && !writtenOn().has(text)) return false;
      if (keepsLiterals(text, at)) return false;
    }
    // An operator's result is a primitive (review round 2: a function, a class or what `new` makes may hold any value).
    if (/^(?:[!~+-]|typeof\b|void\b)/.test(text)) return false;
    if (/^new\b/.test(text)) return !platformObjectAt(at, end);
    const literal = stringAt.get(at) ?? templateAt.get(at);
    if (literal && skip(literal.end) === end) return false;
    const inert = inertLiteralEnd(at);
    return !(inert !== undefined && skip(inert) === end);
  }

  /** Whether `new` from `at` to `end` makes a platform object of the platform's own class (`new GlideDateTime()`) given only literals (review round 2). */
  function platformObjectAt(at: number, end: number): boolean {
    const chain = chainAt(at + "new".length);
    const close = chain && m[chain.end] === "(" ? brackets.get(chain.end) : undefined;
    if (!chain || close === undefined || skip(close + 1) !== end) return false;
    const root = stripGlobal(chain.name).split(".")[0]!;
    const global = serverGlobal(root);
    return global !== undefined && global.id !== "ecmascript" && !isReplaced(root) && inertArguments(chain.end + 1, close);
  }

  let membersWrittenOn: Set<string> | undefined;
  /** The names whose own members the script writes (`gs.r = gr`, `gs[k] = v`): such a global holds what is put there (review round 2). */
  function writtenOn(): ReadonlySet<string> {
    if (membersWrittenOn) return membersWrittenOn;
    const names = new Set<string>();
    for (let i = 0; i < wordName.length; i++) {
      const before = back(wordStart[i]! - 1);
      if (m[before] === "." && m[before - 1] !== ".") continue;
      const after = skip(wordEnd[i]!);
      let end: number | undefined;
      if (m[after] === "." && m[after + 1] !== ".") {
        const w = skip(after + 1);
        const word = wordAt(w);
        end = word === undefined ? undefined : w + word.length;
      } else if (m[after] === "[") end = (brackets.get(after) ?? -2) + 1;
      if (end !== undefined && end > 0 && assignedValueAt(end) !== undefined) names.add(wordName[i]!);
    }
    return (membersWrittenOn = names);
  }

  /** Where the value of an assignment whose target ends at `end` starts: after `=`, `||=`, `&&=` or `??=`; undefined for no such assignment. */
  function assignedValueAt(end: number): number | undefined {
    const k = skip(end);
    if (m[k] === "=" && m[k + 1] !== "=" && m[k + 1] !== ">") return skip(k + 1);
    if (m.startsWith("||=", k) || m.startsWith("&&=", k) || m.startsWith("??=", k)) return skip(k + 3);
    return undefined;
  }

  /** A writer of members or prototypes named (`Object.defineProperty`, `Object.assign`, `Reflect.set`, `__defineGetter__`): it may write any name. */
  const runsWriter =
    /(?<![\w$])(?:defineProperty|defineProperties|setPrototypeOf|__defineGetter__|__defineSetter__)(?![\w$])/.test(m) ||
    /(?<![\w$.])(?:Object\s*\.\s*assign|Reflect\s*\.\s*set)(?![\w$])/.test(m) ||
    strings.some((s) => /^(?:defineProperty|defineProperties|setPrototypeOf|__defineGetter__|__defineSetter__|assign|set)$/.test(s.value));
  let literalWords: Set<string> | undefined;
  /** Whether a string or a template of the script holds `name` as a word. */
  const spellsWord = (name: string): boolean =>
    (literalWords ??= new Set(
      [...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis)].flatMap((text) => text.match(/[A-Za-z_$][\w$]*/g) ?? []),
    )).has(name);
  /** The script names `eval`, which run directly may write any variable in sight. */
  const namesEval = /(?<![\w$.])eval(?![\w$])/.test(m);
  let objectKeys: Set<string> | undefined;
  const rebound = new Map<string, boolean>();
  /**
   * Whether the script may give the platform global `name` another value than the platform's (FIX-285):
   * it declares, assigns or binds it, writes a member of that name on any value or one the scan cannot
   * name on what may be the global object, or has a pattern (`isReplaced`); hands `this` or `global` on;
   * runs a writer of members; holds the name in a string or as an object's key; or has `eval` or a `with`,
   * in which the name may be a member of the object.
   */
  function mayRebind(name: string): boolean {
    let known = rebound.get(name);
    if (known === undefined) {
      objectKeys ??= new Set([...m.matchAll(/[{,]\s*([A-Za-z_$][\w$]*)\s*:(?!:)/g)].map((match) => match[1]!));
      known = declared.has(name) || isReplaced(name) || hasWith || passesGlobal || runsWriter || namesEval || spellsWord(name) || objectKeys.has(name);
      rebound.set(name, known);
    }
    return known;
  }

  /** The end of a literal at `k` that is no record and holds none (FIX-285): a string, a template without `${…}`, or a list or object of such literals, numbers, `true`, `false` and `null`. */
  function inertLiteralEnd(k: number): number | undefined {
    const literal = stringAt.get(k) ?? templateAt.get(k);
    if (literal) return templateAt.get(k)?.holes.length ? undefined : literal.end;
    const close = m[k] === "[" || m[k] === "{" ? brackets.get(k) : undefined;
    if (close === undefined) return undefined;
    for (let j = k + 1; j < close; j++) {
      const inner = stringAt.get(j) ?? templateAt.get(j);
      if (inner) {
        if (templateAt.get(j)?.holes.length) return undefined;
        j = inner.end - 1;
        continue;
      }
      if (isSpace(m[j]) || ",:[]{}+-.".includes(m[j]!)) continue;
      const word = wordAt(j);
      if (word === undefined) return undefined;
      const isKey = m[skip(j + word.length)] === ":" && word !== "__proto__";
      if (!isKey && !/^(?:true|false|null|\d[\w.]*)$/.test(word)) return undefined;
      j += word.length - 1;
    }
    return close + 1;
  }

  /** Whether the arguments from `from` to `to` are each a literal that is no record and holds none. */
  function inertArguments(from: number, to: number): boolean {
    for (let k = skip(from); k < to;) {
      const end = argumentEnd(k);
      const literal = inertLiteralEnd(k);
      if (!(literal !== undefined && skip(literal) === end) && !/^(?:null|true|false|[-+]?\.?\d[\w.]*)$/.test(m.slice(k, end).trim())) return false;
      if (m[end] !== ",") break;
      k = skip(end + 1);
    }
    return true;
  }

  /**
   * Whether the variable `name`, the receiver at `at`, only ever holds literals the script writes and keeps
   * them to itself (FIX-285): it is declared by `var`, `let` or `const` in a run with the wrapper, so it is
   * no member of the global object; nothing binds or writes it but its assignments (`isPlain`), each a whole
   * inert literal (`inertLiteralEnd`); there is no `with` or `eval`; and every other use of it reads a member
   * or calls one that puts nothing but a literal into it: it is not handed on, aliased, stored, returned or
   * tested, and no member of it is written (`keptUse`).
   */
  function keepsLiterals(name: string, at: number): boolean {
    if (!handedUses.has(name)) handedUses.set(name, literalVariableUses(name));
    return handedUses.get(name)?.every((k) => k === at) ?? false;
  }
  /** For each variable that holds only literals the script writes, the offsets of its uses `keptUse` does not keep; undefined for any other. */
  const handedUses = new Map<string, number[] | undefined>();
  let wordsByName: Map<string, number[]> | undefined;
  /** The word before offset `k` (back over spaces), or undefined. */
  const wordBefore = (k: number): string | undefined => {
    const end = back(k - 1);
    let from = end;
    while (from >= 0 && isWordChar(m[from]!)) from--;
    return from < end ? m.slice(from + 1, end + 1) : undefined;
  };
  function literalVariableUses(name: string): number[] | undefined {
    if (options.raw || hasWith || namesEval || !isPlain(name)) return undefined;
    const sites = assignedAt.get(name) ?? [];
    if (sites.length === 0 || sites.length > MAX_SPELLINGS) return undefined;
    if (
      !sites.every((k) => {
        const end = inertLiteralEnd(k);
        return end !== undefined && isValueEnd(end);
      })
    )
      return undefined;
    if (!wordsByName) {
      wordsByName = new Map();
      for (let i = 0; i < wordName.length; i++) {
        const list = wordsByName.get(wordName[i]!);
        if (list) list.push(i);
        else wordsByName.set(wordName[i]!, [i]);
      }
    }
    const uses = wordsByName.get(name) ?? [];
    // Declared by `var`, `let` or `const`, and by no `function` or `class`.
    const declarers = uses.map((i) => wordBefore(wordStart[i]!));
    if (!declarers.some((word) => word === "var" || word === "let" || word === "const")) return undefined;
    if (declarers.some((word) => word === "function" || word === "class") || uses.some((i) => m[back(wordStart[i]! - 1)] === "*")) return undefined;
    return uses.filter((i) => !keptUse(wordStart[i]!, wordEnd[i]!)).map((i) => wordStart[i]!);
  }

  /** A use of a variable that keeps literals to itself (see keepsLiterals), from `start` to `end`. */
  function keptUse(start: number, end: number): boolean {
    const before = back(start - 1);
    // A member of another value by that name.
    if (m[before] === "." && m[before - 1] !== ".") return true;
    if (/(?:\+\+|--|(?<![\w$])delete)\s*$/.test(m.slice(Math.max(0, start - 8), start))) return false;
    // Its declaration, or an assignment `assignedAt` lists.
    if (/(?:^|[^\w$])(?:var|let|const)\s*$/.test(m.slice(Math.max(0, start - 8), start))) return true;
    const after = skip(end);
    if (m[after] === "=" && m[after + 1] !== "=" && m[after + 1] !== ">") return true;
    // The receiver of its own method run by `call` or `apply` (`rows.push.apply(rows, …)`), judged where the method is named.
    if ((m[after] === "," || m[after] === ")") && m[before] === "(") {
      const how = back(before - 1);
      const word = wordBefore(how + 1);
      const dot = word === undefined ? -1 : back(how - word.length);
      const method = m[dot] === "." ? back(dot - 1) : -1;
      const methodWord = method < 0 ? undefined : wordBefore(method + 1);
      const owner = methodWord === undefined ? -1 : back(method - methodWord.length);
      if ((word === "call" || word === "apply") && methodWord !== undefined && m[owner] === "." && wordBefore(owner) === m.slice(start, end)) return true;
    }
    const written = (k: number): boolean => {
      WRITES_NAME.lastIndex = k;
      PLAIN_ASSIGN.lastIndex = k;
      return WRITES_NAME.test(m) || PLAIN_ASSIGN.test(m);
    };
    let past: number;
    let method: string | undefined;
    if (m[after] === "." && m[after + 1] !== ".") {
      const w = skip(after + 1);
      const word = wordAt(w);
      if (word === undefined) return false;
      method = decodeEscapes(word);
      past = w + word.length;
    } else if (m[after] === "[") {
      const close = brackets.get(after);
      if (close === undefined) return false;
      const key = stringAt.get(skip(after + 1));
      method = key && skip(key.end) === close ? key.value : undefined;
      past = close + 1;
    } else return false;
    const next = skip(past);
    // A member written, or a tag.
    if (written(past) || m[next] === "[" || m[next] === "`") return false;
    if (m[next] === "." && m[next + 1] !== ".") {
      // The method run by `call` or `apply` (`rows.push.apply(rows, ['a'])`), as its call with the values it puts in.
      const w = skip(next + 1);
      const how = wordAt(w);
      const open = how === undefined ? -1 : skip(w + how.length);
      const close = brackets.get(open);
      if ((how !== "call" && how !== "apply") || m[open] !== "(" || close === undefined || method === undefined) return false;
      if (!LIST_FILLERS.has(method)) return true;
      const end = argumentEnd(skip(open + 1));
      if (m[end] !== ",") return true;
      const rest = skip(end + 1);
      if (how === "call") return inertArguments(rest, close);
      const list = inertLiteralEnd(rest);
      return m[rest] === "[" && list !== undefined && skip(list) === close;
    }
    if (m[next] !== "(") return true;
    if (method === undefined) return false;
    const close = brackets.get(next);
    return !LIST_FILLERS.has(method) || (close !== undefined && inertArguments(next + 1, close));
  }

  /**
   * Whether `method` of the variable `name` is a record's own method (FIX-285), as the walk reads it: the
   * variable only ever holds a record the script creates by `new`, as the whole value of each assignment,
   * of a class it gives no other value, and nothing binds or writes it otherwise (`isPlain`); and nothing
   * may have put another function in the method's place: no member of its name, `prototype` or `__proto__`
   * written, nor the name in a string, no member of any value written by a name the scan cannot read, no
   * writer of members, no `with`.
   */
  function ownRecordMethod(name: string, method: string): boolean {
    if (hasWith || runsWriter || !isPlain(name) || !isPlain(method) || !isPlain("prototype") || !isPlain("__proto__") || spellsWord(method)) return false;
    if (anyUnnamedWrite) return false;
    const sites = assignedAt.get(name) ?? [];
    return (
      sites.length > 0 &&
      sites.length <= MAX_SPELLINGS &&
      sites.every((k) => {
        const created = wordAt(k) === "new" ? createdAt(k) : undefined;
        const chain = chainAt(k + "new".length);
        if (created === undefined || !chain || !isValueEnd(created)) return false;
        const [root, ...members] = chain.name.split(".");
        return !isReplaced(root!) && !isReplaced(stripGlobal(chain.name).split(".")[0]!) && !members.some((member) => rewrittenMembers.has(member));
      })
    );
  }

  /**
   * The record a function run is given as its receiver, the argument from `at` (FIX-285): `tables` are
   * those the scan ties it to, undefined where it cannot; undefined for a value that is no record the
   * script creates. A record created there or held in a variable, whole, is tied as the scan ties it;
   * one inside the argument (`(gr)`, `c ? gr : r`, `[gr][0]`), a spread, or a value the scan cannot type
   * in a script that lets a record go where the scan does not follow it, is not.
   */
  function receiverRecordAt(at: number): { tables: string[] | undefined } | undefined {
    if (m.startsWith("...", at)) return recordLetGo() ? { tables: undefined } : undefined;
    const end = argumentEnd(at);
    const created = createdAt(at);
    if (created !== undefined && skip(created) === end) return { tables: creationAt(at)?.tables };
    const name = wordAt(at);
    const variable = name === undefined ? undefined : decodeEscapes(name);
    if (variable !== undefined && skip(at + name!.length) === end && holdsRecord(variable)) return { tables: variableRecord(variable)?.tables };
    const [first, last] = wordsIn(at, end);
    for (let i = first; i < last; i++) {
      const word = wordName[i]!;
      const isCreation = (word === "new" || word === "A4S") && createdAt(wordStart[i]!) !== undefined;
      if (isCreation || (holdsRecord(word) && usedWhole(wordStart[i]!, wordEnd[i]!))) return { tables: undefined };
    }
    return mayBeAny(at, end) && recordLetGo() ? { tables: undefined } : undefined;
  }

  /**
   * A record among the arguments from `at` to `close`, any of which a function method run by another
   * (`Function.prototype.call.call(f, gr)`, `Reflect.apply.call(null, f, gr, a)`) may run its function on
   * (FIX-285): not tied; or, in a script that lets a record go where the scan does not follow it, an
   * argument that may be any value.
   */
  function recordsIn(at: number, close: number): { tables: undefined } | undefined {
    const [first, last] = wordsIn(at, close);
    for (let i = first; i < last; i++) {
      const word = wordName[i]!;
      const isCreation = (word === "new" || word === "A4S") && createdAt(wordStart[i]!) !== undefined;
      if (isCreation || (holdsRecord(word) && usedWhole(wordStart[i]!, wordEnd[i]!))) return { tables: undefined };
    }
    for (let k = skip(at); k < close && recordLetGo();) {
      const end = argumentEnd(k);
      if (m.startsWith("...", k) || mayBeAny(k, end)) return { tables: undefined };
      if (m[end] !== ",") break;
      k = skip(end + 1);
    }
    return undefined;
  }

  /**
   * A function run with another receiver (FIX-285): `f.call(r)`, `f.apply(r, a)`, `f.bind(r)`,
   * `Reflect.apply(f, r, a)` and an array method's callback with its `thisArg` may call any method of a
   * record `r` the script creates, a write on it as where the function is called on it: its tables'
   * rules where the scan ties the record, WRITE-UNRESOLVED-TABLE where it cannot (receiverRecordAt).
   * Not the script's own function, whose body the scan reads; nor, through `.call`, `.apply` or `.bind`,
   * a write method, judged as the method; nor an ECMAScript built-in, which calls no method of it,
   * unless it runs another function in turn (`Function.prototype.call`, `Reflect.apply`). `fn` is the
   * function as the scan spells it, undefined where it cannot; the receiver's argument starts at `at`, and
   * the arguments end at `close`; `noted`: the call already counts as a write of the never list's names.
   */
  function runWith(
    offset: number,
    how: string,
    fn: string | undefined,
    at: number,
    close: number,
    reflected: boolean,
    noted: boolean,
    anyArgument = false,
  ): void {
    const method = fn?.split(".").pop();
    const runsAnother =
      anyArgument || method === "call" || method === "apply" || method === "bind" || isReflectApplyName(fn) || (fn !== undefined && WRITER_FUNCTIONS.test(fn));
    if (fn !== undefined && !fn.includes(".") && ownFunctions.has(fn)) return;
    if (fn !== undefined && !runsAnother && serverGlobal(stripGlobal(fn).split(".")[0]!)?.id === "ecmascript") return;
    const isWriteMethod = method !== undefined && NEVER_DML_METHODS.has(method);
    if (isWriteMethod && !reflected) return;
    // A record's own method (`gr.getValue.call(other, …)`) writes only where it is a write method, as on the
    // walk, where nothing may have put another value in the variable or another function in the method's place.
    const parts = fn?.split(".") ?? [];
    if (parts.length === 2 && !runsAnother && !isWriteMethod && ownRecordMethod(parts[0]!, parts[1]!)) return;
    // The script's own list's built-in that runs no other function (`rows.push.apply(rows, more)`) reaches no code the scan does not read.
    if (parts.length === 2 && !runsAnother && ownListMethod(parts[0]!, parts[1]!)) return;
    // A function method run by another may run its function on any of the arguments.
    const record = runsAnother ? recordsIn(at, close) : receiverRecordAt(at);
    if (!record) return;
    if (!noted) {
      writes.push({ offset, what: `${how}()`, ops: NEVER_OPS });
      anyMethodCalls.push(offset);
    }
    tableWrite(offset, `${how}()`, isWriteMethod ? neverMethodOps(method) : NEVER_OPS, record.tables);
    // A write as where the function is called on the record: `--write` at least, as `gr.update()` asks.
    if (record.tables && !inDoubt.has(record.tables))
      hit(offset, "WRITE-DML", `${how}()`, "runs a function with the record as its receiver, which may write it");
  }

  /**
   * `f.call(…)`, `f.apply(…)`, `f.bind(…)` and `Reflect.apply(f, r, a)`, whose `(` is at `paren` (FIX-285); `receiver`
   * is `f` as the scan spells it, `method` the name of the member `call` (or another) is read off. An array method's own
   * `call`, `apply` or `bind`, and `Reflect.apply` of one, run its callback with the `this` after it too.
   */
  function receiverRun(offset: number, how: string, receiver: string | undefined, paren: number | undefined, method?: string): void {
    const end = paren === undefined ? undefined : brackets.get(paren);
    if (paren === undefined || end === undefined) return;
    const at = skip(paren + 1);
    if (how !== "apply" || !isReflectName(receiver)) {
      const shift = callbackShift(receiver, method);
      if (shift >= 0) {
        if (how === "apply") argumentListRun(offset, how, at, end, 1, shift);
        else runCallback(offset, how, at, end, shift + 1, true);
      }
      return runWith(offset, how, receiver, at, end, false, true);
    }
    // The function is the first argument, the receiver the second; a spread may hide either.
    if (m.startsWith("...", at)) return runWith(offset, how, undefined, at, end, true, true);
    const close = argumentEnd(at);
    if (m[close] !== ",") return;
    const chain = chainAt(at);
    const fn = chain && skip(chain.end) === close ? chain.name : undefined;
    // `Reflect.apply(Array.prototype.forEach, list, [f, r])`: the list of arguments is the third.
    const shift = callbackShift(fn, fn === undefined ? undefined : fn.split(".").pop());
    if (shift >= 0) argumentListRun(offset, how, at, end, 2, shift);
    runWith(offset, how, fn, skip(close + 1), end, true, true);
  }

  /**
   * Where an array method's callback stands among its arguments (FIX-285): 0 for one of THIS_ARG_METHODS,
   * 1 for `Array.from` (also where the scan cannot spell what `from` is read off); -1 for any other.
   */
  function callbackShift(fn: string | undefined, method: string | undefined): number {
    const name = method ?? fn?.split(".").pop();
    if (name === undefined) return -1;
    if (THIS_ARG_METHODS.has(name)) return 0;
    return name === "from" && fromMayBeArrays(fn) ? 1 : -1;
  }

  /**
   * Whether `from`, spelled `fn` (undefined where the scan cannot spell it), may be `Array.from` (FIX-285): read off
   * Array, a value the scan cannot spell or a variable, which may hold Array; not off another platform global.
   */
  function fromMayBeArrays(fn: string | undefined): boolean {
    const owner = fn?.replace(/^(?:(?:global|globalThis|this)\.)+/, "").split(".");
    if (owner === undefined || owner.length !== 2) return owner === undefined || owner.length < 2;
    return owner[0] === "Array" || serverGlobal(owner[0]!) === undefined;
  }

  let reflectNames: { aliases: ReadonlySet<string>; applies: ReadonlySet<string> } | undefined;
  /**
   * The variables that may hold Reflect (`var R = Reflect`, `aliases`), and the ones that may hold its `apply`
   * (`applies`, FIX-285): assigned a value in which Reflect, or such an alias, has its `apply` or a member by a
   * bracketed name read, or another such variable is named; or bound by a pattern whose value is Reflect, by
   * any of its names (`var { apply: run } = Reflect`). In a script that names Reflect only.
   */
  function reflectVariables(): { aliases: ReadonlySet<string>; applies: ReadonlySet<string> } {
    if (reflectNames) return reflectNames;
    const aliases = new Set<string>();
    const applies = new Set<string>();
    reflectNames = { aliases, applies };
    if (!/(?<![\w$.])Reflect(?![\w$])/.test(m)) return reflectNames;
    const isReflect = (chain: string): boolean => {
      const name = chain.replace(/^(?:(?:global|globalThis|this)\.)+/, "");
      return name === "Reflect" || aliases.has(name);
    };
    const exactly = (k: number): boolean => {
      const chain = chainAt(k);
      return chain !== undefined && isReflect(chain.name) && isValueEnd(chain.end);
    };
    /** Whether the value from `k` reads Reflect's `apply`, or a member of Reflect by a bracketed name, or names such a variable. */
    const readsApply = (k: number): boolean => {
      const [first, last] = wordsIn(k, argumentEnd(k));
      for (let i = first; i < last; i++) {
        if (applies.has(wordName[i]!)) return true;
        const chain = chainAt(wordStart[i]!);
        const parts = chain?.name.split(".") ?? [];
        for (let j = 0; j < parts.length; j++) {
          if (!isReflect(parts.slice(0, j + 1).join("."))) continue;
          if (parts[j + 1] === "apply") return true;
          if (j + 1 === parts.length && (m[chain!.end] === "[" || (m[chain!.end] === "?" && m[skip(chain!.end + 2)] === "["))) return true;
        }
      }
      return false;
    };
    for (let changed = true, rounds = 0; changed && rounds <= MAX_CHAIN; rounds++) {
      changed = false;
      for (const [name, sites] of assignedAt) {
        if (!aliases.has(name) && sites.some(exactly)) {
          aliases.add(name);
          changed = true;
        }
        if (!applies.has(name) && sites.some(readsApply)) {
          applies.add(name);
          changed = true;
        }
      }
    }
    // A pattern whose value is Reflect: every name in it.
    for (const match of m.matchAll(/\}\s*=(?![=>])/g)) {
      if (!exactly(skip(match.index + match[0].length))) continue;
      const open = brackets.get(match.index);
      if (open === undefined) continue;
      const [first, last] = wordsIn(open, match.index);
      for (let i = first; i < last; i++) applies.add(wordName[i]!);
    }
    return reflectNames;
  }

  let objectKeyed: { keys: ReadonlySet<string>; computed: boolean } | undefined;
  /**
   * The keys of the script's objects written as strings (`{ 'push': f }`), and whether a key is computed (`{ [k]: f }`,
   * `{ [k]() {} }`): a `[` or a string after `{` or `,` whose end a `:` follows, or a `(` (FIX-285).
   */
  function keyedObjects(): { keys: ReadonlySet<string>; computed: boolean } {
    if (objectKeyed) return objectKeyed;
    const keys = new Set<string>();
    let computed = false;
    for (let k = 0; k < m.length; k++) {
      if (m[k] !== "{" && m[k] !== ",") continue;
      const at = skip(k + 1);
      const literal = stringAt.get(at) ?? templateAt.get(at);
      const end = m[at] === "[" ? (brackets.get(at) ?? m.length) + 1 : literal?.end;
      if (end === undefined || (m[skip(end)] !== ":" && m[skip(end)] !== "(")) continue;
      if (m[at] === "[" || templateAt.has(at)) computed = true;
      else keys.add(stringAt.get(at)!.value);
    }
    return (objectKeyed = { keys, computed });
  }

  /** Whether `receiver`, as the scan spells it, is Reflect or a variable that may hold it (FIX-285). */
  function isReflectName(receiver: string | undefined): boolean {
    if (receiver === undefined) return false;
    const name = receiver.replace(/^(?:(?:global|globalThis|this)\.)+/, "");
    return name === "Reflect" || (!name.includes(".") && reflectVariables().aliases.has(name));
  }

  /** Whether `fn`, as the scan spells it, may be Reflect's `apply`: read off Reflect, or a variable that may hold it (FIX-285). */
  function isReflectApplyName(fn: string | undefined): boolean {
    if (fn === undefined) return false;
    if (fn.endsWith(".apply") && isReflectName(fn.slice(0, -".apply".length))) return true;
    return !fn.includes(".") && reflectVariables().applies.has(fn);
  }

  /**
   * Whether `method` of the variable `name` is a built-in of the script's own list or object that runs no function it
   * is given (FIX-285: `rows.push.apply(rows, more)`), as the walk reads it: the variable is declared by `var`, `let`
   * or `const`, in a run with the wrapper, each assignment of it a whole list or object literal, and nothing binds or
   * writes it otherwise (`isPlain`); and nothing may have put another function in the method's place: no member of
   * its name, `prototype` or `__proto__` written, no member by a name the scan cannot read, no object key of the
   * method's name nor one the scan cannot read, no writer of members, no `with`, no `eval`.
   */
  function ownListMethod(name: string, method: string): boolean {
    if (!OWN_BUILT_INS.has(method) || options.raw || hasWith || namesEval || runsWriter) return false;
    if (!isPlain(name) || !isPlain(method) || !isPlain("prototype") || !isPlain("__proto__") || anyUnnamedWrite) return false;
    objectKeys ??= new Set([...m.matchAll(/[{,]\s*([A-Za-z_$][\w$]*)\s*:(?!:)/g)].map((match) => match[1]!));
    if (objectKeys.has(method) || keyedObjects().computed || keyedObjects().keys.has(method)) return false;
    const sites = assignedAt.get(name) ?? [];
    if (sites.length === 0 || sites.length > MAX_SPELLINGS) return false;
    if (!sites.every((k) => (m[k] === "[" || m[k] === "{") && brackets.get(k) !== undefined && isValueEnd(brackets.get(k)! + 1))) return false;
    if (!wordsByName) {
      wordsByName = new Map();
      for (let i = 0; i < wordName.length; i++) {
        const list = wordsByName.get(wordName[i]!);
        if (list) list.push(i);
        else wordsByName.set(wordName[i]!, [i]);
      }
    }
    const declarers = (wordsByName.get(name) ?? []).map((i) => wordBefore(wordStart[i]!));
    return declarers.some((word) => word === "var" || word === "let" || word === "const") && !declarers.some((word) => word === "function" || word === "class");
  }

  /**
   * The callback of an array method run through `apply` or `Reflect.apply` (FIX-285): its arguments are the
   * list given as the argument at `index` from `at` (before `end`), the callback `shift` elements into it.
   * A list that is no literal, or a spread before it, may hold any function and any `this`.
   */
  function argumentListRun(offset: number, how: string, at: number, end: number, index: number, shift: number): void {
    let k = at;
    for (let i = 0; i < index; i++) {
      if (m.startsWith("...", k)) return runWith(offset, how, undefined, k, end, false, true, true);
      const close = argumentEnd(k);
      if (m[close] !== ",") return;
      k = skip(close + 1);
    }
    const close = m[k] === "[" ? brackets.get(k) : undefined;
    if (close === undefined || skip(close + 1) !== argumentEnd(k)) return runWith(offset, how, undefined, k, end, false, true, true);
    runCallback(offset, how, skip(k + 1), close, shift, true);
  }

  /**
   * An array method's callback, the argument `count` arguments from `at` on (before `end`), run with the one after
   * it as `this` (FIX-285). A spread before it or in its place may hide either; the script's own function
   * written in place is read by the scan.
   */
  function runCallback(offset: number, how: string, at: number, end: number, count: number, noted: boolean): void {
    let k = at;
    for (let i = 0; i < count; i++) {
      if (m.startsWith("...", k)) return runWith(offset, how, undefined, k, end, false, noted, true);
      const close = argumentEnd(k);
      if (m[close] !== ",") return;
      k = skip(close + 1);
    }
    if (m.startsWith("...", k)) return runWith(offset, how, undefined, k, end, false, noted);
    const close = argumentEnd(k);
    if (m[close] !== "," || wordAt(k) === "function" || /^(?:\([^()]*\)|[\w$]+)\s*=>/.test(m.slice(k, close))) return;
    const chain = chainAt(k);
    runWith(offset, how, chain && skip(chain.end) === close ? chain.name : undefined, skip(close + 1), end, false, noted);
  }

  /** An array method's callback, or `Array.from`'s, run with the argument after it as `this`; the call's `(` is at `paren` (FIX-285). */
  function callbackRun(offset: number, how: string, receiver: string | undefined, paren: number | undefined): void {
    const end = paren === undefined ? undefined : brackets.get(paren);
    if (paren === undefined || end === undefined) return;
    if (how === "from" && stripGlobal(receiver ?? "") !== "Array") return;
    runCallback(offset, how, skip(paren + 1), end, how === "from" ? 1 : 0, false);
  }

  /** A function run on a record as where it is called on it, a write of every op on its tables: tied where `tables` are (FIX-285). */
  function recordRun(offset: number, what: string, tables: string[] | undefined, tier = true): void {
    writes.push({ offset, what, ops: NEVER_OPS });
    anyMethodCalls.push(offset);
    tableWrite(offset, what, NEVER_OPS, tables);
    // A write by any method: `--write` at least, as `gr.update()` asks (review round 2); a method its class does not
    // list is of unknown effect, `EXEC-UNMODELED`'s.
    if (tier && tables && !inDoubt.has(tables))
      hit(offset, "WRITE-DML", what, "runs code the scan does not read with the record as its receiver, which may write it");
  }

  let storedMembers: { names: ReadonlySet<string>; any: boolean } | undefined;
  /**
   * The members of a variable that holds a record the script writes a value other than a literal to (FIX-285:
   * `gr.check = f`, `gr['check'] = f`), any where one is written by a name the scan cannot spell or `__proto__`
   * is written: a call of such a member on a record runs that value on it.
   */
  function stored(): { names: ReadonlySet<string>; any: boolean } {
    if (storedMembers) return storedMembers;
    const names = new Set<string>();
    let any = false;
    const inert = (k: number): boolean =>
      inertLiteralEnd(k) !== undefined || /^(?:null|undefined|true|false|[-+]?\.?\d[\w.]*)\s*(?:[;,)}\]]|$)/.test(m.slice(k, k + 64));
    for (let i = 0; i < wordName.length; i++) {
      if (!holdsRecord(wordName[i]!)) continue;
      const after = skip(wordEnd[i]!);
      if (m[after] === "." && m[after + 1] !== ".") {
        const w = skip(after + 1);
        const word = wordAt(w);
        if (word === undefined || !assigned(w + word.length)) continue;
        const name = decodeEscapes(word);
        if (name === "__proto__") any = true;
        else if (!inert(skip(skip(w + word.length) + 1))) names.add(name);
      } else if (m[after] === "[") {
        const close = brackets.get(after);
        if (close === undefined || !assigned(close + 1) || inert(skip(skip(close + 1) + 1))) continue;
        const key = stringAt.get(skip(after + 1));
        if (key && skip(key.end) === close && key.value !== "__proto__") names.add(key.value);
        else any = true;
      }
    }
    return (storedMembers = { names, any });
  }

  let calledMembers: { names: ReadonlySet<string>; any: boolean } | undefined;
  /**
   * The names of the members the script runs on a value with it as their `this` (review round 2): called, tagged or
   * run through their own `call`, `apply` or `bind` (`o.m()`, `o?.m()`, `o.m?.()`, `o['m']()`, `o.m.call(o)`), also a
   * member a variable holds that is run through `call` or `apply`; `any` where one may run by a name the scan cannot
   * read: a computed call, a variable of the kind it cannot read, `with`, `eval`.
   */
  function scanCalled(): { names: ReadonlySet<string>; any: boolean } {
    if (calledMembers) return calledMembers;
    const names = new Set<string>();
    let any = hasWith || namesEval;
    const runs = (end: number): boolean => {
      const after = skip(end);
      if (m[after] === "(" || m[after] === "`" || isOptionalCall(end)) return true;
      if (m[after] !== "." || m[after + 1] === ".") return false;
      const w = skip(after + 1);
      const word = wordAt(w);
      return (word === "call" || word === "apply" || word === "bind") && (m[skip(w + word.length)] === "(" || isOptionalCall(w + word.length));
    };
    for (const match of m.matchAll(MEMBER_WORD)) {
      const raw = match[1]!;
      if (runs(match.index + match[0].length)) names.add(decodeEscapes(raw));
    }
    for (let i = 0; i < wordName.length && !any; i++) {
      if (!runs(wordEnd[i]!)) continue;
      if (!ownFunctions.has(wordName[i]!) && m[skip(wordEnd[i]!)] === ".") {
        // A variable run through `call` or `apply`: the members its assignments read.
        for (const k of assignedAt.get(wordName[i]!) ?? []) {
          const chain = chainAt(k);
          if (chain && chain.name.includes(".")) names.add(chain.name.split(".").pop()!);
          else if (!chain || m[skip(chain.end)] === "[") any = true;
        }
      }
    }
    for (const s of strings) {
      const [open, close] = [back(s.start - 1), skip(s.end)];
      if (m[open] === "[" && m[close] === "]" && memberBracket(back(open - 1)) && runs(close + 1)) names.add(s.value);
    }
    for (let close = m.indexOf("]"); close !== -1 && !any; close = m.indexOf("]", close + 1)) {
      const open = brackets.get(close);
      if (open === undefined || !memberBracket(back(open - 1)) || !runs(close + 1)) continue;
      const key = stringAt.get(skip(open + 1));
      if (!(key && skip(key.end) === close)) any = true;
    }
    return (calledMembers = { names, any });
  }

  /** True where the script may run a member of `name` on a value it is put on: a conversion's, one it runs, or one the scan cannot read (review round 2). */
  const scanRunnable = (name: string | undefined): boolean =>
    name === undefined || CONVERSION_NAMES.has(name) || scanCalled().any || scanCalled().names.has(name);

  /** Whether the value from `k` may be code the scan does not read: no literal, number, list or object written in place, nor the script's own function or class (review round 2). */
  function valueMayBeCode(k: number): boolean {
    const end = argumentEnd(k);
    const text = m.slice(k, end).trim();
    if (/^(?:null|undefined|true|false|NaN|Infinity|[-+]?\.?\d[\w.]*)$/.test(text) || /^(?:[!~]|typeof\b|void\b)/.test(text)) return false;
    const literal = stringAt.get(k) ?? templateAt.get(k);
    if (literal && skip(literal.end) === end) return false;
    if (m[k] === "[" || m[k] === "{") return false;
    const word = wordAt(k);
    return !(word === "function" || word === "class" || /^(?:\([^()]*\)|[\w$]+)\s*=>/.test(text));
  }

  /**
   * A function that may be code the scan does not read, put at `offset` on the value the scan spells `receiver`
   * (undefined where it cannot) under `name` (undefined where it cannot read it), its value from `valueAt` (review
   * round 2): it runs with that value as `this` wherever the script runs that member, or converts the value. On a
   * variable that holds a record, a run on it; on a value the scan cannot type, in a script that lets a record go
   * where it does not follow it, a run on a record it cannot tie. `__proto__` gives the value every member of another.
   */
  function storedFunction(offset: number, name: string | undefined, receiver: string | undefined, valueAt: number, receiverEnd: number): void {
    if (name !== "__proto__" && (!scanRunnable(name) || !valueMayBeCode(valueAt))) return;
    const what = `${name ?? "a member"} = …`;
    if (receiver !== undefined && !receiver.includes(".") && holdsRecord(receiver)) return recordRun(offset, what, variableRecord(receiver)?.tables);
    if (!recordLetGo()) return;
    const single = receiver !== undefined && /^[A-Za-z_$][\w$]*$/.test(receiver) ? receiver : undefined;
    if (single !== undefined && single !== "this" && single !== "arguments") {
      if (serverGlobal(single) !== undefined && !mayRebind(single) && !holdsRecordIn(single)) return;
      // A variable that keeps literals to itself but for this write holds no record.
      if (keepsLiterals(single, receiverEnd - single.length + 1)) return;
    }
    recordRun(offset, what, undefined);
  }

  /** Whether the script puts a record into a member of `name` (`gs.r = gr`): a crude test of the words written there. */
  function holdsRecordIn(name: string): boolean {
    return writtenOn().has(name) && recordLetGo();
  }

  /**
   * An object literal that may give a key the script may run a value that may be code the scan does not read, and
   * holds a record (review round 2: `{ r: gr, toString: f }`): that code runs with the object as `this`. The object's
   * braces are found back from the key within MAX_OPERAND characters; past them, it counts (fail closed).
   */
  /**
   * FIX-285 review round 3, on the scan: each use of a record the script makes (a variable every assignment of which creates
   * one, its aliases, one created in place) is one the scan models exactly, or an escape (record-escapes.ts): a method
   * its class lists called on it, a field read, a field set to a value that is no code, a test, a comparison, a
   * conversion, a platform function that only prints or reads it, and a top-level return are modelled; a member its
   * class does not list is run (`unlisted`); a function the scan does not read may run with it as `this` or be put on
   * it (`run`); anything else hands it to code the scan may not read (`handoff`). An escape counts as a write by any
   * method where the lead's call of 09:55, 2026-12-18 says (`escapeCounts`).
   */
  function recordEscapesScan(): void {
    if (hasWith) return;
    const tablesKey = (tables: string[] | undefined): string => (tables === undefined ? "?" : tables.join(","));
    // A use reads the same for any table the never list does not list (record-escapes.ts `escapeKey`).
    const placesKey = (tables: string[] | undefined): string =>
      tables === undefined ? "?" : [...new Set(tables.map((t) => (isListedTable(t) ? t : "*")))].sort().join(",");
    const reported = new Set<string>();
    const report = (offset: number, name: string, tables: string[] | undefined, kind: EscapeKind, how: string): void => {
      const cls = tables === undefined ? "unnamed" : recordClass(tables);
      if (!escapeCounts(kind, cls)) return;
      // Once per offset and record: another record at the same use counts too.
      const key = `${offset}|${kind === "run" ? "run" : ""}|${tablesKey(tables)}`;
      if (reported.has(key)) return;
      reported.add(key);
      recordRun(offset, `${name}, ${how} (code the scan does not read may write it by any method),`, tables, kind === "run");
    };
    // The names the script declares (by `var`, `let` or `const`, also later in a list, a function, a class, a parameter,
    // a pattern): any other it assigns is the global object's, as with `--raw` one declared outside every function is.
    let declaredNames: Set<string> | undefined;
    const topDeclared = new Set<string>();
    const declaredName = (name: string): boolean => {
      if (!declaredNames) {
        declaredNames = new Set<string>(bound);
        for (const match of m.matchAll(/(?<![\w$.])(?:var|let|const)\s+/g)) {
          let k = match.index + match[0].length;
          for (let names = 0; names < MAX_ARGUMENTS_SCAN; names++) {
            const at = skip(k);
            if (m[at] === "{" || m[at] === "[") {
              const close = brackets.get(at);
              if (close === undefined) break;
              k = close + 1;
            } else {
              const word = wordAt(at);
              if (word === undefined) break;
              declaredNames.add(decodeEscapes(word));
              if (depthAt(at) === 0) topDeclared.add(decodeEscapes(word));
              k = at + word.length;
            }
            let after = skip(k);
            if (m[after] === "=" && m[after + 1] !== "=") after = argumentEnd(skip(after + 1));
            if (m[after] !== ",") break;
            k = after + 1;
          }
        }
        for (const match of m.matchAll(DECLARATION)) declaredNames.add(match[1]!);
        for (const pattern of OTHER_WRITES.slice(2)) {
          for (const match of m.matchAll(pattern)) for (const group of match.slice(1)) for (const name of bindingNames(group ?? "")) declaredNames.add(name);
        }
      }
      return declaredNames.has(name) && !(options.raw === true && topDeclared.has(name));
    };
    /** A name the script declares or assigns: its own value, wherever it lives. */
    const ownName = (name: string): boolean => {
      declaredName(name);
      return declaredNames!.has(name) || declared.has(name);
    };
    let unseenRuns: boolean | undefined;
    /** Whether the script names code the scan does not read: a name it neither binds nor knows as the platform's, or one it replaces. */
    const mayRunUnseen = (): boolean => {
      if (unseenRuns !== undefined) return unseenRuns;
      unseenRuns = false;
      // An object literal's key (`{ found: true }`) names nothing.
      const isKey = (i: number): boolean => {
        const after = skip(wordEnd[i]!);
        return m[after] === ":" && m[after + 1] !== ":" && "{,".includes(m[back(wordStart[i]! - 1)] ?? "");
      };
      for (const [word, at] of wordsNamed) {
        if (SCRIPT_WORDS.has(word) || ownFunctions.has(word) || /^\d/.test(word)) continue;
        // A name the script binds or assigns (what it puts there is named apart), or the platform's global.
        if (ownName(word) || serverGlobal(word) !== undefined) continue;
        if (at.every(isKey)) continue;
        unseenRuns = true;
        break;
      }
      return unseenRuns;
    };
    // The opener a walk back from an offset finds, kept for each offset the walk passes: each is passed once.
    let openerOf: Int32Array | undefined;
    /** The opener of the brackets around `k` that is not closed before it: `(`, `[` or `{`; -1 at the top level. */
    const openerBefore = (k: number): number => {
      openerOf ??= new Int32Array(m.length + 1).fill(-2);
      const passed: number[] = [];
      let found = -1;
      for (let at = back(k - 1); at >= 0; at = back(at - 1)) {
        if (openerOf[at] !== -2) {
          found = openerOf[at]!;
          break;
        }
        passed.push(at);
        const c = m[at]!;
        if (")]}".includes(c)) {
          const open = brackets.get(at);
          if (open === undefined || open >= at) break;
          at = open;
        } else if ("([{".includes(c)) {
          found = at;
          break;
        } else if (c === ";") break;
      }
      for (const at of passed) openerOf[at] = found;
      return found;
    };
    const callees = new Map<number, { spelled: string; from: number } | undefined>();
    /** The callee before the `(` at `open`, as the scan spells it (`kgfixLib.keep`, `[0].forEach`), and where it starts; undefined for one in parentheses or a call's result. */
    const calleeBefore = (open: number): { spelled: string; from: number } | undefined => {
      if (callees.has(open)) return callees.get(open);
      const spell = (): { spelled: string; from: number } | undefined => {
        const last = back(open - 1);
        if (last < 0 || m[last] === ")" || m[last] === "]") return undefined;
        let from = last + 1;
        for (;;) {
          while (from > 0 && isWordChar(m[from - 1]!)) from--;
          const dot = back(from - 1);
          if (m[dot] === "." && m[dot - 1] !== ".") {
            const prev = back(dot - (m[dot - 1] === "?" ? 2 : 1));
            if (m[prev] === "]" || m[prev] === ")") return { spelled: `[]${m.slice(dot, last + 1).replace(/\s+/g, "")}`, from: brackets.get(prev) ?? prev };
            from = prev + 1;
            continue;
          }
          return {
            spelled: m
              .slice(from, last + 1)
              .replace(/\s+/g, "")
              .replace(/\?\./g, "."),
            from,
          };
        }
      };
      const known = spell();
      callees.set(open, known);
      return known;
    };
    // The bodies of functions and arrows around each offset, and each body's innermost enclosing body.
    let bodyDepth: Int32Array | undefined;
    const depthAt = (k: number): number => {
      if (!bodyDepth) {
        bodyDepth = new Int32Array(n + 1);
        for (const [from, to] of scopeBodies) {
          bodyDepth[from + 1]! += 1;
          bodyDepth[to]! -= 1;
        }
        for (let at = 1; at <= n; at++) bodyDepth[at]! += bodyDepth[at - 1]!;
      }
      return k >= 0 && k < n ? bodyDepth[k]! : 0;
    };
    let sortedBodies: Array<[number, number]> | undefined;
    let bodyParent: Int32Array | undefined;
    /** The innermost body of a function or an arrow that holds offset `k`; undefined at the top level. */
    const innermostBody = (k: number): [number, number] | undefined => {
      if (!sortedBodies || !bodyParent) {
        sortedBodies = [...scopeBodies].sort((a, b) => a[0] - b[0]);
        bodyParent = new Int32Array(sortedBodies.length).fill(-1);
        const open: number[] = [];
        for (let i = 0; i < sortedBodies.length; i++) {
          while (open.length > 0 && sortedBodies[open[open.length - 1]!]![1] < sortedBodies[i]![0]) open.pop();
          bodyParent[i] = open.length > 0 ? open[open.length - 1]! : -1;
          open.push(i);
        }
      }
      let lo = 0;
      let hi = sortedBodies.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sortedBodies[mid]![0] < k) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo - 1; i >= 0; i = bodyParent[i]!) if (sortedBodies[i]![1] > k) return sortedBodies[i];
      return undefined;
    };
    type Body = { params: string[]; from: number; to: number; readsArguments: boolean; scope: [number, number] | undefined };
    const bodies = new Map<string, Body | undefined>();
    /**
     * The parameters and body of the script's own function `name`, declared once by `function`, and the body it is
     * declared in; undefined where the scan cannot read them.
     */
    const ownBody = (name: string): Body | undefined => {
      if (!ownFunctions.has(name)) return undefined;
      if (bodies.has(name)) return bodies.get(name);
      const read = (): Body | undefined => {
        const declarations = [...m.matchAll(new RegExp(`(?:^|[^\\w$.])function\\s+${name.replace(/\$/g, "\\$")}\\s*\\(`, "g"))];
        // A name declared twice runs the declaration the scan may not pick.
        if (declarations.length !== 1) return undefined;
        const declaration = declarations[0]!;
        const open = declaration.index + declaration[0].length - 1;
        const close = brackets.get(open);
        if (close === undefined) return undefined;
        const body = skip(close + 1);
        const end = m[body] === "{" ? brackets.get(body) : undefined;
        if (end === undefined) return undefined;
        const params = m
          .slice(open + 1, close)
          .split(",")
          .map((p) => p.trim());
        if (!params.every((p) => p === "" || /^[A-Za-z_$][\w$]*$/.test(p))) return undefined;
        // A function that reads `arguments` may read and write its parameters through it.
        const readsArguments = /(?:^|[^\w$.])arguments(?![\w$])/.test(m.slice(body, end));
        return { params, from: body, to: end, readsArguments, scope: innermostBody(declaration.index + declaration[0].indexOf("function")) };
      };
      const known = read();
      bodies.set(name, known);
      return known;
    };
    const calls = new Map<number, { commas: number[]; spread: number }>();
    /** The top-level commas of the call or list whose `(` is `open`, and its first top-level spread. */
    const argumentsOf = (open: number): { commas: number[]; spread: number } => {
      let known = calls.get(open);
      if (known) return known;
      const commas: number[] = [];
      let spread = Infinity;
      const close = brackets.get(open) ?? m.length;
      for (let at = open + 1; at < close; at++) {
        const c = m[at]!;
        if ("([{".includes(c)) {
          const end = brackets.get(at);
          if (end !== undefined && end > at) at = end;
        } else if (c === ",") commas.push(at);
        else if (c === "." && m[at + 1] === "." && m[at + 2] === "." && spread === Infinity) spread = at;
      }
      calls.set(open, (known = { commas, spread }));
      return known;
    };
    /** The index of the argument at `start` in the call whose `(` is `open`: its top-level commas before it. */
    const argumentIndex = (open: number, start: number): number => {
      const { commas } = argumentsOf(open);
      let lo = 0;
      let hi = commas.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (commas[mid]! < start) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    /** Whether a value assigned from `k` may be code the scan does not read: no literal, operator's result, function written there, a platform function's or a record's method's result, a field, or a parameter of the run. */
    const mayBeCode = (k: number): boolean => {
      if (!valueMayBeCode(k)) return false;
      const end = argumentEnd(k);
      const text = m.slice(k, end).trim();
      if (/^A4S\.params\.[\w$]+$/.test(text)) return false;
      const chain = chainAt(k);
      if (chain && chain.end <= end) {
        const root = stripGlobal(chain.name).split(".")[0]!;
        // What a platform function or a record's method returns, and a record's field, are no code of the script.
        if (m[chain.end] === "(" && serverGlobal(root) !== undefined && !isReplaced(root) && !/^(?:Function|eval|Reflect|Object)$/.test(root)) return false;
        if (holdsRecord(root) && variableRecord(root) !== undefined) return false;
      }
      return true;
    };
    /** The words of the script by name, in order. */
    const wordsNamed = new Map<string, number[]>();
    for (let i = 0; i < wordName.length; i++) {
      const list = wordsNamed.get(wordName[i]!);
      if (list) list.push(i);
      else wordsNamed.set(wordName[i]!, [i]);
    }
    /** The words named `name` from offset `from` to offset `to`. */
    const wordsIn = (name: string, from: number, to: number): number[] => {
      const list = wordsNamed.get(name) ?? [];
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (wordStart[list[mid]!]! <= from) lo = mid + 1;
        else hi = mid;
      }
      const out: number[] = [];
      for (let i = lo; i < list.length && wordStart[list[i]!]! < to; i++) out.push(list[i]!);
      return out;
    };
    const queue: Array<{ name: string; tables: string[] | undefined; classes: readonly string[]; tied: boolean }> = [];
    const queued = new Set<string>();
    /** A variable whose uses count: one a record the script creates is assigned to (`tied`: the scan's write rules tie it), or an alias. */
    const enqueue = (name: string, tables: string[] | undefined, classes: readonly string[], tied = false): void => {
      const key = `${name}|${placesKey(tables)}|${classes.join(",")}`;
      if (queued.has(key)) return;
      queued.add(key);
      queue.push({ name, tables, classes, tied });
    };
    /** A body of the script's own function a record is followed into: whether it may return the record. */
    type Frame = { from: number; to: number; returns: boolean };
    const followed = new Map<string, boolean>();
    let follows = 0;
    let depth = 0;
    /**
     * The uses of a record the script's own function gets as its parameter `slot`, or as its `this`, each modelled or
     * an escape; whether the function may return it. Past {@link MAX_FOLLOW_DEPTH} functions inside each other, or
     * {@link MAX_FOLLOWS} in all, the record counts as handed to code the scan does not read (fail closed).
     */
    const follow = (own: Body, slot: number | "this", at: number, name: string, tables: string[] | undefined, classes: readonly string[]): boolean => {
      const key = `${own.from}|${slot}|${placesKey(tables)}|${classes.join(",")}`;
      const known = followed.get(key);
      if (known !== undefined) return known;
      if (depth >= MAX_FOLLOW_DEPTH || follows >= MAX_FOLLOWS) {
        report(at, name, tables, "handoff", "handed through more of the script's own functions than the scan follows");
        return true;
      }
      follows++;
      // While its body is read, a call of it inside it may return the record.
      followed.set(key, true);
      const frame: Frame = { from: own.from, to: own.to, returns: false };
      depth++;
      if (slot === "this") {
        for (const i of wordsIn("this", own.from, own.to)) {
          // `this` in a function inside it is that function's; in an arrow inside it, its own.
          if (fnDepth[wordStart[i]!] !== fnDepth[own.from + 1]) continue;
          use(wordStart[i]!, wordEnd[i]!, "this", tables, classes, frame);
        }
      } else {
        const param = own.params[slot];
        if (param !== undefined && param !== "") {
          for (const i of wordsIn(param, own.from, own.to)) {
            if (assigned(wordEnd[i]!)) {
              report(at, name, tables, "handoff", "handed to a function of the script's that writes its parameter, which the scan does not follow");
              continue;
            }
            use(wordStart[i]!, wordEnd[i]!, param, tables, classes, frame);
          }
        }
      }
      depth--;
      followed.set(key, frame.returns);
      return frame.returns;
    };
    /**
     * Whether the list or object literal opened at `open`, within the literals around it, is only the run's result
     * (`return [gr]` outside every function and arrow, which the wrapper prints): an object with no member that printing
     * may run (a getter, a setter, `toJSON`, `toString`, `valueOf`, a computed key, a function).
     */
    const onlyResult = (open: number): boolean => {
      for (let at = open, steps = 0; steps < MAX_FOLLOW_DEPTH * 8; steps++) {
        const close = brackets.get(at);
        if (close === undefined) return false;
        if (m[at] === "{" && /\bfunction\b|=>|\b(?:get|set)\s+[\w$]+\s*\(|\b(?:toJSON|toString|valueOf)\b|\[|\(/.test(m.slice(at + 1, close))) return false;
        const before = back(at - 1);
        if (m[before] === "," || m[before] === "[" || m[before] === ":") {
          // A list's element, or an object literal's value: the literal around it is the use.
          const outer = m[before] === "[" ? before : openerBefore(at);
          if (outer < 0 || m[outer] !== (m[before] === ":" ? "{" : "[") || (m[outer] === "[" && memberBracket(back(outer - 1)))) return false;
          at = outer;
          continue;
        }
        let from = before;
        while (from > 0 && isWordChar(m[from - 1]!)) from--;
        return m.slice(from, before + 1) === "return" && depthAt(at) === 0;
      }
      return false;
    };
    /** The use of the record standing from `start` to `end`: modelled, an escape, or an alias whose uses count too; `frame`, the body of the script's own function it is followed into. */
    const use = (start: number, end: number, name: string, tables: string[] | undefined, classes: readonly string[], frame?: Frame, tied = false): void => {
      const escape = (kind: EscapeKind, how: string): void => report(start, name, tables, kind, how);
      const listed = (member: string): boolean => isListedMethod(classes, member);
      const after = skip(end);
      // In parentheses of its own (`(gr).m()`): the group is the use.
      const opening = back(start - 1);
      if (m[opening] === "(" && brackets.get(opening) === after && m[skip(after + 1)] !== "=") {
        const head = back(opening - 1);
        let from = head + 1;
        while (from > 0 && isWordChar(m[from - 1]!)) from--;
        const word = m.slice(from, head + 1);
        if (!isCallParen(opening) && !["if", "while", "for", "switch", "catch", "with", "function"].includes(word))
          return use(opening, after + 1, name, tables, classes, frame, tied);
      }
      // A member: called (by `call`, `apply`, `bind` too), set, or read.
      if ((m[after] === "." && m[after + 1] !== ".") || (m[after] === "?" && m[after + 1] === "." && m[skip(after + 2)] !== "(")) {
        const w = skip(after + (m[after] === "?" ? 2 : 1));
        const raw = wordAt(w);
        if (raw === undefined) return escape("unlisted", "whose member the scan cannot read is run");
        const member = decodeEscapes(raw);
        const memberEnd = w + raw.length;
        if (isThisCall(memberEnd) || m[skip(memberEnd)] === "(" || m[skip(memberEnd)] === "`" || isOptionalCall(memberEnd)) {
          // Called on a record the scan's write rules tie, an unlisted member is theirs already (FIX-152's reading).
          if (!listed(member) && !(tied && !isThisCall(memberEnd))) escape("unlisted", `whose member its class does not list (${member}) is run`);
          return;
        }
        const valueAt = assignedValueAt(memberEnd);
        if (valueAt !== undefined && mayBeCode(valueAt)) escape("run", `given a value that may be code the scan does not read (${member})`);
        return;
      }
      if (m[after] === "[") {
        const close = brackets.get(after);
        const key = stringAt.get(skip(after + 1));
        const member = close !== undefined && key && skip(key.end) === close ? key.value : undefined;
        if (close === undefined) return escape("unlisted", "whose member the scan cannot read is run");
        if (isThisCall(close + 1) || m[skip(close + 1)] === "(" || m[skip(close + 1)] === "`" || isOptionalCall(close + 1)) {
          if ((member === undefined || !listed(member)) && !(tied && !isThisCall(close + 1)))
            escape("unlisted", `whose member its class does not list (${member ?? "a name the scan cannot read"}) is run`);
          return;
        }
        const valueAt = assignedValueAt(close + 1);
        if (valueAt !== undefined && mayBeCode(valueAt))
          escape("run", `given a value that may be code the scan does not read (${member ?? "by a name it cannot read"})`);
        return;
      }
      // `gr instanceof C` runs C's has-instance method with the record: one the scan does not read may get it.
      if (/^instanceof\b/.test(m.slice(after, after + 12))) {
        const right = chainAt(skip(after + "instanceof".length));
        const root = right ? stripGlobal(right.name).split(".")[0]! : undefined;
        if (root === undefined || ((serverGlobal(root) === undefined || isReplaced(root)) && !ownFunctions.has(root)))
          escape("handoff", "handed to a has-instance method the scan does not read");
        return;
      }
      // Called itself (a TypeError), or the operand of an operator that only reads it.
      if (m[after] === "(" || /^(?:[=!]==?|[<>]=?|[-+*\/%]|in\b)/.test(m.slice(after, after + 12))) return;
      const before = back(start - 1);
      const c = before >= 0 ? m[before]! : ";";
      const wordBefore = (() => {
        let from = before;
        while (from > 0 && isWordChar(m[from - 1]!)) from--;
        return isWordChar(c) ? m.slice(from, before + 1) : "";
      })();
      if (
        wordBefore === "typeof" ||
        wordBefore === "void" ||
        wordBefore === "delete" ||
        wordBefore === "new" ||
        wordBefore === "case" ||
        wordBefore === "in" ||
        wordBefore === "instanceof"
      )
        return;
      if (wordBefore === "return") {
        // Returned by the script's own function it is followed into: its callers get it; at the top level, the run's result.
        if (frame && start > frame.from && start < frame.to && depthAt(start) === depthAt(frame.from + 1)) {
          frame.returns = true;
          return;
        }
        if (depthAt(start) > 0) escape("handoff", "returned where the scan does not follow it");
        return;
      }
      if (wordBefore === "throw" || wordBefore === "yield") return escape("handoff", "thrown or yielded where the scan does not follow it");
      // An arrow's body: the arrow hands the record out to whoever calls it.
      if (c === ">" && m[before - 1] === "=") return escape("handoff", "returned by an arrow the scan does not follow");
      // A comparison, an operator that reads it, a template's value.
      if (c === "=" && "=!<>".includes(m[before - 1] ?? "")) return;
      if (c === "!" || c === "+" || c === "-" || c === "<" || c === ">" || c === "%" || c === "*" || c === "/" || (c === "{" && m[before - 1] === "$")) return;
      const logical = /[|&?]{2}$/.test(m.slice(Math.max(0, before - 2), before));
      // A compound operator that reads it (`s += gr`).
      if (c === "=" && !logical && "+-*/%&|^<>".includes(m[before - 1] ?? "")) return;
      if (c === "=") {
        // An assignment: of a variable (an alias, whose uses count too), or of a member (an object the scan does not follow).
        const to = back(before - (logical ? 3 : 1));
        if (m[to] === "]") return escape("handoff", "put in an object the scan does not follow");
        let from = to + 1;
        while (from > 0 && isWordChar(m[from - 1]!)) from--;
        const target = m.slice(from, to + 1);
        const dot = back(from - 1);
        if (m[dot] === "." && m[dot - 1] !== ".") return escape("handoff", "put in an object the scan does not follow");
        if (target === "" || !/^[A-Za-z_$][\w$]*$/.test(target)) return escape("handoff", "used where the scan does not follow it");
        if (!declaredName(target) && mayRunUnseen()) escape("handoff", "put in a variable of the global object, which code the scan does not read may read");
        enqueue(target, tables, classes);
        return;
      }
      if (c === ";" || c === "}" || (c === "{" && m[before - 1] !== "$") || before < 0) {
        // A statement of its own, or a block's first.
        const next = m[after];
        if (next === ";" || next === "}" || next === undefined || after >= m.length) return;
      }
      // An argument, an element, an object's value, a condition.
      const open = c === "(" || c === "[" || c === "{" ? before : openerBefore(start);
      if (open < 0) return escape("handoff", "used where the scan does not follow it");
      if (m[open] === "[") {
        if (memberBracket(back(open - 1))) return;
        if (onlyResult(open)) return;
        return escape("handoff", "put in a list the scan does not follow");
      }
      if (m[open] === "{") {
        if (onlyResult(open)) return;
        return escape("handoff", "put in an object the scan does not follow");
      }
      // `(`: a condition, a group, or a call.
      const callee = back(open - 1);
      let from = callee + 1;
      while (from > 0 && isWordChar(m[from - 1]!)) from--;
      const word = isWordChar(m[callee] ?? " ") ? m.slice(from, callee + 1) : "";
      if (["if", "while", "switch", "for", "catch", "function"].includes(word)) return;
      // A parameter list: of a function (`function f(gr)`), of an arrow (`(gr) => …`), or of a method (`f(gr) {`, its
      // body on the same line: a call there is no statement of its own).
      const groupEnd = brackets.get(open);
      if (groupEnd !== undefined && m[skip(groupEnd + 1)] === "=" && m[skip(groupEnd + 1) + 1] === ">") return;
      if (groupEnd !== undefined && m[skip(groupEnd + 1)] === "{" && !m.slice(groupEnd + 1, skip(groupEnd + 1)).includes("\n")) return;
      if (word === "with") return escape("unlisted", "inside with, where a bare name may run a member its class does not list");
      if (wordAt(back(from - 1) - "function".length + 1) === "function" || /function\s*$/.test(m.slice(Math.max(0, from - 10), from))) return;
      if (!isCallParen(open) || groupEnd === undefined) return escape("handoff", "used where the scan does not follow it");
      const index = argumentIndex(open, start);
      if (argumentsOf(open).spread < start) return escape("handoff", "handed on where the scan cannot tell which argument it is");
      const spelledAt = calleeBefore(open);
      if (spelledAt === undefined) return escape("run", "given to a function in parentheses the scan does not read, which may run with it as its this");
      const spelled = spelledAt.spelled;
      const parts = spelled.split(".");
      const method = parts[parts.length - 1]!;
      const target = parts.slice(0, -1).join(".");
      /** The call's value is the record, where the script's own function returns it: a use of it too. */
      const returned = (how: string, bound = false): void => {
        if (bound) return escape("handoff", how);
        // `new f(gr)` gives the record where f returns it: a value the scan does not follow.
        if (wordAt(back(spelledAt.from - 1) - 2) === "new") return escape("handoff", how);
        use(spelledAt.from, groupEnd + 1, name, tables, classes, frame);
      };
      /** The script's own function the call at `callAt` runs, declared where the call sees it. */
      const ownAt = (fn: string): Body | undefined => {
        const own = ownBody(fn);
        if (!own) return undefined;
        if (own.scope && !(open > own.scope[0] && open < own.scope[1])) return undefined;
        return own;
      };
      if (method === "call" || method === "apply" || method === "bind") {
        const own = target !== "" && !target.includes(".") && !target.startsWith("[]") ? ownAt(target) : undefined;
        if (index > 0) {
          // `f.call(x, gr)`: the script's own f gets it as a parameter.
          if (own && method === "call" && !own.readsArguments) {
            if (follow(own, index - 1, start, name, tables, classes)) returned("returned by a function of the script's the scan does not follow");
            return;
          }
          return escape("handoff", "handed to code the scan does not read");
        }
        const owner = target.split(".")[0]!;
        const ownerMethod = target.split(".").slice(1).join(".");
        if (
          ownerMethod !== "" &&
          !ownerMethod.includes(".") &&
          holdsRecord(owner) &&
          isListedMethod(variableRecord(owner)?.query ? QUERY_CLASSES : ["GlideRecord"], ownerMethod)
        )
          return;
        if (
          /^(?:Array|Object|String|Number|Function)\.prototype\.(?:slice|toString|hasOwnProperty|propertyIsEnumerable|valueOf|concat|indexOf|join)$/.test(
            stripGlobal(target),
          )
        )
          return;
        // The script's own function run with it as its `this`: the uses of `this` in its body count instead.
        if (own) {
          if (follow(own, "this", start, name, tables, classes))
            returned("returned, by a function of the script's bound to it, to code the scan does not read", method === "bind");
          return;
        }
        return escape("run", "run with code the scan does not read as its this");
      }
      if (stripGlobal(spelled) === "Reflect.apply") {
        if (index === 1) return escape("run", "run with code the scan does not read as its this, by Reflect's apply");
        return escape("handoff", "handed to code the scan does not read");
      }
      if (THIS_ARG_METHODS.has(method) && index === (stripGlobal(spelled) === "Array.from" ? 2 : 1)) return escape("run", `given as the thisArg of ${method}`);
      // The wrapper's own write path, where the script does not give A4S another value.
      if (WRAPPER_WRITES.has(stripGlobal(spelled)) && !declared.has("A4S") && !isReplaced("A4S")) return;
      if (READ_ONLY_SINKS.has(stripGlobal(spelled)) && !declared.has(stripGlobal(spelled).split(".")[0]!) && !isReplaced(stripGlobal(spelled).split(".")[0]!)) {
        // JSON's stringify runs a replacer, its second argument, with the record: one that may be code.
        if (stripGlobal(spelled) === "JSON.stringify" && index === 0) {
          const { commas } = argumentsOf(open);
          const replacer = commas.length > 0 ? skip(commas[0]! + 1) : groupEnd;
          if (replacer < (commas[1] ?? groupEnd) && mayBeCode(replacer)) return escape("run", "converted by a replacer the scan does not read");
        }
        return;
      }
      const root = parts[0]!;
      if (parts.length === 2 && holdsRecord(root) && isListedMethod(variableRecord(root)?.query ? QUERY_CLASSES : ["GlideRecord"], method)) return;
      // The script's own function: the uses of its parameter in its body count instead.
      const own = parts.length === 1 ? ownAt(method) : undefined;
      if (own) {
        if (own.readsArguments) return escape("handoff", "handed to a function of the script's that reads arguments, which the scan does not follow");
        if (follow(own, index, start, name, tables, classes)) returned("returned by a function of the script's the scan does not follow");
        return;
      }
      return escape("handoff", "handed to code the scan does not read");
    };
    // A function the scan does not read put on a prototype every record inherits from (`GlideRecord.prototype.m = f`,
    // `Object.defineProperty(Object.prototype, …)`, a record's `constructor.prototype` or `__proto__`) runs on each record.
    // A literal puts no code there; the script's own function, by its name, gets each record as its `this`.
    let prototypeTainted = false;
    const prototypeFunctions: Body[] = [];
    const inert = (k: number): boolean =>
      inertLiteralEnd(k) !== undefined || /^(?:null|undefined|true|false|[-+]?\.?\d[\w.]*)\s*(?:[;,)}\]]|$)/.test(m.slice(k, k + 64));
    for (const ref of m.matchAll(
      /(?:(?<![\w$.])(?:global\s*\.\s*)?(?:GlideRecord|GlideRecordSecure|GlideAggregate|GlideQuery|Object)\s*\.\s*prototype|\.\s*constructor\s*\.\s*prototype|\.\s*__proto__|\bgetPrototypeOf\s*\([^()]*\))(?![\w$])/g,
    )) {
      const [from, to] = [ref.index, ref.index + ref[0].length];
      // Its target: `….prototype.m = f`, `….prototype['m'] = f`, `….prototype = p`, `….prototype.__defineGetter__(…)`.
      const after = m.slice(to, to + 160);
      const store = /^\s*((?:\.\s*[\w$]+|\[[^\]]*\])\s*)?(?:=(?![=>])|\|\|=|&&=|\?\?=)/.exec(after);
      if (store) {
        const valueAt = skip(to + store[0].length);
        const word = wordAt(valueAt);
        const own = store[1] !== undefined && word !== undefined && isValueEnd(valueAt + word.length) ? ownBody(decodeEscapes(word)) : undefined;
        if (own && (!own.scope || (from > own.scope[0] && from < own.scope[1]))) prototypeFunctions.push(own);
        else if (!inert(valueAt)) prototypeTainted = true;
      } else if (/^\s*\.\s*__define[GS]etter__\s*\(/.test(after)) prototypeTainted = true;
      // A writer's first argument: `Object.defineProperty(GlideRecord.prototype, …)`, `Object.setPrototypeOf(…)`.
      if (/(?:defineProperty|defineProperties|assign|setPrototypeOf)\s*\(\s*$/.test(m.slice(Math.max(0, from - 40), from))) prototypeTainted = true;
      if (prototypeTainted) break;
    }
    /** Whether the class or the wrapper's helper a creation at `k` names may be another function: what it makes is no record the scan knows (creationAt). */
    const classReplaced = (k: number): boolean => {
      const isNew = wordAt(k) === "new";
      const chain = chainAt(isNew ? k + "new".length : k);
      if (!chain) return false;
      const name = stripGlobal(chain.name);
      const [root, ...members] = chain.name.split(".");
      const replaced = isReplaced(root!) || isReplaced(name.split(".")[0]!) || members.some((member) => rewrittenMembers.has(member));
      return replaced && !(!isNew && name === "A4S.table");
    };
    const recordMade = (k: number): boolean => createdAt(k) !== undefined && !classReplaced(k);
    // Each variable a record the script creates is assigned to, and each record created where no variable takes it.
    for (let i = 0; i < wordName.length; i++) {
      const [word, start] = [wordName[i]!, wordStart[i]!];
      if ((prototypeTainted || prototypeFunctions.length > 0) && (word === "new" || word === "A4S") && recordMade(start)) {
        const creation = creationAt(start);
        const what = word === "new" ? "a record" : "the record A4S.table gives";
        if (prototypeTainted) report(start, what, creation?.tables, "run", "whose class's prototype may be given a function the scan does not read");
        for (const own of prototypeFunctions) {
          if (follow(own, "this", start, what, creation?.tables, creation?.query ? QUERY_CLASSES : ["GlideRecord"]))
            report(
              start,
              what,
              creation?.tables,
              "handoff",
              "returned by a function of the script's put on its class's prototype, to callers the scan does not follow",
            );
        }
      }
      if (word === "new" || word === "A4S") {
        const created = createdAt(start);
        if (created === undefined || classReplaced(start)) continue;
        const before = back(start - 1);
        if (m[before] === "=" && !"=!<>".includes(m[before - 1] ?? "")) continue;
        const creation = creationAt(start);
        const what = word === "new" ? "a record created in place" : "the record A4S.table gives";
        use(start, created, what, creation?.tables, creation?.query ? QUERY_CLASSES : ["GlideRecord"], undefined, true);
      } else if (holdsRecord(word) && (assignedAt.get(word) ?? []).some(recordMade)) {
        const held = variableRecord(word);
        enqueue(word, held?.tables, held?.query ? QUERY_CLASSES : ["GlideRecord"], true);
        // A variable of the global object: code the scan does not read may read the record from there.
        if (wordsNamed.get(word)?.[0] === i && !declaredName(word) && mayRunUnseen())
          report(start, word, held?.tables, "handoff", "put in a variable of the global object, which code the scan does not read may read");
      }
    }
    for (let q = 0; q < queue.length; q++) {
      const { name, tables, classes, tied } = queue[q]!;
      for (const i of wordsNamed.get(name) ?? []) {
        const [start, end] = [wordStart[i]!, wordEnd[i]!];
        // The variable written, or declared: no use of the record.
        if (assigned(end) || /(?:^|[^\w$])(?:var|let|const|function)\s*$/.test(m.slice(Math.max(0, start - 10), start))) continue;
        use(start, end, name, tables, classes, undefined, tied);
      }
    }
  }

  function storedInObjects(): void {
    for (const match of m.matchAll(/[{,]\s*([A-Za-z_$][\w$]*|'[^'\\]*'|"[^"\\]*")\s*:(?!:)/g)) {
      const raw = match[1]!;
      const key = raw.startsWith("'") || raw.startsWith('"') ? raw.slice(1, -1) : raw;
      const valueAt = skip(match.index + match[0].length);
      if (key !== "__proto__" && (!scanRunnable(key) || !valueMayBeCode(valueAt))) continue;
      let open = m[match.index] === "{" ? match.index : -1;
      for (let k = match.index - 1, depth = 0; open < 0 && k >= 0 && k > match.index - MAX_OPERAND; k--) {
        const c = m[k]!;
        if (")]}".includes(c)) depth++;
        else if ("([{".includes(c)) {
          if (depth === 0) open = c === "{" ? k : -2;
          else depth--;
        }
      }
      if (open === -2) continue;
      const close = open >= 0 ? brackets.get(open) : undefined;
      if (open >= 0 && close !== undefined) {
        const [first, last] = wordsIn(open, close);
        let holds = false;
        for (let i = first; i < last && !holds; i++) {
          const word = wordName[i]!;
          holds =
            ((word === "new" || word === "A4S") && createdAt(wordStart[i]!) !== undefined) || (holdsRecord(word) && usedWhole(wordStart[i]!, wordEnd[i]!));
        }
        if (!holds) continue;
      }
      recordRun(match.index + match[0].indexOf(raw), `${key}: …`, undefined);
    }
  }

  let writerNames: ReadonlySet<string> | undefined;
  /** The variables some assignment of which reads a writer of members (`var define = Object.defineProperty`, a bound one too), each a writer (FIX-285). */
  function writerVariables(): ReadonlySet<string> {
    if (writerNames) return writerNames;
    const names = new Set<string>();
    if (runsWriter) {
      const owner = (name: string): boolean => /^(?:(?:global|globalThis|this)\.)*(?:Object|Reflect)$/.test(name);
      for (const [name, sites] of assignedAt) {
        if (
          sites.some((k) => {
            const chain = chainAt(k);
            // A member of `Object` or `Reflect` by a bracketed name (review round 2): fail closed.
            return chain !== undefined && (WRITER_FUNCTIONS.test(chain.name.replace(/\.bind$/, "")) || (owner(chain.name) && m[skip(chain.end)] === "["));
          })
        )
          names.add(name);
      }
      // A pattern whose value is `Object` or `Reflect`: every name in it (review round 2).
      for (const match of m.matchAll(/\}\s*=(?![=>])/g)) {
        const chain = chainAt(skip(match.index + match[0].length));
        if (!chain || !owner(chain.name) || !isValueEnd(chain.end)) continue;
        const open = brackets.get(match.index);
        if (open === undefined) continue;
        const [first, last] = wordsIn(open, match.index);
        for (let i = first; i < last; i++) names.add(wordName[i]!);
      }
    }
    return (writerNames = names);
  }

  /** Whether the classes the variable `name` is assigned (`new GlideRecord(…)`) all lack the method: one EXEC-UNMODELED does not know (`unlistedMethodOf`). */
  function unlistedOn(name: string, method: string): boolean {
    const classes = receiversOf(name).flatMap((r) => (r.name ? [r.name] : []));
    return classes.length > 0 && classes.every((cls) => unlistedMethodOf(cls, method));
  }

  /**
   * A call of `name` read off `receiver`, whose `(` is at `paren` (FIX-285): a writer of members given a record (a getter
   * or a function it puts there runs on the record where its member is read or called), `__defineGetter__` or
   * `__defineSetter__` of one, and a member of a variable that holds a record which the script writes a value to
   * ({@link stored}) or which its class does not list: a run on that record of code the scan does not see. A value the
   * scan cannot type counts as one in a script that lets a record go where it does not follow it.
   */
  function storedRun(offset: number, name: string, receiver: string | undefined, paren: number): void {
    const single = receiver !== undefined && !receiver.includes(".") ? receiver : undefined;
    if (name === "__defineGetter__" || name === "__defineSetter__") {
      if (single !== undefined && holdsRecord(single)) recordRun(offset, `${name}()`, variableRecord(single)?.tables);
      else if (recordLetGo()) recordRun(offset, `${name}()`, undefined);
      return;
    }
    if (receiver !== undefined && WRITER_FUNCTIONS.test(`${isReflectName(receiver) ? "Reflect" : receiver}.${name}`)) {
      const record = receiverRecordAt(skip(paren + 1));
      if (record) recordRun(offset, `${name}()`, record.tables);
      return;
    }
    if (single === undefined || NEVER_DML_METHODS.has(name) || !holdsRecord(single)) return;
    const storedHere = stored().any || stored().names.has(name);
    if (storedHere || unlistedOn(single, name)) recordRun(offset, `${name}()`, variableRecord(single)?.tables, storedHere);
  }

  /** The `with` bodies read around one name, past which it counts as run on a record the scan cannot tie (fail closed). */
  const MAX_WITH_OBJECTS = 64;

  /**
   * `name(…)` by itself inside `with`, whose name the script does not declare (FIX-285): on a variable that holds a
   * record, a function the script stored on it under that name or a method its class does not list runs on it; on
   * an object the scan cannot type, in a script that lets a record go where it does not follow it, on any record.
   */
  function storedRunInWith(offset: number, name: string): void {
    // The bodies begin in the order of their statements: the ones around `offset` are among those that begin before it,
    // read back from the last, as many as cover it (`withCover`), within MAX_WITH_OBJECTS.
    let last = -1;
    for (let low = 0, high = withBodies.length - 1; low <= high;) {
      const mid = (low + high) >> 1;
      if (withBodies[mid]![0] <= offset) [last, low] = [mid, mid + 1];
      else high = mid - 1;
    }
    let around = withCover?.[offset] ?? 0;
    for (let i = last, read = 0; i >= 0 && around > 0; i--) {
      if (++read > MAX_WITH_OBJECTS) return recordRun(offset, `${name}() inside with`, undefined);
      const [from, to] = withBodies[i]!;
      if (offset < from || offset >= to) continue;
      around--;
      const [at, close] = withObjectsAt[i]!;
      const object = m.slice(at, close).trim();
      if (/^[A-Za-z_$][\w$]*$/.test(object)) {
        if (holdsRecord(object)) {
          const storedHere = stored().any || stored().names.has(name);
          if (storedHere || unlistedOn(object, name)) recordRun(offset, `${name}() inside with`, variableRecord(object)?.tables, storedHere);
          continue;
        }
        if (serverGlobal(object) !== undefined || keepsLiterals(object, at)) continue;
      }
      if (mayBeAny(at, close) && recordLetGo()) recordRun(offset, `${name}() inside with`, undefined);
    }
  }

  /** `f.call(…)`, `f.apply(…)`, `f.bind(…)`, by any name the scan spells: a function run with another `this` may call any of its methods. */
  function functionMethodRun(offset: number, name: string, receiver: string | undefined, paren: number | undefined): void {
    writes.push({ offset, what: `${name}()`, ops: NEVER_OPS });
    anyMethodCalls.push(offset);
    rowWrite(offset, `${name}()`, argumentTables(paren));
    // The member `call` is read off: its name, where the scan cannot spell all of it (`[0].map.call(…)`).
    const dot = back(offset - 1);
    const method = m[dot] === "." && m[dot - 1] !== "." ? wordBefore(m[dot - 1] === "?" ? dot - 1 : dot) : undefined;
    receiverRun(offset, name, receiver, paren, method === undefined ? undefined : decodeEscapes(method));
  }

  /**
   * A call of `method` at `offset`, read from its receiver by the `.` or `[` at `dot`; `paren` is its `(`
   * when the arguments can be read. `onGiven`: whether it runs through `.call` or `.apply`, on the object
   * given there.
   */
  function methodCall(
    offset: number,
    method: string,
    receiver: string | undefined,
    paren: number | undefined,
    dot: number,
    onGiven = paren === undefined && m[skip(offset + method.length)] === ".",
  ): void {
    for (const r of receiversOf(receiver)) {
      let entries = r.name ? lookupMethod(r.name, method) : [];
      // An open class (TableUtils, B-035) may be any object: a method it does not list is matched by name.
      const untyped = entries.length === 0 && !(r.name && closedClass(r.name));
      if (untyped) entries = lookupBareMethod(method, namesClass);
      // `set(<a listed property>, …)` on a receiver the scan cannot type may be GlideProperties.set,
      // in any script; its other calls stay what the catalogue says (FIX-063).
      if (untyped && untypedPropertyMethods.has(method)) propertyName(offset, `${method}() (which may be GlideProperties.set)`, paren);
      for (const entry of entries) {
        if (!holds(entry.when, paren)) continue;
        // A TableUtils drop's finding names the table, where the scan can tell it (B-260).
        const dropped = isTableDrop(entry) && r.name === "TableUtils" && r.table !== null ? r.table : undefined;
        if (entry.rule) hit(offset, entry.rule, `${method}()${dropped === undefined ? "" : ` on ${dropped}`}`, entry.effect, dropped);
        // A TableUtils drop deletes its table with every record and field (FIX-154).
        // A call is a drop's, even of a name only the prefix row matches and through `.call` (review round 2),
        // but for a word only that row matches, on a receiver the scan cannot type, in a script that never
        // names TableUtils (B-035, as the walk's dropWord; review round 3): `menu.dropdown()` stays WRITE-SCHEMA.
        const dropWord = untyped && entry.method.endsWith("*") && !namesClass("TableUtils");
        if (isTableDrop(entry) && !dropWord)
          tableDropAt(
            offset,
            `${method}()`,
            dropsExtensions(entry),
            paren,
            dot,
            false,
            r.name === "TableUtils" ? { name: receiver, table: r.table } : undefined,
          );
        // A run of a scheduled job may run a control's named job (FIX-154).
        if (entry.rule === "EXEC-ASYNC-JOB" && entry.method === "executeNow") jobRuns.push({ offset, what: `${method}()` });
        // `new Map().set(k, v)` sets no property.
        if (entry.rule === "WRITE-PROPERTY") propertyWrite(offset, `${method}()`, paren, r.name !== "Map" && r.name !== "WeakMap");
        if (entry.rule === "WRITE-PREFERENCE") preferenceWrite(offset, `${method}()`, paren);
        if (entry.dml) {
          writes.push({ offset, what: `${method}()`, ops: neverMethodOps(entry.method) });
          // Through `.call` or `.apply` the record is the one given there.
          const tables = onGiven ? undefined : entry.class !== "A4S" ? receiverTables(dot) : receiver === "A4S" ? argumentTables(paren) : undefined;
          tableWrite(offset, `${method}()`, neverMethodOps(entry.method), tables);
        }
        if (entry.dml && r.table === null) untypedAt.add(offset);
        if (!entry.dml || r.table === null) continue;
        for (const t of tableEffects(r.table)) for (const rule of t.rules) hit(offset, rule, `${method}() on ${r.table}`, t.effect, r.table);
        neverWrite(offset, `${method}() on ${r.table}`, neverMethodOps(entry.method), r.table);
      }
    }
  }

  /** Whether the name is a key of an object literal (`{ insert: 0 }`), not one a pattern takes. */
  function isLiteralKey(start: number, end: number): boolean {
    const colon = skip(end);
    return !hasWith && m[colon] === ":" && keyBefore(back(start - 1)) && !isPatternAround(start);
  }
  /** Whether the name at `start` is directly in braces of a parameter list (`function f({ update: u }) {`). */
  function isParameterKey(start: number): boolean {
    const [open] = around(start);
    return open !== undefined && m[open] === "{" && keyBefore(back(start - 1)) && isPatternAround(start);
  }
  /** Whether any braces or brackets around offset `k` are a pattern or stand in a list of parameters. */
  function isPatternAround(k: number): boolean {
    const enclosing = around(k);
    if (enclosing.length > MAX_BRACKETS) return true;
    for (const open of enclosing) {
      if (m[open] === "(") return bindsNames(open) !== undefined;
      if (isPattern(brackets.get(open) ?? -1)) return true;
    }
    return false;
  }

  /** The `(` of a call through `x.m(…)`, `x.m.call(…)` or `x.m.apply(…)`; undefined for no call. A tag (`x.m``…```) is a call too. */
  function callAfter(end: number): { paren?: number } | undefined {
    const k = skip(end);
    if (m[k] === "(") return { paren: k };
    if (m[k] === "`") return {};
    if (m[k] !== ".") return undefined;
    const w = skip(k + 1);
    const word = wordAt(w);
    return (word === "call" || word === "apply") && m[skip(w + word.length)] === "(" ? {} : undefined;
  }

  // The wrapper's internals, named anywhere outside comments and literals, and the Rhino members
  // that reach them (`.__parent__`, `.__proto__`, a read of `.caller`) (B-227): a certain block.
  const internals: PolicyFinding[] = [];
  const internalLines = new Set<number>();
  const internal = (offset: number, finding: (position: { line: number; column: number }, snippet: string) => PolicyFinding): void => {
    const { line, column } = source.positionAt(offset);
    if (internalLines.has(line)) return;
    internalLines.add(line);
    internals.push(finding({ line, column }, source.snippet(line, column)));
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
  /**
   * The bodies of the script's `with` statements (FIX-285), as offsets: a block to its brace, any other
   * statement to the end of the text (fail closed). Inside one a bare name is first a member of the object.
   */
  const withBodies: Array<readonly [number, number]> = [];
  /** Each body's object, from its first character to its `)` (the end of the text where none closes it). */
  const withObjectsAt: Array<readonly [number, number]> = [];
  {
    const found: Array<{ body: readonly [number, number]; object: readonly [number, number] }> = [];
    for (const match of hasWith ? m.matchAll(/(?<![\w$.])with\s*\(/g) : []) {
      const open = match.index + match[0].length - 1;
      const close = brackets.get(open);
      const body = close === undefined ? m.length : skip(close + 1);
      found.push({ body: [body, m[body] === "{" ? (brackets.get(body) ?? m.length) : m.length], object: [skip(open + 1), close ?? m.length] });
    }
    // In the order the bodies begin (a `with` inside another's object begins its body first).
    found.sort((a, b) => a.body[0] - b.body[0]);
    for (const { body, object } of found) {
      withBodies.push(body);
      withObjectsAt.push(object);
    }
  }
  /** How many of the bodies cover each offset, summed once from where each begins and ends, so that a read asks in one step. */
  let withCover: Int32Array | undefined;
  const inWithBody = (k: number): boolean => {
    if (withBodies.length === 0) return false;
    if (!withCover) {
      withCover = new Int32Array(m.length + 2);
      for (const [from, to] of withBodies) {
        withCover[from] = withCover[from]! + 1;
        withCover[to] = withCover[to]! - 1;
      }
      for (let at = 1; at < withCover.length; at++) withCover[at] = withCover[at]! + withCover[at - 1]!;
    }
    return (withCover[k] ?? 0) > 0;
  };
  /** A bare `caller` read inside `with`: the object's member may be the calling function, the wrapper's (FIX-285). */
  const isBareCallerRead = (start: number, end: number): boolean =>
    inWithBody(start) &&
    !assigned(end) &&
    !isLiteralKey(start, end) &&
    !/(?:^|[^\w$])(?:var|let|const|function)\s*$/.test(m.slice(Math.max(0, start - 12), start));
  /** Identifiers written with escapes, decoded (`Glide\u0055pdateSet`): names the scan reads as their text (review round 2). */
  const escapedWords: string[] = [];
  for (const match of m.matchAll(WORD)) {
    const start = match.index;
    const raw = match[0];
    if (/^\d/.test(raw)) continue;
    const name = decodeEscapes(raw);
    if (name !== raw) escapedWords.push(name);
    const before = back(start - 1);
    const isMember = m[before] === "." && m[before - 1] !== ".";
    if (SCAN_KEY_METHODS.has(name)) keyMethodUnread(start, raw, name, isMember, before);
    if (!isMember && !options.raw && WRAPPER_INTERNALS.includes(name)) internal(start, (at, snippet) => wrapperInternalFinding(name, at, snippet));
    if (
      !options.raw &&
      SCOPE_MEMBERS.has(name) &&
      (name !== "caller" || (isMember ? !assigned(start + raw.length) : isBareCallerRead(start, start + raw.length)))
    ) {
      internal(start, (at, snippet) => scopeMemberFinding(name, at, snippet));
    }
    if (!options.raw) printPathWrite(start, start + raw.length, name, isMember, before);
    // A record-write method named anywhere, called or not (`var f = gr.deleteMultiple`, inside `with`).
    if (NEVER_DML_METHODS.has(name)) {
      const call = callAfter(start + raw.length);
      writes.push({ offset: start, what: call ? `${name}()` : name, ops: neverMethodOps(name) });
      // Taken as a value (`var f = gr.deleteRecord`, `var { deleteRecord: f } = gr`) or called by its
      // bare name, which inside `with` is the record's: not tied to a table.
      const isCommon = COMMON_WRITE_NAMES.has(name);
      const taken = isMember
        ? !call &&
          !assigned(start + raw.length) &&
          (!isCommon || isOptionalCall(start + raw.length) || isCommonWriteTaken(m[before - 1] === "?" ? before - 1 : before, start + raw.length))
        : (hasWith || hasPattern || !isCommon || isParameterKey(start)) && !isLiteralKey(start, start + raw.length);
      if (taken) tableWrite(start, `${name}, taken as a value`, neverMethodOps(name), undefined);
    }
    if (isMember) {
      const call = callAfter(start + raw.length);
      const dot = m[before - 1] === "?" ? before - 1 : before;
      const spelled = receiverBefore(dot);
      const receiver = spelled ?? newBefore(dot);
      // The update set's calls (B-259): a member by its name, called or not.
      callReference(start, name, receiver);
      // A class-word member of a value the scan cannot spell (`f().X`, `a[0].X`, `` tag`…`.X ``), in
      // any case, on any use but data (FIX-110); of parsed data (`JSON.parse(t).X`) only where it is
      // used as a class. A namespace the operand spells (`(c ? SNC : o).X`) counts on any use.
      const last = back(dot - 1);
      if (spelled === undefined && (m[last] === ")" || m[last] === "]" || taggedTemplateEndingAt(last) !== undefined)) {
        const { head, capped } = operandStart(dot);
        const chain = chainFrom(start, name, start + raw.length);
        // An operand longer than the look back may be a namespace's member (review round 7).
        const namespace = capped || spellsNamespace(head, dot);
        const parsed = !namespace && parsedOperand(head, dot);
        for (let index = 0; index < chain.names.length; index++) {
          const key = chain.names[index]!;
          if (!neverClassWordHit(key)) continue;
          const upper = /^[A-Z]/.test(key);
          // B-259: a capitalised one used as a class; FIX-110 adds any case on any use but data.
          const counts =
            namespace ||
            (upper && chainClassUse(chain.names, chain.ends, index, head)) ||
            classWordCounts(chainUse(chain.names, chain.ends, index, head, chain.capped), upper, parsed);
          if (counts && classWordHit(start, `….${chain.names.slice(0, index + 1).join(".")}`, key)) break;
        }
        const past = chain.capped ? classWordPastCap({ names: ["", ...chain.names], ends: [start, ...chain.ends] }) : undefined;
        if (past) pastCapHit(start, `…${past.what}`, past.key);
      }
      // `f.call?.(gr)`: a function method's optional call (FIX-285).
      if (!call && THIS_METHOD_NAMES.has(name) && isOptionalCall(start + raw.length))
        functionMethodRun(start, name, receiver, skip(skip(start + raw.length) + 2));
      if (!call) {
        // A function that may be code the scan does not read, put on a value (review round 2).
        const valueAt = assignedValueAt(start + raw.length);
        if (valueAt !== undefined) storedFunction(start, name, spelled, valueAt, back(dot - 1));
        if (name === "setProperty") writes.push({ offset: start, what: name });
        // A preference method taken without a call: the name it writes is not seen (B-259).
        if (name === "setPreference" || name === "savePreference") preferenceWrite(start, name, undefined);
        schemaNamed(start, name);
        jobNamed(start, name);
        continue;
      }
      methodCall(start, name, receiver, call.paren, dot);
      // `GlideProperties.set(name, …)`: a property write, matched here whatever the catalogue holds.
      if (name === "set" && stripGlobal(receiver ?? "") === "GlideProperties") propertyWrite(start, "GlideProperties.set()", call.paren);
      // `f.call(gr)`: a function run with another `this` may call any of its methods.
      if (THIS_METHOD_NAMES.has(name)) functionMethodRun(start, name, receiver, call.paren);
      // `[…].forEach(f, gr)`, `Array.from(x, f, gr)`: a callback run with another `this` (FIX-285).
      if (THIS_ARG_METHODS.has(name) || name === "from") callbackRun(start, name, receiver, call.paren);
      // A getter or a function a writer of members puts on a record, or one the script stores on it, run on it (FIX-285).
      if (call.paren !== undefined) storedRun(start, name, receiver, call.paren);
      continue;
    }
    // A writer of members kept in a variable (`var define = Object.defineProperty`), given a record (FIX-285).
    if (!ownFunctions.has(name) && writerVariables().has(name) && m[skip(start + raw.length)] === "(") {
      const record = receiverRecordAt(skip(skip(start + raw.length) + 1));
      if (record) recordRun(start, `${name}()`, record.tables);
    }
    // A name called by itself inside `with` on a record may be a function the script stored on it (FIX-285).
    if (
      hasWith &&
      !CALL_KEYWORDS.has(name) &&
      !declared.has(name) &&
      serverGlobal(name) === undefined &&
      m[skip(start + raw.length)] === "(" &&
      inWithBody(start)
    )
      storedRunInWith(start, name);
    // A call of a variable that may hold Reflect's `apply`, as `Reflect.apply(…)` (FIX-285).
    if (!ownFunctions.has(name) && reflectVariables().applies.has(name) && m[skip(start + raw.length)] === "(")
      functionMethodRun(start, "apply", "Reflect", skip(start + raw.length));
    // `set` by its bare name inside `with (GlideProperties)`.
    const inWith = hasWith && untypedPropertyMethods.has(name) && namesClass("GlideProperties");
    if (inWith && callAfter(start + raw.length)) propertyWrite(start, `${name}()`, callAfter(start + raw.length)!.paren);
    if (name === "setProperty") {
      const call = callAfter(start + raw.length);
      if (call) propertyWrite(start, `${name}()`, call.paren);
      else writes.push({ offset: start, what: name });
    }
    // A property-write method too common to match on any receiver (`set`), called by its bare name
    // in a script with `with`, directly or through `call` or `apply`: a write of the property it is
    // given, as `GlideProperties.set(…)` inside `with (GlideProperties)` is (FIX-112, FIX-063's
    // glideproperties-with).
    if (hasWith && untypedPropertyMethods.has(name) && !declared.has(name)) {
      const call = callAfter(start + raw.length);
      if (call) propertyWrite(start, `${name}() inside with (which may be GlideProperties.set)`, call.paren ?? runNameAt(start + raw.length));
    }
    schemaNamed(start, name, callAfter(start + raw.length)?.paren);
    jobNamed(start, name);
    // A preference method called by its bare name (inside `with`, B-259).
    if ((name === "setPreference" || name === "savePreference") && !declared.has(name)) {
      const call = callAfter(start + raw.length);
      preferenceWrite(start, call ? `${name}()` : name, call?.paren);
    }
    // A method called by its bare name, inside `with` (review round 1): an update set's method in a
    // script that names the class, any object's for a pattern of every receiver. A name the script
    // declares, a server global, a class (a capital, or after `new`) is no such method.
    if (
      /^[a-z_$]/.test(name) &&
      !CALL_KEYWORDS.has(name) &&
      !declared.has(name) &&
      serverGlobal(name) === undefined &&
      m.slice(Math.max(0, back(start - 1) - 2), back(start - 1) + 1) !== "new" &&
      callAfter(start + raw.length)
    ) {
      callReference(start, name, undefined);
    }
    // A global reference: every prefix of the member chain it starts (`Packages`, `sn_ws.RESTMessageV2`).
    const { names, ends, capped } = chainFrom(start, name, start + raw.length);
    // A class whose name holds a class word that no catalogue names (B-259): fail closed. A word
    // the script declares, or one before `:` (an object key or a label), names no class. A name a
    // pattern too long to read binds is a namespace local, though not the script's own (review
    // round 8).
    const local = declared.has(name) || namespaceLocals.has(name);
    if (!local && m[skip(ends[names.length - 1]!)] !== ":") {
      // The global itself, or a member of the global object (`this` outside a function): on any use
      // when its name starts with a capital, and in lower case on any use but data (FIX-110); a
      // member of a namespace on any use; a member of another global, `this` inside a function
      // included, in any case on any use but data, of the run's parameters only where it is used
      // as a class (review round 3; FIX-110).
      const objectGlobal = name === "this" && !insideFunction(start);
      const owner = (len: number): string => (objectGlobal ? ["global", ...names.slice(1, len - 1)] : names.slice(0, len - 1)).join(".");
      const params = name === "A4S" && names[1] === "params" && trustOfScan().params;
      // B-259: the global itself where it is created by `new`, called or a member read from.
      const headUse = names.length > 1 || m[skip(start + raw.length)] === "(" || newAt(start);
      for (let len = 1; len <= names.length; len++) {
        const key = names[len - 1]!;
        if (!neverClassWordHit(key)) continue;
        const own = len === 1 ? undefined : owner(len);
        let found = neverClassReference(own, key, len === 1 ? headUse : chainClassUse(names, ends, len - 1, start));
        if (!found) {
          const use = chainUse(names, ends, len - 1, start, capped);
          // A member of the global object read from, as the walk counts it (B-259): of `global`,
          // `globalThis`, and `this` inside a function too, where the scan cannot tell whether it is
          // the global object (review round 2).
          const readFrom = (own === "global" || own === "globalThis" || own === "this") && len < names.length;
          const classUse =
            own === undefined || own === "global" || isNamespaceName(own)
              ? use !== "data" || readFrom
              : classWordCounts(use, /^[A-Z]/.test(key), params && len > 2) || readFrom;
          found = neverClassReference(own, key, classUse, true);
        }
        if (!found) continue;
        hit(start, found.hit.row.rule, found.name, neverClassEffect(found.name, found.hit));
        break;
      }
    } else if (local) {
      // A local (review round 3): a member of one that spells a namespace counts on any use; a
      // member of another, in any case, and a local holding a class-word member, on any use but
      // data (FIX-110). Such a local handed to another counts there: the scan does not follow it.
      const namespace = namespaceLocals.has(name);
      let found = false;
      for (let len = 2; len <= names.length && !found; len++) {
        const key = names[len - 1]!;
        if (!neverClassWordHit(key)) continue;
        const upper = /^[A-Z]/.test(key);
        // B-259: a capitalised one used as a class; FIX-110 adds any case on any use but data.
        if (
          namespace ||
          (upper && chainClassUse(names, ends, len - 1, start)) ||
          classWordCounts(chainUse(names, ends, len - 1, start, capped), upper, holdsNoClassLocal(name))
        ) {
          found = classWordHit(start, names.slice(0, len).join("."), key);
        }
      }
      // B-259: a local holding a capitalised class-word member, used as a class.
      const b259Key = b259AliasKeys.get(name);
      if (!found && b259Key !== undefined && chainClassUse(names, ends, 0, start)) found = classWordHit(start, `${name} (${b259Key})`, b259Key);
      // FIX-110: one in any case, on any use but data; the name a pattern or a parameter list binds is no use.
      const key = aliasKeys.get(name);
      if (!found && key !== undefined && !bindingName(start, start + raw.length)) {
        const use = chainUse(names, ends, 0, start, capped, aliasBelow.has(name));
        if (classWordCounts(use === "alias" ? "plain" : use, /^[A-Z]/.test(key), false)) classWordHit(start, `${name} (${key})`, key);
      }
    }
    // A chain longer than the scan reads: a member past its reach counts as a namespace's (review round 6).
    const past = capped ? classWordPastCap({ names, ends }) : undefined;
    if (past) pastCapHit(start, past.what, past.key);
    // `Reflect.get(gs, name)`: a method of the object, under any name.
    const reflect = names[0] === "global" ? 1 : 0;
    if (names[reflect] === "Reflect" && names[reflect + 1] === "get") {
      const open = skip(ends[reflect + 1]!);
      const owner = m[open] === "(" ? wordAt(skip(open + 1)) : undefined;
      // Of another value, which may be one of these under another name, only a method the scan can name is no property write.
      const comma = owner === undefined ? -1 : skip(skip(open + 1) + owner.length);
      const isNamed = m[comma] === "," && literalArg(skip(comma + 1)) !== undefined;
      if (!isNamed || owner === "gs" || owner === "GlideProperties" || owner === "global") takenProperty(start, "Reflect.get()");
    }
    for (let len = 1; len <= names.length; len++) {
      const full = stripGlobal(names.slice(0, len).join("."));
      for (const entry of CATALOGUE.globals) {
        if (entry.name !== full) continue;
        if (entry.rule) hit(start, entry.rule, full, entry.effect);
        // `new GlideMultipleDelete('sys_audit')`: the never list's rows for its table (B-019).
        if (entry.tableArg !== undefined) writes.push({ offset: start, what: full, ops: neverGlobalOps(full) });
        const paren = entry.tableArg === 0 ? skip(ends[len - 1]!) : -1;
        const table = paren >= 0 && m[paren] === "(" ? literalsAt(skip(paren + 1)) : undefined;
        if (table !== undefined) neverWrite(start, `${full} on ${table}`, neverGlobalOps(full), table);
        else if (entry.tableArg !== undefined) untypedAt.add(start);
        if (entry.tableArg !== undefined)
          tableWrite(
            start,
            full,
            neverGlobalOps(full),
            paren >= 0 && m[paren] === "(" && !isReplaced(name) && !isReplaced(full) ? spelledTables(paren) : undefined,
          );
      }
    }
  }

  // Java reflection through a member's `getClass` (FIX-159, folding FIX-NEW-java-top-packages), by its
  // name after a dot here and by a literal key below: a Java object hands out its class.
  for (const match of m.matchAll(MEMBER_WORD))
    if (decodeEscapes(match[1]!) === JAVA_CLASS_MEMBER) hit(match.index, "EXEC-JAVA", ".getClass", JAVA_CLASS_EFFECT);

  // Computed calls with a literal name: `gr['deleteRecord']()`; a scope member by a literal name.
  const literalKeys = new Set<number>();
  for (const s of strings) {
    const open = back(s.start - 1);
    const close = skip(s.end);
    if (m[open] !== "[" || m[close] !== "]") continue;
    literalKeys.add(close);
    if (!/^[\w$]+$/.test(s.value)) continue;
    if (s.value === JAVA_CLASS_MEMBER) hit(s.start, "EXEC-JAVA", "['getClass']", JAVA_CLASS_EFFECT);
    if (!options.raw && SCOPE_MEMBERS.has(s.value)) internal(s.start, (at, snippet) => scopeMemberFinding(s.value, at, snippet));
    const owner = options.raw || !assigned(close + 1) ? undefined : ownerName(receiverBefore(open));
    const what = owner === undefined ? undefined : printPathMember(owner, s.value);
    if (what) internal(s.start, (at, snippet) => printPathFinding(what, at, snippet));
    const call = callAfter(close + 1);
    // `new global['GlideMultipleDelete'](t)`.
    for (const entry of CATALOGUE.globals) {
      if (entry.name === s.value && entry.tableArg !== undefined) tableWrite(s.start, s.value, neverGlobalOps(s.value), undefined);
    }
    if (NEVER_DML_METHODS.has(s.value)) {
      writes.push({ offset: s.start, what: s.value, ops: neverMethodOps(s.value) });
      const through = call && call.paren === undefined && m[skip(close + 1)] === ".";
      const isTaken = !call && !assigned(close + 1) && memberBracket(back(open - 1));
      if (through || (isTaken && (!COMMON_WRITE_NAMES.has(s.value) || isOptionalCall(close + 1) || isCommonWriteTaken(open, close + 1)))) {
        tableWrite(s.start, `${s.value}, taken as a value`, neverMethodOps(s.value), undefined);
      }
    }
    const spelled = receiverBefore(open);
    const receiver = spelled ?? newBefore(open);
    callReference(s.start, s.value, receiver);
    // A class word by a literal key (review round 3): any member of a namespace or of a local that
    // spells one (`SNC['UpdateSetMover']`), or of an operand the scan cannot spell that spells one
    // or is longer than its look back (`x_kg_app['k']['UpdateSetMover']`, review round 7); one of
    // another value, in any case, on any use but data (FIX-110).
    const root = receiver?.split(".")[0];
    const operand = spelled === undefined ? operandStart(open) : undefined;
    if (
      (root !== undefined && (isNamespaceName(stripGlobal(receiver!)) || namespaceLocals.has(root) || (!declared.has(root) && isNamespaceName(receiver!)))) ||
      (operand !== undefined && (operand.capped || spellsNamespace(operand.head, open)))
    )
      classWordHit(s.start, `${receiver ?? "…"}['${s.value}']`, s.value);
    else if (
      neverClassWordHit(s.value) &&
      ((/^[A-Z]/.test(s.value) && keyClassUse(open, close)) || classWordCounts(keyUse(open, close), /^[A-Z]/.test(s.value), false))
    )
      classWordHit(s.start, `…['${s.value}']`, s.value);
    if (call) methodCall(s.start, s.value, receiver, call.paren, open);
  }
  // A call whose method the scan cannot name (`gr[m]()`, `gr['delete' + 'Multiple']()`): any write, every op.
  for (let close = m.indexOf("]"); close !== -1; close = m.indexOf("]", close + 1)) {
    if (literalKeys.has(close) || !callAfter(close + 1)) continue;
    writes.push({ offset: close, what: "a computed call", ops: NEVER_OPS });
    anyMethodCalls.push(close);
    // On a value created as a record whose table the scan cannot spell, it may be a write (B-036).
    const open = brackets.get(close) ?? 0;
    const isRecord = receiversOf(receiverBefore(open)).some((r) => r.name !== undefined && WRITABLE_CLASSES.has(r.name));
    const tables = isRecord ? receiverTables(open) : undefined;
    if (isRecord && !tables) tableWrite(close, "A computed call", NEVER_OPS, undefined);
    rowWrite(close, "A computed call", tables);
    // On a TableUtils, it may be one of its drops, of its argument's table or else the TableUtils' own (review round 4):
    // where the scan spells the key, the method of each name it may be.
    const receiver = receiverBefore(open) ?? newBefore(open);
    const utils = receiversOf(receiver).filter((r) => r.name === "TableUtils");
    if (utils.length === 0) continue;
    const key = spellExpression(skip(open + 1), 0);
    const names =
      skip(key.end) === close && key.spellings.length > 0 && key.spellings.every((sp) => !sp.includes(null))
        ? key.spellings.map((sp) => sp.join(""))
        : undefined;
    const drops = names?.flatMap((name) => lookupMethod("TableUtils", name).filter(isTableDrop));
    if (drops?.length === 0) continue;
    const extensions = drops === undefined || drops.some(dropsExtensions);
    for (const r of utils) tableDropAt(close, "A computed call", extensions, callAfter(close + 1)?.paren, open, false, { name: receiver, table: r.table });
  }
  // A function that may be code the scan does not read, put on a value by a bracketed name, or given a key of an
  // object literal that holds a record (review round 2).
  for (let close = m.indexOf("]"); close !== -1; close = m.indexOf("]", close + 1)) {
    const open = brackets.get(close);
    if (open === undefined || !memberBracket(back(open - 1))) continue;
    const valueAt = assignedValueAt(close + 1);
    if (valueAt === undefined) continue;
    const key = stringAt.get(skip(open + 1));
    storedFunction(open, key && skip(key.end) === close ? key.value : undefined, receiverBefore(open), valueAt, back(open - 1));
  }
  storedInObjects();
  recordEscapesScan();
  chosenPreferenceCalls();
  /** Members by a computed name the scan cannot spell, where it stands (B-259 review round 8). */
  const unspelledMembers: number[] = [];
  /** The brackets of such a member `o[k]`, by where it stands. */
  const bracketsOf = new Map<number, [number, number]>();
  computedNames();
  // `f['call'](gr)`, `Reflect['apply'](f, gr, a)`, `[…]['forEach'](f, gr)`: a function run with another `this`, by a literal name (FIX-285).
  for (const s of strings) {
    if (!THIS_METHOD_NAMES.has(s.value) && !THIS_ARG_METHODS.has(s.value) && s.value !== "from") continue;
    const [open, close] = [back(s.start - 1), skip(s.end)];
    if (m[open] !== "[" || m[close] !== "]" || !memberBracket(back(open - 1))) continue;
    const paren = m[skip(close + 1)] === "(" ? skip(close + 1) : isOptionalCall(close + 1) ? skip(skip(close + 1) + 2) : undefined;
    if (paren === undefined) continue;
    const receiver = receiverBefore(open) ?? newBefore(open);
    if (THIS_METHOD_NAMES.has(s.value)) functionMethodRun(s.start, s.value, receiver, paren);
    else callbackRun(s.start, s.value, receiver, paren);
  }
  // `Reflect.get(gs, 'setProperty')` and a method's name kept in a variable: the name alone counts.
  for (const s of strings) {
    if (!isPropertyMethod(s.value)) continue;
    const [open, close] = [back(s.start - 1), skip(s.end)];
    const isMember = m[open] === "[" && m[close] === "]" && memberBracket(back(open - 1));
    // `gs['setProperty'](…)` is judged as the call it is.
    if (!isMember || !(callAfter(close + 1) || assigned(close + 1))) takenProperty(s.start, s.value);
  }

  /**
   * `u[m](name, v)` (FIX-111): a method the scan cannot name, or one it spells as a preference
   * method, of a receiver it does not type as another known object. It is a preference write of its
   * first argument in a script whose text names a GlideUser or its preferences, or a global no
   * catalogue knows, which may hand the script a GlideUser. A record's write is judged above.
   */
  function chosenPreferenceCalls(): void {
    let reaches: boolean | undefined;
    const runsWithThis = anyMethodCalls.some((offset) => m[offset] !== "]") || namesClass("Reflect");
    for (const [close, open] of brackets) {
      if (m[close] !== "]" || literalKeys.has(close) || NUMBER_KEY.test(m.slice(open + 1, close).trim())) continue;
      // `(u[m])(name, v)`: past the parentheses around it, not those of a call or a condition.
      let last = close;
      for (let end = skip(last + 1); m[end] === ")" && isGroup(end); end = skip(last + 1)) last = end;
      const at = skip(last + 1);
      const before = back(open - 1);
      // `{ [m]: f }` may take the method as `var f = u[m]` does.
      const isKey = (m[before] === "{" || m[before] === ",") && m[at] === ":";
      if (!isKey && !memberBracket(before)) continue;
      const optional = m.startsWith("?.", at) ? skip(at + 2) : at;
      const call = m[optional] === "(" ? { paren: optional } : callAfter(last + 1);
      // `var f = u[m]; f.call(u, name)`: taken, in a script that runs a function with another `this`;
      // `[name].forEach(u[m], u)`: run for each element.
      const isTaken =
        m[at] === "." ? wordAt(skip(at + 1)) === "bind" : ((runsWithThis && !assigned(last + 1)) || isElementCallback(open)) && !dataRead(last + 1);
      if ((!call && !isTaken) || (call?.paren !== undefined && m[skip(call.paren + 1)] === ")")) continue;
      const key = skip(open + 1);
      const { spellings, end } = spellExpression(key, 0);
      const names = skip(end) === close ? spellings : UNKNOWN_SPELLING;
      if (!names.some((name) => maySpell(name, "setPreference") || maySpell(name, "savePreference"))) continue;
      const receiver = receiverBefore(open);
      const receivers = receiversOf(receiver);
      if (knownReceiver(receiver, receivers) && !receivers.some((r) => stripGlobal(r.name ?? "") === "GlideUser")) continue;
      if (receiver !== undefined && isOwnObject(receiver)) continue;
      reaches ??= USER_WORDS.some(namesClass) || escapedWords.some((word) => USER_WORDS.includes(word)) || namesUnseenGlobal();
      if (!reaches) return;
      preferenceWrite(close, "a computed call, which may be GlideUser.setPreference,", call?.paren);
    }
  }

  /** True when a member's `[` stands in the arguments of a call that runs a function for each element (`list.forEach(u[m], u)`). */
  function isElementCallback(at: number): boolean {
    let paren = outer.get(at);
    for (let i = 0; i < MAX_GROUPS && paren !== undefined && m[paren] === "("; i++, paren = outer.get(paren)) {
      const before = back(paren - 1);
      const head = m.slice(Math.max(paren, at - MAX_HEAD), at);
      const key = m[before] === "]" ? stringAt.get(skip(brackets.get(before)! + 1))?.value : undefined;
      const word = key ?? /[\w$]+$/.exec(m.slice(Math.max(0, before - MAX_KEYWORD), before + 1))?.[0];
      // `list.filter((x) => o[x])` gets the arrow function, and `Array.from(o[k])` a list.
      if (word !== undefined)
        return (
          (key !== undefined || m[back(before - word.length)] === ".") &&
          !head.includes("=>") &&
          (ELEMENT_CALLBACKS.has(word) || (word === "from" && head.includes(",")))
        );
    }
    return false;
  }

  /** True when the `)` at an offset closes parentheses around an expression: not a call's, a condition's or a parameter list's. */
  function isGroup(end: number): boolean {
    const open = brackets.get(end);
    if (open === undefined) return false;
    const before = back(open - 1);
    const word = /[\w$]+$/.exec(m.slice(Math.max(0, before - MAX_KEYWORD), before + 1))?.[0];
    return word === undefined ? m[before] !== "]" && m[before] !== "`" : GROUP_KEYWORDS.has(word);
  }

  /** True when a spelling, whose unknown parts may be any text, may be `name`. */
  function maySpell(spelling: Spelling, name: string): boolean {
    return new RegExp(`^${spelling.map((part) => (part === null ? ".*" : part.replace(/[^\w]/g, "\\$&"))).join("")}$`).test(name);
  }

  /** True for a variable whose every assignment is an object, an array or a function written there. */
  function isOwnObject(name: string): boolean {
    const sites = assignedAt.get(name);
    return sites !== undefined && !writtenOtherwise.has(name) && sites.every((at) => m[at] === "{" || m[at] === "[" || wordAt(at) === "function");
  }

  /**
   * True when the script calls, or reads a member of, a global it does not declare and no catalogue
   * knows (`global.kgLib` too), or takes a member of `gs` under a computed name.
   */
  function namesUnseenGlobal(): boolean {
    for (const match of m.matchAll(WORD)) {
      let name = decodeEscapes(match[0]);
      // `for each (…)`, a Rhino extension.
      if (name === "each" && wordAt(back(match.index - 1) - 2) === "for") continue;
      if (/^\d/.test(name) || CALL_KEYWORDS.has(name) || declared.has(name) || name === "this" || name === "arguments") continue;
      const before = back(match.index - 1);
      if (m[before] === "." && m[before - 1] !== ".") continue;
      let next = skip(match.index + match[0].length);
      if (m[next] === "[" && (name === "gs" || name === "global" || name === "globalThis")) return true;
      if ((name === "global" || name === "globalThis") && m[next] === ".") {
        const member = skip(next + 1);
        name = wordAt(member) ?? name;
        next = skip(member + name.length);
      }
      if (!"([.`?".includes(m[next] ?? " ")) continue;
      if (serverGlobal(name) === undefined && knownClass(name) === undefined && !CATALOGUE.globals.some((entry) => entry.name === name)) return true;
    }
    return false;
  }

  /** True for the name of a property-write method, where this script may have one. */
  function isPropertyMethod(name: string): boolean {
    return name === "setProperty" || (untypedPropertyMethods.has(name) && namesClass("GlideProperties"));
  }

  /** A property-write method the scan does not follow to the name it is given (FIX-048). */
  function takenProperty(offset: number, what: string): void {
    writes.push({ offset, what });
    unseenProperty(offset, what, "taken");
  }

  reflectedMembers();
  resultCalls();

  /**
   * A call of a function a call returns, given an object and a name (`lib.getter()(gs, k)`, also as
   * a tag): one from code the scan does not see may read and call a member by the name it is given,
   * as a getter read by reflection does (FIX-112). It counts as a member by a name the scan cannot
   * spell, read from a value it cannot type (META-WRAPPER-INTERNAL on a wrapped run).
   */
  function resultCalls(): void {
    for (let close = m.indexOf(")"); close !== -1; close = m.indexOf(")", close + 1)) {
      const next = skip(close + 1);
      const open = openOf[close]!;
      if ((m[next] !== "(" && m[next] !== "`") || open < 0) continue;
      const before = back(open - 1);
      const c = m[before];
      let word = "";
      let start = before;
      if (c !== undefined && isWordChar(c)) {
        while (start > 0 && isWordChar(m[start - 1]!)) start--;
        word = m.slice(start, before + 1);
      }
      if (c !== ")" && c !== "]" && (word === "" || CALL_KEYWORDS.has(word))) continue;
      // The script's own function is scanned: a getter it returns counts where it stands.
      if (ownFunctions.has(word) && m[back(start - 1)] !== ".") continue;
      const end = m[next] === "(" ? closeOf[next]! : -1;
      if (m[next] === "(" && (end <= next || argumentRanges(next, end).length < 2)) continue;
      unspelledMembers.push(next);
      if (!options.raw && m[next] === "(") internal(next, (where, snippet) => computedMemberFinding(where, snippet, "scanned"));
    }
  }

  /**
   * A member read by reflection (FIX-112): `Reflect.get(o, k)` reads `o[k]`, and a property
   * descriptor of `o` at `k` (`Reflect.getOwnPropertyDescriptor`, `Object.getOwnPropertyDescriptor`)
   * holds it as its `value` (the descriptor itself counts when no `.value` follows). Each name the
   * scan spells counts as the member by that name does, called or taken: the update set's calls, a
   * namespace's class word or a capitalised one used as a class, a write method, a property or
   * preference method; one it cannot spell counts as a member by a computed name does
   * (META-WRAPPER-INTERNAL, a switch in a script that names one or on a `--raw` run, a computed
   * call). So does a getter, Reflect or an alias of either the scan does not see called where it
   * stands (passed, stored, in a branch, read by a computed name), and an enumeration of an object's
   * values (`Object.values`, `Object.entries`) of anything but a literal, which hands out its members.
   */
  function reflectedMembers(): void {
    // Local names for Reflect, Object or a getter (`var R = Reflect`, `var g = Reflect.get`, `var S = R`), by the text of what they are written with.
    const rootNames = new Map<string, string>([
      ["Reflect", "Reflect"],
      ["Object", "Object"],
    ]);
    const getterNames = new Map<string, string>();
    /** Local names for an enumerator (`var v = Object.values`, `var { values } = Object`, a bare `values` in a script with `with (Object)`). */
    const enumeratorNames = new Map<string, string>();
    /** Where an alias's value, a destructuring's source or a `with` object names one: no read there. */
    const sources = new Set<number>();
    /** A value's text without spaces or the global object's names in front (`global.`, `globalThis.`, `this.`): a short text only. */
    const short = (from: number, to: number): string =>
      to - from > MAX_GETTER_TEXT
        ? ""
        : m
            .slice(from, to)
            .replace(/\s+/g, "")
            .replace(/^(?:(?:global|globalThis|this)\.)+/, "");
    /** The global a dotted name stands for, through the aliases known so far (`Reflect.get` for `R.get`). */
    const resolved = (value: string): string => {
      const dot = value.indexOf(".");
      const root = rootNames.get(dot < 0 ? value : value.slice(0, dot));
      if (root !== undefined) return dot < 0 ? root : `${root}${value.slice(dot)}`;
      return getterNames.get(value) ?? value;
    };
    /** The global a value's text names whole (`Reflect`, `global.Reflect.get`, `R.get`), if any. */
    const named = (from: number, to: number): string => resolved(short(from, to));
    const written: Array<{ name: string; k: number; value: string }> = [];
    for (const [name, sites] of assignedAt) {
      for (const k of sites) {
        const value = short(k, expressionEnd(k));
        if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value)) written.push({ name, k, value });
      }
    }
    for (let links = 0, added = true; added && links < MAX_ALIAS_LINKS; links++) {
      added = false;
      for (const { name, k, value } of written) {
        const meaning = resolved(value);
        if (meaning === "Reflect" || meaning === "Object") {
          if (!rootNames.has(name)) added = true;
          rootNames.set(name, meaning);
          sources.add(k);
        } else if (REFLECTIVE_GETTERS.has(meaning)) {
          if (!getterNames.has(name)) added = true;
          getterNames.set(name, meaning);
          sources.add(k);
        } else if (REFLECTIVE_ENUMERATORS.has(meaning)) {
          enumeratorNames.set(name, meaning);
          sources.add(k);
        }
      }
    }
    // A getter destructured from its owner (`var { get } = Reflect`), and, fail closed, a bare
    // getter's name anywhere in a script with `with` on its owner. A pattern the scan does not read
    // whole leaves its source a read it cannot follow.
    for (const { node, source } of patterns) {
      const owner = source ? named(source[0], source[1]) : "";
      if (owner !== "Reflect" && owner !== "Object") continue;
      let whole = true;
      for (const item of node.items) {
        if (isPatternNode(item) || item.key === undefined || item.name === undefined) whole = false;
        else if (REFLECTIVE_GETTERS.has(`${owner}.${item.key}`)) getterNames.set(item.name, `${owner}.${item.key}`);
        else if (REFLECTIVE_ENUMERATORS.has(`${owner}.${item.key}`)) enumeratorNames.set(item.name, `${owner}.${item.key}`);
      }
      if (whole) sources.add(skip(source![0]));
    }
    for (const match of m.matchAll(WITH_HEAD)) {
      const paren = match.index + match[0].length - 1;
      const close = closeOf[paren] ?? -1;
      const owner = close > paren ? named(paren + 1, close) : "";
      if (owner !== "Reflect" && owner !== "Object") continue;
      sources.add(skip(paren + 1));
      for (const getter of [...REFLECTIVE_GETTERS, ...REFLECTIVE_ENUMERATORS]) {
        const [root, method] = getter.split(".") as [string, string];
        if (root !== owner || declared.has(method)) continue;
        if (REFLECTIVE_GETTERS.has(getter)) getterNames.set(method, getter);
        else enumeratorNames.set(method, getter);
      }
    }
    /**
     * The one name a bracketed key spells (`['get']`, `[k]` with `k` holding `'get'`, `['g' + 'et']`),
     * read as B-036 tells a table (`spelledTables`): no name in a script with `with`, whose object
     * may hold another, and only a plain one, as a pattern spells only its default (review round 2).
     * Where that declines, `loose` holds what B-019's speller reads; no `name`: the bracket is unread.
     */
    const keyRead = (open: number, close: number): { name?: string; loose?: readonly string[] } => {
      const key = skip(open + 1);
      if (key >= close) return {};
      const whole = (spelled: { spellings: Spelling[]; end: number }): string[] | undefined =>
        skip(spelled.end) === close && spelled.spellings.every((sp) => sp.every((part) => part !== null))
          ? [...new Set(spelled.spellings.map((sp) => sp.join("")))]
          : undefined;
      const loose = whole(spellExpression(key, 0));
      if (loose === undefined) return {};
      if (hasWith && /[A-Za-z_$\\]/.test(m.slice(key, close))) return { loose };
      let tied: string[] | undefined;
      tying = true;
      try {
        tied = whole(spellExpression(key, 0));
      } finally {
        tying = false;
      }
      return tied?.length === 1 ? { name: tied[0]! } : { loose };
    };
    const keyName = (open: number, close: number): string | undefined => keyRead(open, close).name;
    /**
     * Whether Object alone, its text from `at` to `end`, hands nothing on: a test (`x instanceof
     * Object`, `typeof Object`, a comparison), a call or `new` of Object itself, an object literal's
     * key, or the member of a value other than the global object (`java.lang.Object`). Bracketed
     * (`this['Object']`), only a call of it.
     */
    const objectHandsNothing = (at: number, end: number, bracketed: boolean): boolean => {
      const after = skip(end + 1);
      if (m[after] === "(") return true;
      if (bracketed) return false;
      let before = back(at - 1);
      if (m[before] === "." && m[before - 1] !== ".") {
        const receiver = receiverBefore(before);
        if (receiver === undefined || !/^(?:(?:global|globalThis|this)\.)*(?:global|globalThis|this)$/.test(receiver)) return true;
        before = back(operandStart(before).head - 1);
      }
      let word = before;
      while (word > 0 && isWordChar(m[word - 1]!)) word--;
      if (isWordChar(m[before] ?? " ") && ["instanceof", "typeof", "new"].includes(m.slice(word, before + 1))) return true;
      if (m.startsWith("==", after) || m.startsWith("!=", after)) return true;
      if (m[before] === "=" && (m[before - 1] === "=" || m[before - 1] === "!")) return true;
      return m[after] === ":" && (m[before] === "{" || m[before] === ",");
    };
    /**
     * A dotted chain (`chainFrom`), also through bracketed names it spells as one string
     * (`Object['values']`); `unread`: it stops at a bracket whose name the scan cannot spell so.
     */
    const reflectChain = (first: string, firstEnd: number): { names: string[]; ends: number[]; unread: boolean } => {
      const names = [first];
      const ends = [firstEnd];
      let k = skip(firstEnd);
      while (names.length < MAX_CHAIN) {
        if (m[k] === "." && m[k + 1] !== ".") {
          const w = skip(k + 1);
          const word = wordAt(w);
          if (word === undefined || /^\d/.test(word)) break;
          names.push(decodeEscapes(word));
          ends.push(w + word.length);
          k = skip(w + word.length);
        } else if (m[k] === "[" && memberBracket(back(k - 1))) {
          const close = closeOf[k]!;
          const name = close > k ? keyName(k, close) : undefined;
          if (name === undefined) return { names, ends, unread: true };
          names.push(name);
          ends.push(close + 1);
          k = skip(close + 1);
        } else break;
      }
      return { names, ends, unread: false };
    };
    // Reflect or Object as a bracketed member (`this['Reflect']`, `global[k]` with `k` holding
    // `'Object'`), as the dotted member of anything is read; a bracketed member of anything by a
    // name the scan reads only loosely (a pattern's default, a name a `with` object may shadow)
    // may be either, as the value may be the global object (review rounds 2 and 3).
    const heads: Array<{ at: number; name: string; end: number; bracketed: boolean }> = [];
    for (let k = m.indexOf("["); k !== -1; k = m.indexOf("[", k + 1)) {
      const close = closeOf[k]!;
      if (close <= k || !memberBracket(back(k - 1))) continue;
      const read = keyRead(k, close);
      const owners = read.name !== undefined ? [read.name] : read.loose !== undefined ? ["Reflect", "Object"] : [];
      for (const name of owners) {
        if ((name === "Reflect" || name === "Object") && !declared.has(name)) heads.push({ at: skip(k + 1), name, end: close + 1, bracketed: true });
      }
    }
    const local = [...rootNames.keys(), ...getterNames.keys(), ...enumeratorNames.keys()].map((name) => name.replace(/[$]/g, "\\$")).join("|");
    for (const match of m.matchAll(new RegExp(`(?<![\\w$])(?:${local})(?![\\w$])`, "g"))) {
      heads.push({ at: match.index, name: decodeEscapes(match[0]), end: match.index + match[0].length, bracketed: false });
    }
    for (const head of heads) {
      // The getter: `Reflect.get`, a descriptor's getter or an alias of one, then `.call` or `.apply`, then `(`.
      const { bracketed } = head;
      const chain = reflectChain(head.name, head.end);
      const parts = [...chain.names];
      const ends = [...chain.ends];
      if (parts[0] === "global" || parts[0] === "globalThis") {
        parts.shift();
        ends.shift();
      }
      // The script's own Reflect or Object is no getter, nor is a member named like a local alias
      // (`o.R`), nor a name written there (`var R = Reflect`: its reads are judged).
      const global = parts[0] === "Reflect" || parts[0] === "Object";
      if (
        !bracketed &&
        ((global && declared.has(parts[0]!)) || (!global && m[back(head.at - 1)] === ".") || sources.has(head.at) || (parts.length === 1 && assigned(head.end)))
      )
        continue;
      const chainEnd = ends[ends.length - 1]! - 1;
      let getter: string | undefined;
      let used = 0;
      const alias = getterNames.get(parts[0]!);
      const owner = bracketed ? parts[0] : rootNames.get(parts[0]!);
      const enumerator = bracketed ? undefined : enumeratorNames.get(parts[0]!);
      if (alias !== undefined && owner === undefined) {
        getter = alias;
        used = 1;
      } else if (owner !== undefined && parts.length >= 2 && REFLECTIVE_GETTERS.has(`${owner}.${parts[1]}`)) {
        getter = `${owner}.${parts[1]}`;
        used = 2;
      }
      // A bracket whose name the scan cannot spell, on Reflect, Object, a getter or an enumerator: a
      // member by a name it cannot resolve, which may be a getter or a method that runs one.
      const run = getter !== undefined && (parts[used] === "call" || parts[used] === "apply" || parts[used] === "bind") ? parts[used] : undefined;
      if (
        chain.unread &&
        ((owner !== undefined && parts.length === 1) ||
          (enumerator !== undefined && parts.length === 1) ||
          (getter !== undefined && parts.length === used + (run ? 1 : 0)))
      ) {
        unreadMember(head.at, chainEnd);
        continue;
      }
      if (getter === undefined) {
        // Another member of Reflect or Object (`Reflect.apply`, `Object.keys`) reads none by reflection,
        // nor does Object where it hands nothing on (`x instanceof Object`, `Object(x)`); an enumeration
        // of values hands out every member of anything but a literal, and Reflect, Object, an
        // enumerator or an alias alone may be called where the scan does not see it.
        const paren = skip(chainEnd + 1);
        const enumeration =
          enumerator !== undefined ? parts.length === 1 : owner === "Object" && parts.length === 2 && REFLECTIVE_ENUMERATORS.has(`Object.${parts[1]}`);
        if (enumeration && m[paren] === "(") {
          // A literal, or JSON.parse's result, is data: no global is behind it.
          const arg = skip(paren + 1);
          const data = "{[".includes(m[arg] ?? "") || /^JSON\s*\.\s*parse\s*\(/.test(m.slice(arg, arg + 24));
          if (!data) unreadMember(head.at, closeOf[paren]! >= 0 ? closeOf[paren]! : chainEnd, true);
        } else if (enumeration) unreadMember(head.at, chainEnd, true);
        else if (owner !== undefined && parts.length === 1 && !(owner === "Object" && objectHandsNothing(head.at, chainEnd, bracketed)))
          unreadMember(head.at, chainEnd);
        continue;
      }
      // A property of the getter (`Reflect.get.length`) reads none.
      if (parts.length > used + (run ? 1 : 0)) continue;
      const paren = skip(ends[ends.length - 1]!);
      let close = m[paren] === "(" ? (closeOf[paren] ?? -1) : -1;
      if (close < 0) {
        unreadMember(head.at, chainEnd);
        continue;
      }
      let args = argumentRanges(paren, close);
      // `Reflect.get.bind(t, o)(k)`: the bound arguments, then those of the call of what it binds.
      if (run === "bind") {
        const next = skip(close + 1);
        const nextClose = m[next] === "(" ? (closeOf[next] ?? -1) : -1;
        if (nextClose < 0) {
          unreadMember(head.at, close);
          continue;
        }
        args = [...args.slice(1), ...argumentRanges(next, nextClose)];
        close = nextClose;
      }
      // Where the member ends: the call, or a descriptor's `.value` right after it.
      let end = close;
      if (getter !== "Reflect.get") {
        const dot = skip(close + 1);
        const at = skip(dot + 1);
        if (m[dot] === "." && m[dot + 1] !== "." && wordAt(at) === "value") end = at + "value".length - 1;
      }
      const start = head.at;
      if (run === "call") args = args.slice(1);
      else if (run === "apply") {
        const list = args[1];
        const open = list ? skip(list[0]) : -1;
        const listEnd = open >= 0 && m[open] === "[" ? (closeOf[open] ?? -1) : -1;
        args = listEnd > open && skip(listEnd + 1) === list![1] ? argumentRanges(open, listEnd) : [];
      }
      const [first, second] = args;
      const spread = (range: [number, number] | undefined): boolean => range !== undefined && m.startsWith("...", skip(range[0]));
      if (!first || !second || spread(first) || spread(second)) {
        unreadMember(paren, end);
        continue;
      }
      const keyAt = skip(second[0]);
      const spelled = spellExpression(keyAt, 0);
      const names =
        skip(spelled.end) === second[1] && spelled.spellings.every((sp) => sp.every((part) => part !== null))
          ? [...new Set(spelled.spellings.map((sp) => sp.join("")))]
          : undefined;
      if (names === undefined) {
        unreadMember(keyAt, end);
        continue;
      }
      // The receiver: a dotted name or `new` of a class that is the whole first argument, else one the scan cannot type.
      const from = skip(first[0]);
      const to = back(first[1] - 1) + 1;
      const text = m.slice(from, to);
      const receiver = /^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*$/.test(text)
        ? receiverBefore(to)
        : /^new\b/.test(text) && m[back(to - 1)] === ")"
          ? newBefore(to)
          : undefined;
      const root = receiver?.split(".")[0];
      const namespace =
        (root !== undefined && (isNamespaceName(stripGlobal(receiver!)) || namespaceLocals.has(root) || (!declared.has(root) && isNamespaceName(receiver!)))) ||
        spellsNamespace(from, to);
      const call = callAfter(end + 1);
      if (!options.raw) {
        const scope = names.find((n) => SCOPE_MEMBERS.has(n));
        if (scope !== undefined) internal(keyAt, (where, snippet) => scopeMemberFinding(scope, where, snippet));
      }
      for (const name of names) {
        const what = `${receiver ?? "…"}['${name}']`;
        // FIX-273 review round 3: a key method read by reflection (`Object.getOwnPropertyDescriptor(GlideRecord.prototype, 'get')`).
        if (SCAN_KEY_METHODS.has(name) && !keyReceiverExempt(name, receiver))
          keyMethodsUnread.push({ offset: keyAt, how: `the ${name} it reads by reflection` });
        if (NEVER_DML_METHODS.has(name)) writes.push({ offset: keyAt, what: name, ops: neverMethodOps(name) });
        callReference(keyAt, name, receiver);
        // Another value's, as by a literal key: B-259's class use, and in any case on any use but data (FIX-110).
        if (namespace) classWordHit(keyAt, what, name);
        else if (
          neverClassWordHit(name) &&
          ((/^[A-Z]/.test(name) && classUseFrom(start, end)) || classWordCounts(useAfter(start, end), /^[A-Z]/.test(name), false))
        )
          classWordHit(keyAt, `…['${name}']`, name);
        if (call) {
          methodCall(keyAt, name, receiver, call.paren, skip(to));
          if (name === "set" && stripGlobal(receiver ?? "") === "GlideProperties") propertyWrite(keyAt, "GlideProperties.set()", call.paren);
          continue;
        }
        if (name === "setProperty" || untypedPropertyMethods.has(name)) writes.push({ offset: keyAt, what: name });
        if (name === "setPreference" || name === "savePreference") preferenceWrite(keyAt, name, undefined);
      }
    }
    unknownDescriptorGetters(rootNames, getterNames);
  }

  /**
   * A descriptor's getter read as a member of a value the scan does not name as Reflect, Object or
   * an alias of either (`[Object][0].getOwnPropertyDescriptor`), or by a bare name it does not
   * know: a member by reflection it cannot read (FIX-112).
   */
  function unknownDescriptorGetters(rootNames: ReadonlyMap<string, string>, getterNames: ReadonlyMap<string, string>): void {
    for (const match of m.matchAll(/(?<![\w$])getOwnPropertyDescriptor(?![\w$])/g)) {
      const dot = back(match.index - 1);
      if (m[dot] === ".") {
        const receiver = m[dot - 1] === "." ? undefined : receiverBefore(m[dot - 1] === "?" ? dot - 1 : dot);
        if (receiver !== undefined && rootNames.has(receiver.split(".").pop()!)) continue;
      } else if (getterNames.has(match[0]) || declared.has(match[0])) continue;
      unreadMember(match.index, match.index + match[0].length - 1);
    }
  }

  /**
   * A member by reflection whose name the scan cannot spell, ending at `end`: as a member by a
   * computed name is. `handed`: an enumeration hands out every member, whatever reads its result.
   */
  function unreadMember(at: number, end: number, handed = false): void {
    if (handed || !dataRead(end + 1)) unspelledMembers.push(at);
    if (!options.raw) internal(at, (where, snippet) => computedMemberFinding(where, snippet, "scanned"));
    if (callAfter(end + 1)) {
      writes.push({ offset: at, what: "a computed call", ops: NEVER_OPS });
      anyMethodCalls.push(at);
    }
  }

  /**
   * Where the name a function run through `call` or `apply` is given starts, after the word that
   * ends at `end` (`f.call(t, name, …)`, `f.apply(t, [name, …])`): the offset before it, as a
   * call's `(` is, for the spelling of its first argument; undefined where the scan cannot tell.
   */
  function runNameAt(end: number): number | undefined {
    const w = skip(skip(end) + 1);
    const how = wordAt(w);
    const paren = skip(w + (how?.length ?? 0));
    if (m[paren] !== "(" || closeOf[paren]! < 0) return undefined;
    const second = argumentRanges(paren, closeOf[paren]!)[1];
    if (second === undefined) return undefined;
    if (how === "call") return second[0] - 1;
    const list = skip(second[0]);
    return m[list] === "[" ? list : undefined;
  }

  /** The arguments of the call whose `(` is at `open` and `)` at `close`: where each starts and ends, at their own level. */
  function argumentRanges(open: number, close: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    let from = open + 1;
    for (let at = open + 1; at < close; at++) {
      const c = m[at]!;
      if ("([{".includes(c) && closeOf[at]! > at && closeOf[at]! < close) at = closeOf[at]!;
      else if (c === ",") {
        out.push([from, at]);
        from = at + 1;
      }
    }
    if (out.length > 0 || skip(from) < close) out.push([from, close]);
    return out;
  }

  // A catalogued namespace (`sn_atf`, B-026) named in code, in a string or template that spells it
  // whole, or by literals joined with `+`: the scan cannot tell which of its members the script
  // reaches, so each such name has the namespace's effect (fail closed).
  for (const entry of NAMESPACES) {
    const effect = `names the namespace ${entry.prefix}, and the scan cannot tell which of its members the script reaches; any of them ${entry.effect}`;
    for (const match of m.matchAll(WORD)) if (decodeEscapes(match[0]) === entry.prefix) hit(match.index, entry.rule, entry.prefix, effect);
    const spelled = [
      ...strings,
      ...joinedLiterals(),
      ...templates.filter((t) => t.holes.length === 0 && t.quasis.length === 1).map((t) => ({ start: t.start, value: t.quasis[0]! })),
    ];
    for (const s of spelled) if (s.value === entry.prefix) hit(s.start, entry.rule, `'${entry.prefix}'`, effect);
  }

  /**
   * A member read by a computed name other than one string literal (FIX-041): `x[k]`, `x?.[k]`, and
   * a computed key `{ [k]: v }`, which may destructure. A name the scan spells (literals joined by
   * `+`, a variable it spells) blocks as a scope member does by name; any other name blocks
   * whatever the receiver, since the scan cannot tell a function, `arguments` or `this` from an
   * array or a record. A number literal is no name, and a member only assigned is not read. A
   * member's name the scan spells is matched against the update set's calls as a name written
   * out is, and one it cannot spell is kept for the script's names, also on a raw run (B-259
   * review round 8).
   */
  function computedNames(): void {
    const closeOf = new Map<number, number>();
    const open: number[] = [];
    for (let k = 0; k < m.length; k++) {
      if (m[k] === "[") open.push(k);
      else if (m[k] === "]" && open.length > 0) closeOf.set(open.pop()!, k);
    }
    for (const [at, close] of closeOf) {
      const key = skip(at + 1);
      const literal = stringAt.get(key);
      if (key >= close || (literal && skip(literal.end) === close) || NUMBER_KEY.test(m.slice(key, close).trim())) continue;
      const before = back(at - 1);
      const member = memberBracket(before);
      if (!member && !((m[before] === "{" || m[before] === ",") && m[skip(close + 1)] === ":")) continue;
      const read = !member || !assigned(close + 1);
      const spelled = spellExpression(key, 0);
      const names =
        skip(spelled.end) === close && spelled.spellings.every((sp) => sp.every((part) => part !== null))
          ? spelled.spellings.map((sp) => sp.join(""))
          : undefined;
      if (member) {
        const receiver = receiverBefore(at) ?? newBefore(at);
        // `f['call'](gr)`, `f['call']?.(gr)`: a function method by a name the scan spells (FIX-285).
        const paren = m[skip(close + 1)] === "(" ? skip(close + 1) : isOptionalCall(close + 1) ? skip(skip(close + 1) + 2) : undefined;
        for (const name of new Set(names ?? [])) {
          if (paren !== undefined && THIS_METHOD_NAMES.has(name)) functionMethodRun(key, name, receiver, paren);
          if (paren !== undefined && (THIS_ARG_METHODS.has(name) || name === "from")) callbackRun(key, name, receiver, paren);
        }
        if (names !== undefined) for (const name of new Set(names)) callReference(key, name, receiver);
        else if (read && !dataRead(close + 1)) {
          unspelledMembers.push(key);
          bracketsOf.set(key, [at, close]);
        }
        // A method by a name joined in brackets has the tier it has written out, called or taken (FIX-275).
        const call = paren === undefined ? callAfter(close + 1) : { paren };
        const onGiven = call?.paren === undefined && m[skip(close + 1)] === ".";
        for (const name of read ? new Set(names ?? []) : []) {
          if (call === undefined) jobNamed(key, name);
          else methodCall(key, name, receiver, call.paren, at, onGiven);
        }
        // FIX-273 review round 2: a key method by a name joined in brackets, whose call's arguments the scan does not read.
        const keyName = names?.find((name) => SCAN_KEY_METHODS.has(name));
        if (keyName !== undefined) keyMethodsUnread.push({ offset: key, how: `the ${keyName} it names in brackets` });
      } else for (const name of new Set(names ?? [])) jobNamed(key, name);
      if (names === undefined) {
        if (read && !options.raw) internal(key, (where, snippet) => computedMemberFinding(where, snippet, "scanned"));
        continue;
      }
      const method = read ? names.find(isPropertyMethod) : undefined;
      if (method !== undefined) takenProperty(key, method);
      const name = names.find((n) => SCOPE_MEMBERS.has(n) && (n !== "caller" || read));
      if (name !== undefined && !options.raw) internal(key, (where, snippet) => scopeMemberFinding(name, where, snippet));
    }
  }

  /** True when the member that ends before offset `end` is read for a member of its own other than `call`, `apply` or `bind` (`rows[i].name`): data, no method. */
  function dataRead(end: number): boolean {
    const k = skip(end);
    if (m[k] !== "." || m[k + 1] === ".") return false;
    const word = wordAt(skip(k + 1));
    return word !== undefined && word !== "call" && word !== "apply" && word !== "bind";
  }

  /**
   * Whether the `[` after offset `before` opens a member access: after a name, `)`, `]`, `}` (a
   * function, object or class literal; a block's end is taken as one too, fail closed), a literal
   * or `?.`, not after a keyword.
   */
  function memberBracket(before: number): boolean {
    const c = m[before];
    if (c === undefined) return false;
    if (c === ")" || c === "]" || c === "}" || c === "'" || c === '"' || c === "`") return true;
    if (c === ".") return m[before - 1] === "?";
    if (!isWordChar(c)) return false;
    let start = before;
    while (start > 0 && isWordChar(m[start - 1]!)) start--;
    return !ARRAY_AFTER.has(m.slice(start, before + 1));
  }

  // A sys_properties write in a script whose strings name a listed property (B-287's check, B-019).
  if (propertyWrites.length > 0) {
    const named = new Map<string, ReturnType<typeof neverPropertyMentions>[number]>();
    for (const s of strings) for (const h of neverPropertyMentions(s.value)) if (!named.has(h.matcher.id)) named.set(h.matcher.id, h);
    for (const write of propertyWrites) for (const h of named.values()) hit(write.offset, h.row.rule, write.what, neverMentionEffect(h));
  }

  // The update set's calls on receivers the scan cannot type (B-259): in a script whose code or
  // strings name the class of a call matcher, a member by a name of that class's own patterns (not
  // every method), and a computed call or a function run with another `this` as every method of it.
  // The class may be spelled in literals joined by `+` or with escapes in an identifier (review round 2).
  const callClasses = [
    ...new Set(
      neverNamesIn([m, ...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings(), ...escapedWords]).calls.map((h) =>
        h.pattern.slice(0, h.pattern.lastIndexOf(".")),
      ),
    ),
  ];
  for (const cls of callClasses) {
    const how = `in a script that names ${cls}`;
    for (const ref of untypedRefs) {
      const h = neverCallHit(cls, ref.method);
      if (h && !h.pattern.startsWith("*.") && !h.pattern.endsWith(".*"))
        hit(ref.offset, h.row.rule, `${ref.method}()`, neverCallEffect(h, `on a value the scan cannot type, ${how}`));
    }
    for (const offset of anyMethodCalls) {
      for (const h of neverClassCallHits(cls)) hit(offset, h.row.rule, "a call the scan cannot follow", neverCallEffect(h, `any method of it, ${how}`));
    }
    if (!UNCONFIRMED_CLASSES.has(cls)) continue;
    const isClass = (r: Receiver): boolean => r.name !== undefined && normalizeNeverClass(r.name) === cls;
    const receiverIs = (dot: number): boolean => receiversOf(receiverBefore(dot) ?? newBefore(dot)).some(isClass);
    const holds = (variable: string): boolean => (variables.get(variable) ? receiversOf(variable).some(isClass) : false);
    for (const offset of unfollowedClass({ masked, cls, joined: joinedStrings(), decode: decodeEscapes, receiverIs, holds })) {
      for (const h of neverClassCallHits(cls))
        hit(
          offset,
          h.row.rule,
          "a class the scan cannot follow",
          neverCallEffect(h, "any method of it: the class or its object goes where the scan does not follow it"),
        );
    }
  }
  // A member by a name the scan cannot spell (`gs[k]`, called or not), in a script whose code or
  // strings name a method of a call matcher on every receiver (`setCurrentUpdateSetId`): that call
  // (B-259 review round 8), as a computed call is a write of a listed table the script names (B-019).
  // On a `--raw` run, which posts no wrapper to refuse such a read (META-WRAPPER-INTERNAL), the never
  // list cannot be excluded: each such call, whatever the script names (FIX-112; counted below).
  let rawSwitches: ReturnType<typeof neverEveryReceiverCallHits> = [];
  if (unspelledMembers.length > 0) {
    const named = new Map<string, { h: NonNullable<ReturnType<typeof neverCallHit>>; word: string }>();
    const seen = new Set<string>();
    for (const text of [m, ...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings(), ...escapedWords]) {
      for (const word of text.match(METHOD_WORD) ?? []) {
        const lower = word.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        const h = neverCallHit(undefined, word);
        if (h && !named.has(h.matcher.id)) named.set(h.matcher.id, { h, word });
      }
    }
    if (options.raw) rawSwitches = neverEveryReceiverCallHits().filter((h) => !named.has(h.matcher.id));
    for (const offset of unspelledMembers) {
      for (const { h, word } of named.values())
        hit(offset, h.row.rule, "a member the scan cannot name", neverCallEffect(h, `by a name the scan cannot spell, in a script that names ${word}`));
    }
  }

  // Only this scan judges the script, so it fails closed (B-019): a write anywhere in a script whose
  // code or strings (not its comments), or a `--file` it is given (FIX-064), name a listed table or
  // property counts as a write of it, for the ops of the write; so does a table argument that may
  // spell a listed name in parts, some of them known (`p + 'audit'` with `p` not known), also through
  // a variable that grows (FIX-065). A property row counts for every write: a record write the scan
  // cannot type may be one of `sys_properties`.
  // `executeNow` named anywhere else, in a string or built of literals (`gs['execute' + 'Now']`): a
  // run of a scheduled job, for a control's named records (FIX-154 review round 1).
  if (jobRuns.length === 0) {
    const JOB_RUN = /(?<![\w$])executeNow(?![\w$])/;
    const at = [...strings, ...joinedLiterals()].find((lit) => JOB_RUN.test(lit.value))?.start ?? (JOB_RUN.test(m) ? m.search(JOB_RUN) : undefined);
    if (at !== undefined) jobRuns.push({ offset: at, what: "executeNow (named)" });
  }
  if (writes.length > 0 || jobRuns.length > 0) {
    const tableArgs = tableArguments();
    // Only a spelling whose parts are table-name characters may be a table's name.
    const spelledTables = (everyTable ? [] : tableArgs)
      .flatMap((at) => spellExpression(at, 0).spellings)
      .filter((sp) => sp.every((part) => part !== null && TABLE_NAME_PART.test(part)));
    const texts = [m, ...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings(), ...spelledTables.map((sp) => sp.join(""))];
    const named = neverNamesIn(texts, place);
    const sources = new Map<NeverMatcher, NameSource>();
    const roots = everyTable ? [UNREAD_NAME] : scannedNames(masked, tableArgs);
    const maySpell = spelledNameTest(roots);
    // A name known whole is no family's when its `except` takes it (FIX-154).
    const split = {
      partly: () => spelledNameTest(roots.filter((root) => root.kind !== "text")),
      whole: roots.flatMap((root) => (root.kind === "text" ? [root.text] : [])),
    };
    for (const h of neverSpelledTableHits(maySpell, place, split)) {
      if (named.tables.some((known) => known.matcher === h.matcher)) continue;
      named.tables.push(h);
      sources.set(h.matcher, "argument");
    }
    const inFiles = neverNamesIn(Object.values(options.files ?? {}), place);
    for (const h of inFiles.tables) {
      if (named.tables.some((known) => known.matcher === h.matcher)) continue;
      named.tables.push(h);
      sources.set(h.matcher, "file");
    }
    for (const h of inFiles.properties) {
      if (named.properties.some((known) => known.matcher === h.matcher)) continue;
      named.properties.push(h);
      sources.set(h.matcher, "file");
    }
    // A listed preference a --file names counts as one the text names (FIX-154, as FIX-064 for tables).
    for (const h of inFiles.preferences) {
      if (named.preferences.some((known) => known.matcher === h.matcher)) continue;
      named.preferences.push(h);
      sources.set(h.matcher, "file");
    }
    // One finding per rule and line.
    const lines = new Set([...hits.values()].map((h) => `${source.positionAt(h.offset).line}|${h.rule}`));
    const coarse = (offset: number, rule: string, what: string, effect: string): void => {
      const key = `${source.positionAt(offset).line}|${rule}`;
      if (lines.has(key)) return;
      lines.add(key);
      hit(offset, rule, what, effect);
    };
    // A preference row (B-259): a listed preference the text names, and a write the scan cannot tie
    // to a table in a script that names sys_user_preference, whose preference it cannot tell; a
    // --file that names the table counts as the text does (FIX-154, as FIX-064 for tables).
    const namesPreferences = (text: string): boolean =>
      text
        .toLowerCase()
        .match(/[a-z0-9_]+/g)
        ?.includes(NEVER_PREFERENCE_TABLE) === true;
    const preferenceTable = [m, ...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings()].some(namesPreferences)
      ? "script"
      : Object.values(options.files ?? {}).some(namesPreferences)
        ? "file"
        : undefined;
    const preferenceWhy =
      preferenceTable === "file"
        ? "in a script given a --file that names sys_user_preference, and the scan cannot tell which preference"
        : "in a script whose text names sys_user_preference, and the scan cannot tell which preference";
    for (const write of writes) {
      for (const h of named.tables) {
        if (write.ops?.some((op) => h.matcher.ops.includes(op))) coarse(write.offset, h.row.rule, write.what, neverNamedEffect(h, sources.get(h.matcher)));
      }
      for (const h of named.properties) coarse(write.offset, h.row.rule, write.what, neverNamedEffect(h, sources.get(h.matcher)));
      for (const h of named.preferences) coarse(write.offset, h.row.rule, write.what, neverNamedEffect(h, sources.get(h.matcher)));
      if (preferenceTable && write.ops) {
        for (const h of neverPreferenceRunTimeHits()) coarse(write.offset, h.row.rule, write.what, neverPreferenceRunTimeEffect(h, preferenceWhy));
      }
    }
    // The named control records (FIX-154): a record write or a run of a scheduled job in a script
    // whose text, or a --file it is given, names one of a control's records. The scan cannot tell
    // which record a write is of, so each counts.
    const recordTexts = [m, ...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings()];
    const recordsNamed = neverRecordMentions(recordTexts).map((h) => ({ h, from: "script" as NameSource }));
    for (const h of neverRecordMentions(Object.values(options.files ?? {}))) {
      if (!recordsNamed.some((known) => known.h.matcher === h.matcher)) recordsNamed.push({ h, from: "file" });
    }
    for (const { h, from } of recordsNamed) {
      for (const write of writes)
        if (write.ops?.some((op) => h.matcher.ops.includes(op))) coarse(write.offset, h.row.rule, write.what, neverRecordEffect(h, from));
      for (const run of jobRuns) coarse(run.offset, h.row.rule, run.what, neverRecordEffect(h, from));
    }
    // A drop whose table the scan does not read, in a script whose text, a table argument it may
    // spell or a --file names a table of a control's named records: it deletes them all (review round 1). Judged before FIX-273's
    // check below, whose finding on the same line it keeps.
    if (untiedDrops.length > 0) {
      const recordTables = neverRecordTablesNamedIn(texts).map((h) => ({ h, from: "script" as NameSource }));
      const add = (hits: readonly NeverHit<NeverRecordMatcher>[], from: NameSource): void => {
        for (const h of hits) if (!recordTables.some((known) => known.h.matcher === h.matcher)) recordTables.push({ h, from });
      };
      add(neverSpelledRecordTableHits(maySpell), "argument");
      add(neverRecordTablesNamedIn(Object.values(options.files ?? {})), "file");
      for (const { h, from } of recordTables) for (const drop of untiedDrops) coarse(drop.offset, h.row.rule, drop.what, neverDropRecordsEffect(h, from));
    }
    // FIX-273: in a script whose text or a --file names a table of a control's named records, a
    // record the script chooses by a key it reads at run time (neither a literal it spells nor a
    // --file's parameter) or by a part of a key (any operator but `=` and `IN`) may be a named
    // record, and so may any record of those tables, as the scan lists no form that pins one (review
    // round 5). The scan cannot tie the key to a record, so each record write and job run counts.
    // The sys_ids the text and the --file texts may hold go to before(), which reads which records
    // they are.
    const recordTablesNamed = [...neverRecordTablesNamedIn(recordTexts), ...neverRecordTablesNamedIn(Object.values(options.files ?? {}))];
    if (recordTablesNamed.length > 0 && writes.length + jobRuns.length > 0) {
      const keyTexts: string[] = [];
      const reason = recordKeyWhy(keyTexts);
      const keys = neverRecordKeys([...recordTexts, ...Object.values(options.files ?? {}), ...keyTexts]);
      const why =
        reason ??
        (keys.length > NEVER_RECORD_KEYS_MAX
          ? `whose text and --file texts hold more sys_ids (${keys.length}) than before() reads (${NEVER_RECORD_KEYS_MAX})`
          : keys.length > 0 && options.raw === true
            ? `whose text or --file texts hold a sys_id (${keys[0]}), on a --raw run, which posts no before() to read which record it is`
            : unpinnedHow(unpinnedOnScan()));
      if (why !== undefined) {
        const seenMatchers = new Set<NeverRecordMatcher>();
        for (const h of recordTablesNamed) {
          if (seenMatchers.has(h.matcher)) continue;
          seenMatchers.add(h.matcher);
          for (const write of writes)
            if (write.ops?.some((op) => h.matcher.ops.includes(op))) coarse(write.offset, h.row.rule, write.what, neverRecordKeyEffect(h, why));
          for (const run of jobRuns) coarse(run.offset, h.row.rule, run.what, neverRecordKeyEffect(h, why));
        }
      }
      if (keys.length > 0 && keys.length <= NEVER_RECORD_KEYS_MAX) sink.recordKeys = keys;
    }
    // A property write the scan cannot tell from one of `ai4snow.policy` (FIX-048): a name that is no
    // literal, the method taken without a call it reads, a row of `sys_properties`, and in a script
    // that names that table a record write it ties to none.
    const called = new Set(writes.filter((write) => write.what.endsWith("()")).map((write) => write.offset));
    for (const { offset, what } of writes) {
      const isTaken = what === "setProperty" || (untypedPropertyMethods.has(what) && namesClass("GlideProperties"));
      if (isTaken && !called.has(offset)) unseenProperty(offset, what, "taken");
    }
    const namesProperties = (text: string): boolean => /(?<![a-z0-9_])sys_properties(?![a-z0-9_])/i.test(text);
    if (untiedWrites.length > 0 && ([...texts, ...Object.values(options.files ?? {})].some(namesProperties) || maySpell("sys_properties")))
      for (const { offset, what } of untiedWrites) unseenProperty(offset, what, "table");
    const listed = new Set([...hits.values()].filter((h) => NEVER_RULES.has(h.rule)).map((h) => source.positionAt(h.offset).line));
    for (const { offset, what, unseen } of unseenWrites) {
      if (listed.has(source.positionAt(offset).line)) continue;
      coarse(offset, POLICY_PROPERTY_RULE, what, neverUnseenPropertyEffect(unseen));
      const found = hits.get(`${offset}|${POLICY_PROPERTY_RULE}`);
      if (found) found.fix = unseen === "row" || unseen === "table" ? PROPERTY_ROW_FIX : PROPERTY_NAME_FIX;
    }
    // FIX-287: a record write of a table whose hierarchy the run does not know, or that the scan ties
    // to no table, in a script whose text or a --file holds a part of the MFA row's; where another
    // reason refuses the line already, that one stands.
    const part = heldPart();
    if (part !== undefined) {
      for (const w of hierarchyWrites) {
        const key = `${source.positionAt(w.offset).line}|${w.h.row.rule}`;
        if (lines.has(key)) continue;
        lines.add(key);
        hit(w.offset, w.h.row.rule, w.what, neverHierarchyEffect(w.ops, w.table, w.h, part), w.table);
      }
      for (const write of writes) {
        if (typedAt.has(write.offset) && !untypedAt.has(write.offset)) continue;
        for (const op of write.ops ?? [])
          for (const h of neverHierarchyUnknownHits(null, op, place))
            coarse(write.offset, h.row.rule, write.what, neverHierarchyEffect(write.ops!, null, h, part));
      }
    }
  }
  // A drop of a table and its extensions that the scan cannot show to be the customer's own: every
  // listed table may extend it (FIX-154).
  for (const drop of extensionDrops) for (const h of neverEveryTableHits()) hit(drop.offset, h.row.rule, drop.what, neverDropUnknownEffect(h));

  /** String literals joined by `+` (`'sys' + 'log'`), as one literal from the first one's start to the last one's end. */
  function joinedLiterals(): StringLiteral[] {
    const out: StringLiteral[] = [];
    for (let i = 0; i < strings.length; i++) {
      const first = strings[i]!;
      let value = first.value;
      let joined = false;
      while (i + 1 < strings.length && m[skip(strings[i]!.end)] === "+" && skip(skip(strings[i]!.end) + 1) === strings[i + 1]!.start) {
        i++;
        value += strings[i]!.value;
        joined = true;
      }
      if (joined) out.push({ start: first.start, end: strings[i]!.end, value });
    }
    return out;
  }

  /**
   * The first part of the MFA row's (FIX-287) that the script's code, strings, templates and joined
   * literals hold, but the literals that can only be a table's name (a table's name is none of its
   * fields; review round 2), or a --file holds whole (review round 1); in any case, a word of the code
   * split where camel case joins words: read once, after the scan's pass.
   */
  function heldPart(): string | undefined {
    if (held === undefined) {
      const names = tableNameLiterals();
      const index = new Map(strings.map((s, i) => [s.start, i]));
      // Literals joined by `+` count unless each is a table's name.
      const named = (lit: StringLiteral): boolean => {
        const first = index.get(lit.start);
        if (first === undefined) return false;
        for (let i = first; i < strings.length && strings[i]!.end <= lit.end; i++) if (!names.has(strings[i]!.start)) return false;
        return true;
      };
      held =
        neverExtensionPartInScript(
          [m],
          [
            ...strings.filter((s) => !names.has(s.start)).map((s) => s.value),
            ...templates.filter((t) => !names.has(t.start)).flatMap((t) => t.quasis),
            ...joinedLiterals()
              .filter((lit) => !named(lit))
              .map((lit) => lit.value),
            ...Object.values(options.files ?? {}),
          ],
          place,
        ) ?? null;
    }
    return held ?? undefined;
  }

  /**
   * The starts of the string literals and templates without a value that can only be a table's
   * name (FIX-287 review round 2): the literal spelling of the first argument of `new` of a platform
   * class whose constructor takes a table (GlideRecord, GlideRecordSecure, GlideAggregate,
   * GlideQuery, GlideMultipleUpdate, GlideMultipleDelete, TableUtils), where the script only
   * constructs that class, and of the wrapper's own `A4S.table(…)` and `A4S.count(…)`. A script's own
   * or an unknown class's argument, and a bare call named `table` or `count`, are none.
   */
  function tableNameLiterals(): ReadonlySet<number> {
    if (nameLiterals) return nameLiterals;
    const out = new Set<number>();
    const argumentAt = (paren: number): void => {
      if (m[paren] === "(") for (const start of literalSpelling(skip(paren + 1))) out.add(start);
    };
    for (const match of m.matchAll(NEW_AT)) {
      const names: string[] = [];
      let at = match.index + match[0].length;
      for (let steps = 0; steps < MAX_CHAIN; steps++) {
        const word = wordAt(at);
        if (word === undefined) break;
        names.push(decodeEscapes(word));
        at = skip(at + word.length);
        if (m[at] !== ".") break;
        at = skip(at + 1);
      }
      const name = stripGlobal(names.join("."));
      if (NAMED_TABLE_CLASSES.has(name) && onlyConstructed(name)) argumentAt(at);
    }
    if (!helperUses().handedOut)
      for (const match of m.matchAll(A4S_TABLE_NAMING)) if (onlyConstructed(A4S_NAMING_CLASS[match[1]!]!)) argumentAt(match.index + match[0].length - 1);
    return (nameLiterals = out);
  }

  /**
   * Whether the script only constructs the platform class `name` (`new X(…)`, `new global.X(…)`): it
   * does not declare, write, hand on or name it otherwise, in its code, a string or a --file, nor
   * write the global object by a key it may not read (FIX-287 review round 2).
   */
  function onlyConstructed(name: string): boolean {
    let only = constructedOnly.get(name);
    if (only === undefined) constructedOnly.set(name, (only = readOnlyConstructed(name)));
    return only;
  }

  function readOnlyConstructed(name: string): boolean {
    // A name spelled with an escape (`Glide\u0052ecord`) is none the search below reads.
    if (declared.has(name) || globalKeyed() || m.includes("\\u")) return false;
    const word = new RegExp(`(?<![\\w$])${name}(?![\\w$])`, "g");
    const texts = [...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings(), ...Object.values(options.files ?? {})];
    if (texts.some((text) => text.search(word) >= 0)) return false;
    for (const match of m.matchAll(word)) {
      const before = m.slice(Math.max(0, match.index - 32), match.index);
      if (!/(?<![\w$.])new\s+(?:global\s*\.\s*)?$/.test(before) || !/^\s*\(/.test(m.slice(match.index + name.length, match.index + name.length + 16)))
        return false;
    }
    return true;
  }

  /**
   * Whether the script may write the global object by a key the scan may not read (FIX-287 review
   * round 2): a bracket written on anything but a variable that only ever holds a record
   * (`this[k] = …`, `g[k] = …` where `g` may hold the global object, a parameter's), or `this`,
   * `global` or `globalThis` given first to `assign`, `defineProperty`, `defineProperties` or `set`.
   * Read once.
   */
  function globalKeyed(): boolean {
    if (keyedGlobal !== undefined) return keyedGlobal;
    if (GLOBAL_WRITERS.test(m)) return (keyedGlobal = true);
    for (const match of m.matchAll(BRACKET_WRITE)) {
      let open = -1;
      for (let k = match.index - 1, depth = 0; k >= 0 && match.index - k <= MAX_OPERAND; k--) {
        if (m[k] === "]") depth++;
        else if (m[k] === "[" && depth-- === 0) {
          open = k;
          break;
        }
      }
      const name = open < 0 ? undefined : receiverBefore(open);
      const holds = name === undefined || name.includes(".") ? undefined : variables.get(name);
      if (!holds || ![...holds.values()].every((r) => r.name !== undefined && (RECORD_CLASSES.has(r.name) || WRITABLE_CLASSES.has(r.name))))
        return (keyedGlobal = true);
    }
    return (keyedGlobal = false);
  }

  /**
   * The starts of the literals the table argument at `k` spells a table's name with (FIX-287 review
   * round 2): its string literals and templates without a value, joined by `+`, the branches of
   * `?:`, `||`, `&&` and `??`, and parentheses, where the argument is that up to its end. None of a
   * literal that a member, a key, a call or a tag goes on with, of a choice's test, or of the text of
   * an assignment, a sequence, a call, an object or another value; none at all where the argument
   * assigns, which takes what follows into its value.
   */
  function literalSpelling(k: number): number[] {
    let broken = false;
    const operand = (at: number, into: number[], depth: number): number => {
      const template = templateAt.get(at);
      const literal = stringAt.get(at) ?? (template?.holes.length === 0 ? template : undefined);
      if (literal) {
        const after = m[skip(literal.end)];
        if (after === undefined || !".[(`".includes(after)) {
          into.push(literal.start);
          return literal.end;
        }
      } else if (m[at] === "(" && depth < MAX_SPELL_DEPTH) {
        const inner: number[] = [];
        const close = skip(expression(skip(at + 1), inner, depth + 1));
        if (m[close] === ")") {
          into.push(...inner);
          return close + 1;
        }
      }
      const end = operandEnd(at);
      if (ASSIGNS.test(m.slice(at, end))) broken = true;
      return end;
    };
    const sum = (at: number, into: number[], depth: number): number => {
      for (let from = at; ;) {
        const end = operand(from, into, depth);
        const next = skip(end);
        if (m[next] !== "+" || m[next + 1] === "+" || m[next + 1] === "=" || next <= from) return end;
        from = skip(next + 1);
      }
    };
    const logical = (at: number, into: number[], depth: number): number => {
      for (let from = at; ;) {
        const end = sum(from, into, depth);
        const next = skip(end);
        const pair = m.slice(next, next + 2);
        if ((pair !== "||" && pair !== "&&" && pair !== "??") || m[next + 2] === "=" || next <= from) return end;
        from = skip(next + 2);
      }
    };
    const expression = (at: number, into: number[], depth: number): number => {
      const test: number[] = [];
      const end = logical(at, test, depth);
      const next = skip(end);
      if (m[next] !== "?" || m[next + 1] === "?" || m[next + 1] === ".") {
        into.push(...test);
        return end;
      }
      // A choice's test is no name, its branches are.
      if (depth >= MAX_SPELL_DEPTH) broken = true;
      const colon = skip(expression(skip(next + 1), into, depth + 1));
      if (m[colon] !== ":" || broken) {
        broken = true;
        return colon;
      }
      return expression(skip(colon + 1), into, depth + 1);
    };
    const out: number[] = [];
    const end = skip(expression(k, out, 0));
    return !broken && (m[end] === "," || m[end] === ")") ? out : [];
  }

  /**
   * `chars`, each a character of the text at the offset `at` gives (in order), as spaces where they
   * stand within a literal that can only be a table's name (FIX-287 review round 2).
   */
  function blankTableNames(chars: readonly string[], at: (index: number) => number): string[] {
    const spans = [...tableNameLiterals()]
      .map((start) => [start, (stringAt.get(start) ?? templateAt.get(start))?.end ?? start] as const)
      .sort((a, b) => a[0] - b[0]);
    let span = 0;
    return chars.map((c, i) => {
      const offset = at(i);
      while (span < spans.length && spans[span]![1] <= offset) span++;
      return span < spans.length && spans[span]![0] <= offset ? " " : c;
    });
  }

  /** The values of string literals joined by `+` (`'sys_' + 'audit'`), wherever they stand. */
  function joinedStrings(): string[] {
    const out: string[] = [];
    for (let i = 0; i < strings.length; i++) {
      let value = strings[i]!.value;
      let joined = false;
      while (i + 1 < strings.length && m[skip(strings[i]!.end)] === "+" && skip(skip(strings[i]!.end) + 1) === strings[i + 1]!.start) {
        i++;
        value += strings[i]!.value;
        joined = true;
      }
      if (joined) out.push(value);
    }
    return out;
  }

  /** The `(` of the call whose argument list holds offset `k` at its own level, if any within {@link MAX_ARGUMENTS_SCAN} characters. */
  const openParen = (k: number): number | undefined => {
    let depth = 0;
    for (let j = k; j >= 0 && j > k - MAX_ARGUMENTS_SCAN; j--) {
      const c = m[j];
      if (c === ")" || c === "]" || c === "}") depth++;
      else if (c === "(" || c === "[" || c === "{") {
        if (depth === 0) return c === "(" ? j : undefined;
        depth--;
      }
    }
    return undefined;
  };
  /** Whether the script uses the global `root` only to call its methods or to construct it: it does not change, replace or pass it. */
  const onlyCalled = new Map<string, boolean>();
  const usedOnlyToCall = (root: string): boolean => {
    let only = onlyCalled.get(root);
    if (only !== undefined) return only;
    only = true;
    for (const match of m.matchAll(new RegExp(`(?<![\\w$])${root}(?![\\w$])`, "g"))) {
      const before = back(match.index - 1);
      if (m[before] === "." && !/(?<![\w$])global\s*$/.test(m.slice(Math.max(0, before - 16), before))) continue;
      const rest = m.slice(match.index + root.length, match.index + root.length + 160);
      if (/^\s*\.\s*[A-Za-z_$][\w$]*\s*\(/.test(rest)) continue;
      if (/^\s*\(/.test(rest) && /(?<![\w$])new\s*$/.test(m.slice(Math.max(0, match.index - 16), match.index))) continue;
      only = false;
      break;
    }
    onlyCalled.set(root, only);
    return only;
  };

  /** An operator that writes what is on its left: `=`, `+=`, `||=` and the like, not `==`. */
  const WRITES = "(?:[-+*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)?=(?!=)";
  /**
   * A member read by a key the scan cannot read (`o[k]`, `o['__define' + 'Getter__']`): it may be
   * `__defineGetter__`, which every object has, `constructor` or a global. A number, or one string
   * literal that names none of them, is read.
   */
  const memberByUnreadKey = (): boolean => {
    for (const match of m.matchAll(/\[/g)) {
      const before = back(match.index - 1);
      const c = m[before];
      if (c === undefined || !/[\w$)\]'"`]/.test(c)) continue;
      let word = before;
      while (word > 0 && /[\w$]/.test(m[word - 1]!)) word--;
      // `return [a]`: an array, not a member.
      if (/[\w$]/.test(c) && REGEX_KEYWORDS.has(m.slice(word, before + 1))) continue;
      READ_KEY.lastIndex = match.index + 1;
      const key = READ_KEY.exec(m);
      if (!key) return true;
      if (key[1] !== undefined && reachesDefiner(stringAt.get(skip(match.index + 1))?.value)) return true;
    }
    return false;
  };
  /**
   * Members written or defined by a name the scan cannot read, or reached in a way it does not
   * follow: `o[k] = …`, an object key that is a string or computed (`{ 'm': f }`, `{ [k]: f }`),
   * `Object.defineProperty` and the like, `Reflect`, `.constructor`, `Object` as a value, a member
   * read by a key the scan cannot read, `with`, `Proxy`, code it does not read (`eval`, `Packages`).
   */
  const anyMemberWritten =
    new RegExp(
      `\\]\\s*${WRITES}|\\]\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*[\\w$.\\s]*\\[|[{,]\\s*(?:['"\`][^'"\`\\n]*['"\`]|\\[[^\\]\\n]*\\])\\s*[:(]|` +
        `(?<![\\w$])(?:defineProperty|defineProperties|setPrototypeOf|__defineGetter__|__defineSetter__|__proto__|assign|fromEntries|` +
        `Reflect|constructor|getOwnPropertyDescriptors?|__lookupGetter__|__lookupSetter__|` +
        `eval|Function|Proxy|GlideEvaluator|GlideScopedEvaluator|${[...JAVA_ROOTS].join("|")})(?![\\w$])|` +
        `(?<![\\w$])Object(?![\\w$])(?!\\s*(?:\\.\\s*[A-Za-z_$]|\\())|Object\\s*\\.\\s*create(?![\\w$])|` +
        `\\.\\s*prototype\\s*${WRITES}|(?<![\\w$])with\\s*\\(`,
    ).test(m) || memberByUnreadKey();
  /**
   * Whether the script writes or defines a member named `name` on any object (`gr.getValue = …`, an
   * object key, method or class member of that name), so a getter of that name may give anything.
   */
  const writtenMembers = new Map<string, boolean>();
  const memberWrittenNamed = (name: string): boolean => {
    let written = writtenMembers.get(name);
    if (written === undefined) {
      written =
        anyMemberWritten ||
        new RegExp(
          `\\.\\s*${name}\\s*(?:${WRITES}|\\+\\+|--)|(?:\\+\\+|--)\\s*[\\w$.\\s]*\\.\\s*${name}(?![\\w$])|` +
            `(?:^|[{,;}\\n])\\s*(?:(?:get|set|async|static)\\s+)?${name}\\s*[:(]`,
        ).test(m);
      writtenMembers.set(name, written);
    }
    return written;
  };

  /**
   * A literal that is a whole argument of a query call, of a string test, of a getter of a record
   * (`si.getValue('script')`, which gives field data, while the script writes no member of that
   * name) or of a call the script makes only of a global (`gs.info`): no text can join it.
   */
  const alone = (s: { readonly start: number; readonly end: number }): boolean => {
    const before = back(s.start - 1);
    const after = m[skip(s.end)];
    if ((m[before] !== "(" && m[before] !== ",") || (after !== ")" && after !== ",")) return false;
    const paren = m[before] === "(" ? before : openParen(before - 1);
    const name = paren === undefined ? undefined : receiverBefore(paren);
    if (name === undefined) return false;
    const dot = name.lastIndexOf(".");
    const method = name.slice(dot + 1);
    if (dot !== -1 && (QUERY_METHODS.has(method) || STRING_TESTS.has(method))) return true;
    const receivers = dot === -1 ? [] : receiversOf(name.slice(0, dot));
    if (
      RECORD_GETTERS.has(method) &&
      !memberWrittenNamed(method) &&
      receivers.length > 0 &&
      receivers.every((r) => r.name !== undefined && GETTER_CLASSES.has(r.name))
    )
      return true;
    const global = stripGlobal(name);
    return ALONE_CALLS.has(global) && usedOnlyToCall(global.split(".")[0]!);
  };

  // On a `--raw` run, a member by a name the scan cannot spell is each switch method (FIX-112),
  // unless it is only printed: a whole argument of a `gs` log call (`gs.info(row[k])`), in a script
  // that uses `gs` only to call its methods, is data.
  const printedMember = (offset: number): boolean => {
    const brackets = bracketsOf.get(offset);
    if (brackets === undefined) return false;
    const { head, capped } = operandStart(brackets[0]);
    const before = back(head - 1);
    const after = m[skip(brackets[1] + 1)];
    if (capped || (m[before] !== "(" && m[before] !== ",") || (after !== ")" && after !== ",")) return false;
    const paren = m[before] === "(" ? before : openParen(before - 1);
    const name = paren === undefined ? undefined : receiverBefore(paren);
    const global = name === undefined ? undefined : stripGlobal(name);
    return global !== undefined && global.startsWith("gs.") && ALONE_CALLS.has(global) && onlyCalledIn(source.text, "gs");
  };
  for (const offset of rawSwitches.length > 0 ? unspelledMembers : []) {
    if (printedMember(offset)) continue;
    for (const h of rawSwitches)
      hit(
        offset,
        h.row.rule,
        "a member the scan cannot name",
        neverCallEffect(h, "by a name the scan cannot spell, on a --raw run, which has no wrapper to refuse it"),
      );
  }

  // A `javascript:` value (B-018). The scan follows no variable and no `+`, so a string literal
  // is judged as a part with text the scan cannot see before and after it: each of its scripts
  // must pass as rules/query-script.ts judges a string it cannot follow, its last script must end
  // inside it, and it must not carry MIN_KEYWORD_PART or more characters of `javascript:` at an
  // edge or as a whole piece (`'x=javasc' + 'ript:…'`). Only a whole argument of a query call, a
  // string test, a record's getter or a `gs` log call is judged alone. A `javascript:` anywhere
  // else in the text (a template, a regular expression, a comment, an E4X literal, a literal the
  // scan misread) does not pass. The never list judges the scripts of the values of a literal that
  // does not pass whole, read as the whole string whose role and operator it cannot tell, as code
  // of the script (FIX-113, query-body.ts).
  // Made where a value's script is judged first: a script with no `javascript:` reads nothing more.
  let judge: QueryBodyJudge | undefined;
  const bodyJudge = (): QueryBodyJudge => {
    if (judge) return judge;
    const keywordSpans = [
      ...strings.filter((s) => hasKeyword(s.value)).map((s) => ({ start: s.start, end: s.end, texts: [s.value] })),
      ...templates.filter((t) => t.quasis.some(hasKeyword)).map((t) => ({ start: t.start, end: t.end, texts: t.quasis })),
      ...regexes.filter((r) => hasKeyword(r.pattern)).map((r) => ({ start: r.start, end: r.end, texts: [r.pattern] })),
    ];
    // FIX-208: the first string literal that holds a line continuation, which the engine may keep as a line break.
    const continued = strings.find((s) => holdsLineContinuation(source.text.slice(s.start, s.end)));
    return (judge = queryBodyJudge({
      rules: { values: queryScriptRule, growth: queryGrowthRule },
      script: aroundText(source.text, keywordSpans),
      words: textWords(source.text),
      ...(continued ? { continued: source.positionAt(continued.start).line } : {}),
      ...(options.files ? { files: options.files } : {}),
      ...(options.frame ? { frame: true } : {}),
      ...(options.knowledge ? { knowledge: options.knowledge } : {}),
      ...(options.raw ? { raw: true } : {}),
      ...(options.rollback ? { rollback: true } : {}),
      ...(options.unread ? { unread: options.unread } : {}),
      confidence: "medium",
      // What the script lets the scan trust (FIX-110), which a value's script trusts no further.
      trust: trustOfScan,
    }));
  };
  const bodyFindings = new Map<string, Finding>();
  /** One finding of a rule on a line, a write's once for each table (query-body.ts `bodyFindingKey`). */
  const keepBody = (finding: Finding): void => {
    const key = bodyFindingKey(finding);
    if (!bodyFindings.has(key)) bodyFindings.set(key, finding);
  };
  for (const s of strings) {
    const own = stringScriptProblem(s.value);
    const edge = own ? undefined : sequenceProblem([{ hole: "any" }, { text: s.value }, { hole: "any" }], "either", { boundaries: true });
    const problem = own ?? (edge && !alone(s) ? edge : undefined);
    if (problem) {
      const shown = problem.text !== undefined ? problem.text : `javascript:${problem.script}`;
      const why = own ? problem.problem : `the scan cannot see the text around a string in a script that does not parse, and ${problem.problem}`;
      hit(s.start, QUERY_SCRIPT_RULE, `A string with \`${shownScript(shown)}\``, `${why}; if it reaches a query, ${QUERY_SCRIPT_WHY}`);
    }
    if (own) {
      const { line, column } = source.positionAt(s.start);
      for (const finding of bodyJudge().judge(queryBodies(s.value, "either"), { line, column, snippet: source.snippet(line, column) })) keepBody(finding);
    }
  }
  // FIX-156 (ruling A): a javascript: the script spells through the engine's decoders on literals
  // (`String.fromCharCode(106, 97, …)`, `unescape('%6A…')`) is judged as a string of it.
  const decodedAt = decodedCalls();
  const decodedList = [...decodedAt.values()].sort((x, y) => x.start - y.start);
  const stringEndingAt = new Map(strings.map((s) => [s.end, s]));
  const decodedEndingAt = new Map([...decodedAt.values()].map((d) => [d.end, d]));
  for (const d of decodedAt.values()) {
    // With the literals and decoded texts `+` joins it to, before and after.
    let [start, value, end] = [d.start, d.value, d.end];
    for (let plus = back(start - 1); m[plus] === "+" && m[plus - 1] !== "+"; plus = back(start - 1)) {
      const before = stringEndingAt.get(back(plus - 1) + 1) ?? decodedEndingAt.get(back(plus - 1) + 1);
      if (!before) break;
      [start, value] = [before.start, before.value + value];
    }
    for (let plus = skip(end); m[plus] === "+" && m[plus + 1] !== "+" && m[plus + 1] !== "="; plus = skip(end)) {
      const after = stringAt.get(skip(plus + 1)) ?? decodedAt.get(skip(plus + 1));
      if (!after) break;
      [value, end] = [value + after.value, after.end];
    }
    const own = hasKeyword(value) ? stringScriptProblem(value) : undefined;
    if (!own) continue;
    hit(
      start,
      QUERY_SCRIPT_RULE,
      `A decoded string with \`${shownScript(own.text !== undefined ? own.text : `javascript:${own.script}`)}\``,
      `${own.problem}; if it reaches a query, ${QUERY_SCRIPT_WHY}`,
    );
    const { line, column } = source.positionAt(start);
    for (const finding of bodyJudge().judge(queryBodies(value, "either"), { line, column, snippet: source.snippet(line, column) })) keepBody(finding);
  }
  /** The script spells javascript: in a literal, a template's part, a pattern, joined literals or a decoder's call on literals. */
  const scanKeyword =
    strings.some((s) => hasKeyword(s.value)) ||
    templates.some((t) => t.quasis.some(hasKeyword)) ||
    regexes.some((r) => hasKeyword(r.pattern)) ||
    joinedStrings().some(hasKeyword) ||
    [...decodedAt.values()].some((d) => hasKeyword(d.value));

  /**
   * The calls the fold works out (text-fold.ts), read in the forms the walk reads (FIX-156 review
   * round 2): a function of `FOLDED_FUNCTIONS` named directly, by a literal computed name, through
   * the global object or through a variable every write of which names it, called directly, through
   * `call`, or through `apply` with a list literal; and a string method of `STRING_METHODS` on a
   * known text: a literal, a template with no `${…}`, such a call, any of them in parentheses, or a
   * variable every write of which is the same such text. Their arguments are literals (a pattern
   * with no quantifier), a sign before a number, a spread list literal, such texts, and a variable
   * every write of which is one. By the expression's start: its end, its text, and whether the
   * scan takes that text as known (`kept`): the functions are the engine's and the platform's, not
   * read through the global object, and the script declares and writes none of their names and has
   * no `with`. Otherwise only a text that holds javascript: counts as known.
   */
  /**
   * `splitJoin`: a known text's `split` then `join` too (FIX-156 review round 13's finding 3), for step 6's reading
   * only, as the walk's reader folds it.
   */
  function decodedCalls(splitJoin = false): Map<number, Decoded> {
    const out = new Map<number, Decoded>();
    const memo = new Map<number, Decoded | null>();
    const budget = foldBudget();
    const stringEnds = new Map(strings.map((s) => [s.end, s]));
    const templateEnds = new Map(templates.filter((t) => t.holes.length === 0).map((t) => [t.end, t]));
    /** The last name of a member chain whose last character is at `end` (`a.b`, `a?.b`, `a['b']`), and the last character of its object; -1: none. */
    const segmentAt = (end: number): { name: string; start: number; object: number } | undefined => {
      if (m[end] === "]") {
        const bracket = matchingOpen(end);
        const key = bracket < 0 ? undefined : stringAt.get(skip(bracket + 1));
        if (key === undefined || skip(key.end) !== end) return undefined;
        let object = back(bracket - 1);
        if (m[object] === "." && m[object - 1] === "?") object = back(object - 2);
        return { name: key.value, start: bracket, object };
      }
      let start = end + 1;
      while (start > 0 && isWordChar(m[start - 1]!)) start--;
      if (start > end || /\d/.test(m[start]!)) return undefined;
      const dot = back(start - 1);
      const member = m[dot] === "." && m[dot - 1] !== ".";
      return { name: decodeEscapes(m.slice(start, end + 1)), start, object: member ? back(dot - (m[dot - 1] === "?" ? 2 : 1)) : -1 };
    };
    /** The names of the member chain whose last character is at `end`, and where it starts. */
    const chainAt = (end: number): { names: string[]; start: number } | undefined => {
      const names: string[] = [];
      for (let k = end, i = 0; i < MAX_CHAIN; i++) {
        const segment = segmentAt(k);
        if (segment === undefined) return undefined;
        names.unshift(segment.name);
        if (segment.object < 0) return { names, start: segment.start };
        k = segment.object;
      }
      return undefined;
    };
    /** The names a chain reads, through a variable every write of which is the same chain (an alias). */
    const resolve = (names: readonly string[], depth: number): string[] | undefined => {
      const head = names[0]!;
      if (!declared.has(head)) return [...names];
      const alias = aliasOf(head, depth);
      return alias === undefined ? undefined : [...alias, ...names.slice(1)];
    };
    const aliases = new Map<string, string[] | null>();
    const aliasOf = (name: string, depth: number): string[] | undefined => {
      const cached = aliases.get(name);
      if (cached !== undefined) return cached ?? undefined;
      aliases.set(name, null);
      const sites = assignedAt.get(name);
      let alias: string[] | undefined;
      if (sites && !writtenOtherwise.has(name) && depth <= MAX_SPELL_DEPTH) {
        for (const at of sites) {
          const chain = chainAt(back(assignedEnd(at) - 1));
          const written = chain && chain.start === skip(at) ? resolve(chain.names, depth + 1) : undefined;
          if (written === undefined || (alias !== undefined && alias.join(".") !== written.join("."))) {
            alias = undefined;
            break;
          }
          alias = written;
        }
      }
      aliases.set(name, alias ?? null);
      return alias;
    };
    /** The known text of the expression whose last character is at `end`. */
    const textEndingAt = (end: number, depth: number): Decoded | undefined => {
      if (depth > MAX_SPELL_DEPTH || end < 0) return undefined;
      const s = stringEnds.get(end + 1);
      if (s) return { start: s.start, end: s.end, value: s.value, kept: true, exact: true };
      const t = templateEnds.get(end + 1);
      if (t) return { start: t.start, end: t.end, value: t.quasis[0] ?? "", kept: true, exact: true };
      if (m[end] === ")") {
        const open = matchingOpen(end);
        if (open < 0) return undefined;
        const called = foldAt(open, depth + 1);
        if (called && called.end === end + 1) return called;
        const inner = textEndingAt(back(end - 1), depth + 1);
        return inner && inner.start === skip(open + 1) ? { ...inner, start: open, end: end + 1 } : undefined;
      }
      if (!isWordChar(m[end] ?? " ")) return undefined;
      let start = end + 1;
      while (start > 0 && isWordChar(m[start - 1]!)) start--;
      if (/\d/.test(m[start]!) || m[back(start - 1)] === ".") return undefined;
      const written = variableText(m.slice(start, end + 1), depth + 1);
      return written && { start, end: end + 1, value: written.value, kept: written.kept && !hasWith, exact: written.exact };
    };
    /** The one text every write of a variable gives. */
    const variableTexts = new Map<string, { value: string; kept: boolean; exact: boolean } | null>();
    const variableText = (name: string, depth: number): { value: string; kept: boolean; exact: boolean } | undefined => {
      const cached = variableTexts.get(name);
      if (cached !== undefined) return cached ?? undefined;
      variableTexts.set(name, null);
      const sites = assignedAt.get(name);
      let value: string | undefined;
      let kept = true;
      let exact = true;
      if (sites && !writtenOtherwise.has(name) && depth <= MAX_SPELL_DEPTH) {
        for (const at of sites) {
          const text = textEndingAt(back(assignedEnd(at) - 1), depth + 1);
          if (!text || text.start !== skip(at) || (value !== undefined && value !== text.value)) {
            value = undefined;
            break;
          }
          value = text.value;
          kept &&= text.kept;
          exact &&= text.exact;
        }
      }
      const result = value === undefined ? undefined : { value, kept, exact };
      variableTexts.set(name, result ?? null);
      return result;
    };
    /** A number the fold reads: a numeric literal, with a sign, or a variable every write of which is one. */
    const numberAt = (a: number, b: number, depth: number): number | undefined => {
      const text = m.slice(a, b);
      const sign = text[0] === "-" || text[0] === "+" ? text[0] : "";
      const body = text.slice(sign.length).trim();
      if (NUMERIC_LITERAL.test(body)) return (sign === "-" ? -1 : 1) * numericValue(body);
      if (sign !== "" || !/^[A-Za-z_$][\w$]*$/.test(body) || depth > MAX_SPELL_DEPTH || hasWith) return undefined;
      const cached = variableNumbers.get(body);
      if (cached !== undefined) return cached ?? undefined;
      variableNumbers.set(body, null);
      const sites = assignedAt.get(body);
      let value: number | undefined;
      for (const at of sites && !writtenOtherwise.has(body) ? sites : []) {
        const written = numberAt(skip(at), back(assignedEnd(at) - 1) + 1, depth + 1);
        if (written === undefined || (value !== undefined && !Object.is(value, written))) {
          value = undefined;
          break;
        }
        value = written;
      }
      variableNumbers.set(body, value ?? null);
      return value;
    };
    const variableNumbers = new Map<string, number | null>();
    /** The arguments the fold reads, in `ranges`, and whether each is kept. */
    const argumentsAt = (ranges: ReadonlyArray<[number, number]>, depth: number): { values: FoldArgument[]; kept: boolean; exact: boolean } | undefined => {
      const values: FoldArgument[] = [];
      let kept = true;
      let exact = true;
      for (const [x, y] of ranges) {
        const a = skip(x);
        let b = y;
        while (b > a && isSpace(m[b - 1])) b--;
        if (a >= b || depth > MAX_SPELL_DEPTH) return undefined;
        if (m.startsWith("...", a)) {
          const list = skip(a + 3);
          const inner = m[list] === "[" && closeOf[list] === b - 1 ? argumentsAt(argumentRanges(list, b - 1), depth + 1) : undefined;
          if (inner === undefined) return undefined;
          values.push(...inner.values);
          kept &&= inner.kept;
          exact &&= inner.exact;
          continue;
        }
        const regex = regexAt.get(a);
        if (regex) {
          let flags = regex.end;
          while (isWordChar(m[flags] ?? " ")) flags++;
          if (flags !== b || !FOLDED_PATTERN.test(regex.pattern)) return undefined;
          try {
            values.push(new RegExp(regex.pattern, m.slice(regex.end, flags)));
          } catch {
            return undefined;
          }
          continue;
        }
        const number = numberAt(a, b, depth + 1);
        if (number !== undefined) {
          values.push(number);
          continue;
        }
        const text = textEndingAt(b - 1, depth + 1);
        if (!text || text.start !== a) return undefined;
        values.push(text.value);
        kept &&= text.kept;
        exact &&= text.exact;
      }
      return { values, kept, exact };
    };
    /** The fold of the call whose `(` is at `open`. */
    const foldAt = (open: number, depth: number): Decoded | undefined => {
      const cached = memo.get(open);
      if (cached !== undefined) return cached ?? undefined;
      memo.set(open, null);
      const folded = foldCallAt(open, depth);
      memo.set(open, folded ?? null);
      return folded;
    };
    const foldCallAt = (open: number, depth: number): Decoded | undefined => {
      const close = closeOf[open] ?? -1;
      if (close < 0 || depth > MAX_SPELL_DEPTH) return undefined;
      let end = back(open - 1);
      if (m[end] === "." && m[end - 1] === "?") end = back(end - 2);
      const segment = segmentAt(end);
      if (segment === undefined) return undefined;
      if (splitJoin && segment.object >= 0 && segment.name === "join" && m[segment.object] === ")") {
        const inner = matchingOpen(segment.object);
        let innerEnd = inner < 0 ? -1 : back(inner - 1);
        if (innerEnd >= 0 && m[innerEnd] === "." && m[innerEnd - 1] === "?") innerEnd = back(innerEnd - 2);
        const split = innerEnd < 0 ? undefined : segmentAt(innerEnd);
        if (split !== undefined && split.object >= 0 && split.name === "split") {
          const receiver = textEndingAt(split.object, depth + 1);
          const splitArgs = receiver && argumentsAt(argumentRanges(inner, segment.object), depth + 1);
          const joinArgs = splitArgs && argumentsAt(argumentRanges(open, close), depth + 1);
          const folded = receiver && splitArgs && joinArgs ? foldSplitJoin(receiver.value, splitArgs.values, joinArgs.values, budget) : undefined;
          if (receiver && splitArgs && joinArgs && folded) {
            return {
              start: receiver.start,
              end: close + 1,
              value: folded.text,
              kept: receiver.kept && splitArgs.kept && joinArgs.kept && !memberWrittenNamed("split") && !memberWrittenNamed("join"),
              exact: folded.exact && receiver.exact && splitArgs.exact && joinArgs.exact,
            };
          }
        }
      }
      if (segment.object >= 0 && STRING_METHODS.has(segment.name)) {
        const receiver = textEndingAt(segment.object, depth + 1);
        const args = receiver && argumentsAt(argumentRanges(open, close), depth + 1);
        const folded = receiver && args ? foldStringMethod(receiver.value, segment.name, args.values, budget) : undefined;
        if (!receiver || !args || folded === undefined) return undefined;
        return {
          start: receiver.start,
          end: close + 1,
          value: folded.text,
          kept: receiver.kept && args.kept && !memberWrittenNamed(segment.name),
          exact: folded.exact && receiver.exact && args.exact,
        };
      }
      const via = segment.object >= 0 && (segment.name === "call" || segment.name === "apply") ? segment.name : undefined;
      const chain = chainAt(via !== undefined ? segment.object : end);
      const names = chain && resolve(chain.names, depth + 1);
      const fn = names ? foldedFunction(names) : undefined;
      if (!chain || !fn) return undefined;
      const ranges = argumentRanges(open, close);
      let args: ReadonlyArray<[number, number]> = ranges;
      if (via !== undefined) {
        if (via === "call") args = ranges.slice(1);
        else if (ranges.length > 2) return undefined;
        else if (ranges.length < 2) args = [];
        else {
          const list = skip(ranges[1]![0]);
          let b = ranges[1]![1];
          while (b > list && isSpace(m[b - 1])) b--;
          if (m[list] !== "[" || closeOf[list] !== b - 1) return undefined;
          args = argumentRanges(list, b - 1);
        }
      }
      const values = argumentsAt(args, depth + 1);
      const folded = values ? foldCall(fn.name, values.values, budget) : undefined;
      if (!values || folded === undefined) return undefined;
      const replaced = fn.name.split(".").some((part) => declared.has(part) || memberWrittenNamed(part)) || (via !== undefined && memberWrittenNamed(via));
      return {
        start: chain.start,
        end: close + 1,
        value: folded.text,
        kept: values.kept && !fn.throughGlobal && !hasWith && !replaced,
        exact: folded.exact && values.exact,
      };
    };
    for (let open = m.indexOf("("); open !== -1; open = m.indexOf("(", open + 1)) {
      const folded = foldAt(open, 0);
      if (!folded) continue;
      const known = out.get(folded.start);
      if (!known || known.end < folded.end) out.set(folded.start, folded);
    }
    return out;
  }
  // Known parts read in order across the text between them, as on the parsed path: the literals in
  // text order, with text the scan cannot see between them, which may be empty. A literal no text
  // can join is text the scan cannot see itself. Read twice, refused where either reading finds a
  // keyword (review round 5): the literals alone, as `main` reads them, and with the folds' texts in
  // place of the literals they read (ruling A), where a fold the language's specification does not
  // fix, or one of a function the script may replace, is text a part may hold.
  const across = (parts: ReadonlyArray<{ start: number; end: number; value: string; held?: true }>): boolean => {
    const gap: QueryPiece = { hole: "any" };
    const joinless = new Set<number>();
    for (let round = 0; round <= MAX_ACROSS_ROUNDS; round++) {
      const pieces: QueryPiece[] = [gap];
      parts.forEach((s, i) => pieces.push(joinless.has(i) ? gap : s.held ? { hole: "any", texts: [s.value] } : { text: s.value }, gap));
      const span = keywordAcross(pieces);
      if (!span) return false;
      const inSpan = parts.map((_, i) => i).filter((i) => 1 + 2 * i >= span.from && 1 + 2 * i <= span.to && !joinless.has(i));
      const alones = round < MAX_ACROSS_ROUNDS ? inSpan.filter((i) => alone(parts[i]!)) : [];
      if (alones.length > 0) {
        for (const i of alones) joinless.add(i);
        continue;
      }
      hit(
        parts[inSpan[0] ?? 0]!.start,
        QUERY_SCRIPT_RULE,
        `Strings with \`${shownScript(partsShown(pieces.slice(span.from, span.to + 1)))}\``,
        "the scan cannot see the text between strings in a script that does not parse, and text built at run time between these parts, " +
          `even none, may complete javascript: with them; if it reaches a query, ${QUERY_SCRIPT_WHY}`,
      );
      return true;
    }
    return false;
  };
  if (![...hits.values()].some((h) => h.rule === QUERY_SCRIPT_RULE) && !across(strings) && decodedList.length > 0) {
    // The outermost folds, and the literals no fold reads.
    const folds: Decoded[] = [];
    for (const d of decodedList) if (folds.length === 0 || d.start >= folds[folds.length - 1]!.end) folds.push(d);
    let f = 0;
    const outside = strings.filter((s) => {
      while (f < folds.length && folds[f]!.end <= s.start) f++;
      return !(f < folds.length && folds[f]!.start <= s.start && s.end <= folds[f]!.end);
    });
    across([...outside, ...folds.map((d) => (d.kept && d.exact ? d : { ...d, held: true as const }))].sort((a, b) => a.start - b.start));
  }

  // A regular expression's pattern, which `.source` gives as a string, as the parsed path reads it,
  // and a template's literal parts (FIX-113): a part a `${…}` follows is open, as text built at run
  // time may go on with its last script. Each is also refused below as text the scan cannot read.
  for (const r of regexes) {
    if (!hasKeyword(r.pattern) || stringScriptProblem(r.pattern) === undefined) continue;
    const { line, column } = source.positionAt(r.start);
    for (const finding of bodyJudge().judge(queryBodies(r.pattern, "either"), { line, column, snippet: source.snippet(line, column) })) keepBody(finding);
  }
  for (const t of templates) {
    if (!t.quasis.some(hasKeyword)) continue;
    const { line, column } = source.positionAt(t.start);
    const site = { line, column, snippet: source.snippet(line, column) };
    t.quasis.forEach((quasi, i) => {
      for (const finding of bodyJudge().judge(queryBodies(quasi, "either", undefined, i < t.quasis.length - 1 ? "any" : undefined), site)) keepBody(finding);
    });
  }

  // FIX-156: a query's condition with text built at run time (B-018's runtime-query-script), as
  // the scan reads it: the parts of each argument of a call that adds a condition, of a catalogued
  // condition (`GlideFilter.checkRecord`, `new GlideFilter`), of `A4S.count` and
  // `GlideQuery.parse`. A literal, a number, a flag, a variable whose every write the scan reads,
  // a record's own sys_id, an allow-listed helper's date or user, a date object and the text that
  // `String` or `toString` gives of one of them are read; any other part may hold a `javascript:`
  // value (EXEC-QUERY-SCRIPT, which `--allow` unlocks off a protected profile). The known parts of
  // a value's script after such text are read by the never list, and a DYNAMIC term is a script
  // include's call (CALL-SCRIPT-INCLUDE).
  const UNKNOWN_PIECE: QueryPiece = { hole: "any", unknown: true };
  const SAFE_PIECE: QueryPiece = { hole: "any" };
  const isUnknownPiece = (piece: QueryPiece): boolean => "hole" in piece && piece.unknown === true;
  let scanned: ReturnType<typeof scanText> | undefined;
  const structureOf = (): ReturnType<typeof scanText> => (scanned ??= scanText(masked, decodeEscapes));
  // A text the masker or the scan may misread (an E4X literal, `<!--`, `-->`): no operator of it is read as one (review round 1).
  let misreadText: boolean | undefined;
  // A slash the masker may read otherwise than the engine (FIX-141) is such text too.
  const misread = (): boolean => (misreadText ??= masked.ambiguousSlash === true || isMisread(structureOf()));
  const RECORD_TYPES: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideAggregate"]);

  /** The parts of `from…to` at its own level, cut where `separator` gives a separator's length. */
  function splitTop(from: number, to: number, separator: (k: number) => number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    let start = from;
    for (let k = from; k < to; k++) {
      const literal = stringAt.get(k) ?? templateAt.get(k) ?? regexAt.get(k);
      if (literal) {
        k = literal.end - 1;
        continue;
      }
      if ("([{".includes(m[k]!) && closeOf[k]! > k) {
        k = Math.min(closeOf[k]!, to - 1);
        continue;
      }
      const length = separator(k);
      if (length > 0) {
        out.push([start, k]);
        start = k + length;
        k += length - 1;
      }
    }
    out.push([start, to]);
    return out;
  }

  /** Whether `from…to` holds, at its own level, an operator whose value is a number or a flag (not `+`, `=`, `=>`), and no regular expression or function. */
  function numericAt(from: number, to: number): boolean {
    if (misread()) return false;
    let numeric = false;
    let other = false;
    splitTop(from, to, (k) => {
      const c = m[k]!;
      const two = m.slice(k, k + 2);
      if (regexAt.has(k) || two === "=>" || (c === "=" && !"=!<>".includes(m[k - 1] ?? "") && m[k + 1] !== "=")) other = true;
      else if ("*/%<>&|^".includes(c) || two === "==" || two === "!=" || (c === "-" && m[k + 1] !== "-" && m[k - 1] !== "-")) numeric = true;
      else if (!isWordChar(m[k - 1] ?? " ") && m[back(k - 1)] !== "." && /^(?:in|instanceof)$/.test(wordAt(k) ?? "")) numeric = true;
      return 0;
    });
    // A regular expression at the start is masked as a literal of its own.
    return numeric && !other && !regexAt.has(from);
  }

  /** A variable that every write makes a record, while the script writes no record class (FIX-110's trust). */
  const recordVariable = (name: string): boolean => {
    const receivers = receiversOf(name);
    return (
      !writtenOtherwise.has(name) && receivers.length > 0 && receivers.every((r) => r.name !== undefined && RECORD_TYPES.has(r.name)) && trustOfScan().records
    );
  };
  /** A variable that every write makes a date, a time or a duration. */
  const dateVariable = (name: string): boolean => {
    const receivers = receiversOf(name);
    return (
      !hasWith &&
      !writtenOtherwise.has(name) &&
      receivers.length > 0 &&
      receivers.every((r) => r.name !== undefined && DATE_CLASSES.has(r.name) && !declared.has(r.name))
    );
  };
  /**
   * No record's sys_id is set by the script: no `sys_id` written, and every use of a setter's name
   * a direct call that sets no sys_id: `setValue` or `setDisplayValue` of another field named by a
   * literal, or `applyEncodedQuery` of a literal that names no `sys_id`; never `setNewGuidValue` or
   * `applyTemplate`, nor such a name as a string (a computed key, a name handed on), review rounds 1
   * and 2.
   */
  let idsKept: boolean | undefined;
  const sysIdsKept = (): boolean => {
    if (idsKept !== undefined) return idsKept;
    idsKept = !memberWrittenNamed("sys_id") && !strings.some((s) => SYS_ID_SETTER_NAMES.has(s.value));
    for (const match of idsKept ? m.matchAll(SYS_ID_SETTER) : []) {
      const name = match[1]!;
      const open = skip(match.index + name.length);
      const first = m[back(match.index - 1)] === "." && m[open] === "(" ? literalArg(skip(open + 1)) : undefined;
      const setsNone =
        name === "applyEncodedQuery"
          ? first !== undefined && !/sys_id/i.test(first)
          : (name === "setValue" || name === "setDisplayValue") && first !== undefined && first !== "sys_id";
      if (!setsNone) {
        idsKept = false;
        break;
      }
    }
    return idsKept;
  };

  /** Whether `from…to` is a call, its `(` at `paren`, whose arguments are each a literal or a number. */
  const literalCall = (paren: number, to: number): boolean =>
    closeOf[paren] === to - 1 &&
    argumentRanges(paren, to - 1).every(([x, y]) => {
      const at = skip(x);
      const literal = stringAt.get(at);
      if (literal) return skip(literal.end) >= y;
      return NUMERIC_LITERAL.test(m.slice(x, y).trim().replace(/^-\s*/, ""));
    });

  /**
   * Where the value written at `at` ends: a `;`, a `,` or a closing bracket at its own level, or a
   * line break that no operator goes on from.
   */
  function assignedEnd(at: number): number {
    for (let k = at; k < m.length; k++) {
      const literal = stringAt.get(k) ?? templateAt.get(k) ?? regexAt.get(k);
      if (literal) {
        k = literal.end - 1;
        continue;
      }
      const c = m[k]!;
      if ("([{".includes(c)) {
        if (closeOf[k]! < 0) return m.length;
        k = closeOf[k]!;
        continue;
      }
      if (c === ";" || c === "," || ")]}".includes(c)) return k;
      if (c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029") {
        const next = m[skip(k)];
        const last = m[back(k - 1)];
        if (next === undefined || (!"+-*/%.?:|&^=<>,([`".includes(next) && !"+-*/%.?:|&^=<>,([{!~".includes(last ?? ""))) return k;
      }
    }
    return m.length;
  }

  /**
   * Step 4: the chains of operands a binary `+` joins, at each level of brackets and in each `${…}`
   * of a template, each chain's operands in text order, in one pass over the masked text. A chain
   * ends at a token of its level that binds looser than `+` or ends the expression (`;`, `,`, a
   * closing bracket, `?`, `:`, `=`, `=>`, a comparison, a logical, bitwise or shift operator, one of
   * {@link CHAIN_WORDS}), or at a line break that no operator goes on from; a literal, a template, a
   * pattern and a bracket's contents are each part of one operand.
   */
  function plusChains(): Array<Array<[number, number]>> {
    const out: Array<Array<[number, number]>> = [];
    const regions: Array<[number, number]> = [[0, m.length]];
    for (const t of templates) for (const hole of t.holes) regions.push([hole.start, hole.end]);
    for (const [from, to] of regions) {
      type Level = { operand: number; operands: Array<[number, number]> };
      const levels: Level[] = [{ operand: skip(from), operands: [] }];
      const trimmed = (level: Level, at: number): number => {
        let b = at;
        while (b > level.operand && isSpace(m[b - 1])) b--;
        return b;
      };
      /** Ends the level's chain at `at`; its next operand starts at `next`. */
      const cut = (level: Level, at: number, next: number): void => {
        const b = trimmed(level, at);
        if (level.operands.length > 0 && b > level.operand) out.push([...level.operands, [level.operand, b]]);
        level.operands = [];
        level.operand = skip(next);
      };
      for (let k = from; k < to; k++) {
        const literal = stringAt.get(k) ?? templateAt.get(k) ?? regexAt.get(k);
        if (literal) {
          k = literal.end - 1;
          continue;
        }
        const level = levels[levels.length - 1]!;
        const c = m[k]!;
        if (c === "(" || c === "[" || c === "{") levels.push({ operand: skip(k + 1), operands: [] });
        else if (c === ")" || c === "]" || c === "}") {
          cut(level, k, k + 1);
          if (levels.length > 1) levels.pop();
        } else if (c === "+") {
          if (m[k + 1] === "=") {
            cut(level, k, k + 2);
            k++;
          } else if (m[k + 1] !== "+" && m[k - 1] !== "+") {
            const before = back(k - 1);
            if (before >= level.operand && !"+-*/%(,=<>!&|^~?:[{".includes(m[before]!)) {
              level.operands.push([level.operand, trimmed(level, k)]);
              level.operand = skip(k + 1);
            }
          }
        } else if (c === "?" && m[k + 1] === ".") k++;
        else if (c === "=" && m[k + 1] === ">") {
          cut(level, k, k + 2);
          k++;
        } else if (";,?:=<>&|^".includes(c) || (c === "!" && m[k + 1] === "=")) cut(level, k, k + 1);
        else if (isLineBreak(c)) {
          // The white space after it is one run, read once: its other line breaks end what this one ends.
          const end = skip(k);
          const next = m[end];
          const last = m[back(k - 1)];
          if (next === undefined || (!"+-*/%.?:|&^=<>,([`".includes(next) && !"+-*/%.?:|&^=<>,([{!~".includes(last ?? ""))) cut(level, k, end);
          k = Math.min(end, to) - 1;
        } else if (isWordChar(c) && !isWordChar(m[k - 1] ?? " ")) {
          const word = wordAt(k);
          if (word === undefined) continue;
          if (CHAIN_WORDS.has(word) && m[back(k - 1)] !== ".") cut(level, k, k + word.length);
          k += word.length - 1;
        }
      }
      // Each open level ends where the region's last token does, found once.
      const last = back(to - 1) + 1;
      for (const level of levels) cut(level, Math.max(last, level.operand), to);
    }
    return out;
  }

  const variableMemo = new Map<string, QueryPiece[]>();
  const variablePending = new Set<string>();
  /** A variable's parts: each write's, where the scan reads every write of it (FIX-156). */
  function variablePieces(name: string, depth: number): QueryPiece[] {
    if (name === "true" || name === "false" || name === "null") return [SAFE_PIECE];
    // Inside `with` a bare name may be the object's member, which holds any text (review round 2).
    if (hasWith) return [heldPiece(name)];
    // `undefined`, `NaN` and `Infinity` hold no text only where the script does not declare or write them (review round 1).
    if ((name === "undefined" || name === "NaN" || name === "Infinity") && !declared.has(name)) return [SAFE_PIECE];
    const known = variableMemo.get(name);
    if (known) return known;
    const sites = assignedAt.get(name);
    if (!sites || writtenOtherwise.has(name) || variablePending.has(name) || depth > MAX_SPELL_DEPTH || sites.length > MAX_SPELLINGS) return [heldPiece(name)];
    variablePending.add(name);
    const alternatives = sites.map((at) => conditionPieces(at, assignedEnd(at), depth + 1));
    variablePending.delete(name);
    const parts = alternatives.length === 1 ? alternatives[0]! : [mergedPiece(alternatives)];
    // Review round 10's finding 6: past MAX_OPERAND characters of known text (a chain of variables, each the one before
    // and a literal), the value is text built at run time that may hold its texts that spell or may spell a
    // `javascript:`, held before a longer one is built, so a chain of them costs each once. Its other literals are read
    // by name and as known parts where step 6 reads every literal of such a script.
    const length = parts.reduce((n, piece) => n + ("text" in piece ? piece.text.length : 0), 0);
    const result = length > MAX_OPERAND ? [cutPiece(parts)] : parts;
    variableMemo.set(name, result);
    return result;
  }
  /** The parts of a variable held past MAX_OPERAND characters (variablePieces), which a script read from them reads as spelled. */
  const cutPieces = new WeakSet<QueryPiece>();
  function cutPiece(parts: readonly QueryPiece[]): QueryPiece {
    const keyword = [...new Set(parts.flatMap((piece) => ("text" in piece ? [piece.text] : (piece.texts ?? []))).filter(opensKeyword))];
    const piece: QueryPiece = { hole: "any", unknown: true, texts: keyword.length > MAX_SPELLINGS ? ["javascript:"] : keyword };
    cutPieces.add(piece);
    return piece;
  }

  /** One part that may hold any of the alternatives' known texts, in any order; one a single list of parts, so that a value many conditions get is read once (review round 4). */
  const mergedOnce = new WeakMap<readonly QueryPiece[], QueryPiece>();
  const mergedPiece = (alternatives: readonly QueryPiece[][]): QueryPiece => {
    const only = alternatives.length === 1 ? alternatives[0]! : undefined;
    const cached = only && mergedOnce.get(only);
    if (cached) return cached;
    const texts = alternatives.flatMap((parts) => parts.flatMap((piece) => ("text" in piece ? [piece.text] : (piece.texts ?? []))));
    const unknown = alternatives.some((parts) => parts.some((piece) => "hole" in piece && piece.unknown === true));
    const merged: QueryPiece = { hole: "any", texts, ...(unknown ? { unknown: true as const } : {}) };
    if (only) mergedOnce.set(only, merged);
    return merged;
  };

  /** The parts of the expression `from…to` as a query's condition gets them (FIX-156). */
  function conditionPieces(from: number, to: number, depth: number): QueryPiece[] {
    const a = skip(from);
    let b = to;
    while (b > a && isSpace(m[b - 1])) b--;
    if (a >= b) return [];
    if (depth > MAX_SPELL_DEPTH * 2) return [UNKNOWN_PIECE];
    // `?:`, `||`, `&&` and `??`: the value is one of the parts.
    const branches = splitTop(a, b, (k) => {
      const two = m.slice(k, k + 2);
      if (two === "||" || two === "&&" || two === "??") return 2;
      return (m[k] === "?" && m[k + 1] !== ".") || m[k] === ":" ? 1 : 0;
    });
    if (branches.length > 1) return [mergedPiece(branches.map(([x, y]) => conditionPieces(x, y, depth + 1)))];
    // `+`: the parts in order; a `+` that starts an operand is a number's sign.
    const operands = splitTop(a, b, (k) => {
      if (m[k] !== "+" || m[k + 1] === "+" || m[k + 1] === "=" || m[k - 1] === "+") return 0;
      const before = back(k - 1);
      return before < a || "+-*/%(,=<>!&|^~?:[{".includes(m[before]!) ? 0 : 1;
    });
    if (operands.length > 1) return operands.flatMap(([x, y]) => conditionPieces(x, y, depth + 1));
    return operandPieces(a, b, depth);
  }

  /** The parts of one operand `a…b`. */
  function operandPieces(a: number, b: number, depth: number): QueryPiece[] {
    const literal = stringAt.get(a);
    if (literal && literal.end === b) return [{ text: literal.value }];
    // A fold gives known text where the script may replace none of its names and the language's
    // specification fixes its text (review round 3); any other only raises: text built at run time
    // that may hold its text, which B-018 judges between such text.
    const decoded = decodedAt.get(a);
    if (decoded && decoded.end === b)
      return [
        decoded.kept && decoded.exact
          ? { text: decoded.value }
          : { hole: "any", unknown: true, texts: [decoded.value, ...literalTextsIn(a, b, claimable(a, b))] },
      ];
    const template = templateAt.get(a);
    if (template && template.end === b && m[b - 1] === "`") {
      const out: QueryPiece[] = [{ text: template.quasis[0] ?? "" }];
      template.holes.forEach((hole, i) => out.push(...conditionPieces(hole.start, hole.end, depth + 1), { text: template.quasis[i + 1] ?? "" }));
      return out;
    }
    if (m[a] === "(" && closeOf[a] === b - 1) {
      const parts = splitTop(a + 1, b - 1, (k) => (m[k] === "," ? 1 : 0));
      const [x, y] = parts[parts.length - 1]!;
      return conditionPieces(x, y, depth + 1);
    }
    // A list becomes its elements joined by `,`.
    if (m[a] === "[" && closeOf[a] === b - 1) {
      return splitTop(a + 1, b - 1, (k) => (m[k] === "," ? 1 : 0)).flatMap(([x, y], i) => [
        ...(i > 0 ? [{ text: "," }] : []),
        ...conditionPieces(x, y, depth + 1),
      ]);
    }
    const text = m.slice(a, b);
    // A number literal with nothing after it (review round 2), a flag, null, and what an operator other than `+` gives.
    if (NUMERIC_LITERAL.test(text.replace(/^-\s*/, "")) || /^(?:true|false|null)$/.test(text)) return [SAFE_PIECE];
    if ((!misread() && /^(?:!|~|typeof\b|void\b|delete\b|-(?!-))/.test(text)) || numericAt(a, b)) return [SAFE_PIECE];
    if (/^[A-Za-z_$][\w$]*$/.test(text)) return variablePieces(text, depth + 1);
    // A record's own sys_id, a number or a flag it gives.
    const record =
      /^([A-Za-z_$][\w$]*)\s*\.\s*(?:(?:getUniqueValue|getRowCount|isValidRecord|isNewRecord|nil)\s*\(\s*\)|sys_id(?:\s*\.\s*toString\s*\(\s*\))?)$/.exec(text);
    if (record && recordVariable(record[1]!) && sysIdsKept()) return [SAFE_PIECE];
    const getValue = /^([A-Za-z_$][\w$]*)\s*\.\s*getValue\s*\(\s*(['"])/.exec(text);
    if (
      getValue &&
      recordVariable(getValue[1]!) &&
      sysIdsKept() &&
      literalArg(a + getValue[0].length - 1) === "sys_id" &&
      closeOf[a + text.indexOf("(")] === b - 1
    )
      return [SAFE_PIECE];
    // An allow-listed helper's date or user, with literal arguments.
    const helper = /^((?:gs\s*\.\s*)?([A-Za-z_$][\w$]*))\s*\(/.exec(text);
    if (helper) {
      const name = helper[1]!.replace(/\s+/g, "");
      const root = name.split(".")[0]!;
      if (HELPER_NAMES.has(name) && !declared.has(root) && !memberWrittenNamed(helper[2]!) && trustOfScan().calls && literalCall(a + helper[0].length - 1, b))
        return [SAFE_PIECE];
    }
    // A date, and what its getters give.
    const date = /^new\s+(GlideDateTime|GlideDate|GlideTime|GlideDuration)\s*\(/.exec(text);
    const paren = date ? a + date[0].length - 1 : -1;
    // Not one built from text built at run time, which it may give back (review round 1).
    if (
      date &&
      !declared.has(date[1]!) &&
      !hasWith &&
      closeOf[paren] === b - 1 &&
      argumentRanges(paren, b - 1).every(([x, y]) => !conditionPieces(x, y, depth + 1).some(isUnknownPiece))
    )
      return [SAFE_PIECE];
    const dateGet = /^([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(\s*\)$/.exec(text);
    if (dateGet && DATE_GETTERS.has(dateGet[2]!) && dateVariable(dateGet[1]!) && !memberWrittenNamed(dateGet[2]!)) return [SAFE_PIECE];
    // `String(x)`, `x.toString()`, `x.valueOf()`, `x.trim()`: the text of x.
    const string = /^String\s*\(/.exec(text);
    if (string && !declared.has("String") && trustOfScan().calls && closeOf[a + string[0].length - 1] === b - 1) {
      const args = argumentRanges(a + string[0].length - 1, b - 1);
      if (args.length === 1) return [mergedPiece([conditionPieces(args[0]![0], args[0]![1], depth + 1)])];
    }
    // Read from the operand's end only, so a deep nesting of calls is not read once per level.
    const tail = Math.max(a, b - 256);
    const kept = /\.\s*(toString|valueOf|trim)\s*\(\s*\)$/.exec(m.slice(tail, b));
    if (kept && !memberWrittenNamed(kept[1]!)) return [mergedPiece([conditionPieces(a, tail + kept.index, depth + 1)])];
    // Text built at run time that may hold the texts of the literals in it, a call's arguments (review round 1).
    const texts = literalTextsIn(a, b, claimable(a, b));
    return [texts.length > 0 ? { hole: "any", unknown: true, texts } : UNKNOWN_PIECE];
  }

  /**
   * The literals a condition's argument with text built at run time holds, claimed once its parts
   * are read (review round 4): the conditions are read innermost first, so one around it carries
   * them no more, and each literal is read once however deep conditions nest. `free` holds, by
   * list, the next literal at or after each index that no argument has claimed.
   */
  let claimScope: readonly [number, number] | undefined;
  const claimable = (a: number, b: number): boolean => claimScope !== undefined && a >= claimScope[0] && b <= claimScope[1];
  const freeOf = (length: number): Int32Array => Int32Array.from({ length: length + 1 }, (_, i) => i);
  const free = { strings: freeOf(strings.length), templates: freeOf(templates.length), decoded: freeOf(decodedList.length) };
  const nextFree = (next: Int32Array, i: number): number => {
    while (next[i] !== i) {
      next[i] = next[next[i]!]!;
      i = next[i]!;
    }
    return i;
  };
  /** The first index of `list` whose literal starts at or after `a`. */
  const firstAt = <T extends { start: number }>(list: readonly T[], a: number): number => {
    let [lo, hi] = [0, list.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]!.start < a) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  /** Each literal of `list` within `a…b`, past the claimed ones where `skip`. */
  const eachWithin = <T extends { start: number; end: number }>(
    list: readonly T[],
    next: Int32Array,
    a: number,
    b: number,
    skip: boolean,
    take: (item: T, i: number) => void,
  ): void => {
    for (let i = skip ? nextFree(next, firstAt(list, a)) : firstAt(list, a); i < list.length && list[i]!.start < b; i = skip ? nextFree(next, i + 1) : i + 1)
      if (list[i]!.end <= b) take(list[i]!, i);
  };
  function claimLiterals(a: number, b: number): void {
    eachWithin(strings, free.strings, a, b, true, (_, i) => (free.strings[i] = i + 1));
    eachWithin(templates, free.templates, a, b, true, (_, i) => (free.templates[i] = i + 1));
    eachWithin(decodedList, free.decoded, a, b, true, (_, i) => (free.decoded[i] = i + 1));
  }

  /** The texts of the string literals and the templates' parts that stand within `a…b`; with `skip`, those no argument has claimed. */
  function literalTextsIn(a: number, b: number, skip = false): string[] {
    const out: string[] = [];
    eachWithin(strings, free.strings, a, b, skip, (s) => out.push(s.value));
    eachWithin(templates, free.templates, a, b, skip, (t) => out.push(...t.quasis));
    eachWithin(decodedList, free.decoded, a, b, skip, (d) => out.push(d.value));
    return out;
  }

  /**
   * A variable the scan does not follow, which may hold any text, and the known texts it may hold:
   * the literals of all its writes, and, for a parameter, of its functions' calls' arguments
   * (review round 2). One part a name, so that what reads it reads it once (review round 4).
   */
  const heldPieces = new Map<string, QueryPiece>();
  function heldPiece(name: string): QueryPiece {
    let piece = heldPieces.get(name);
    if (piece) return piece;
    const texts = heldTexts(name);
    piece = texts.length > 0 ? { hole: "any", unknown: true, texts } : UNKNOWN_PIECE;
    heldPieces.set(name, piece);
    return piece;
  }
  const heldMemo = new Map<string, string[]>();
  function heldTexts(name: string): string[] {
    const cached = heldMemo.get(name);
    if (cached) return cached;
    const texts = new Set<string>();
    for (const at of [...(assignedAt.get(name) ?? []), ...(compoundWrites().get(name) ?? [])])
      for (const text of literalTextsIn(at, assignedEnd(at))) texts.add(text);
    for (const fn of parameterFunctions().get(name) ?? []) for (const text of callTexts(fn)) texts.add(text);
    const out = [...texts];
    heldMemo.set(name, out);
    return out;
  }
  /** Where the value of each compound assignment (`q += …`) starts, by the name written. */
  let compounds: Map<string, number[]> | undefined;
  function compoundWrites(): Map<string, number[]> {
    if (compounds) return compounds;
    compounds = new Map();
    for (const match of m.matchAll(COMPOUND_WRITE)) {
      const sites = compounds.get(match[1]!) ?? [];
      sites.push(skip(match.index + match[0].length));
      compounds.set(match[1]!, sites);
    }
    return compounds;
  }
  /** The functions each parameter's name belongs to, by the name they are declared or assigned by: `function f(…)`, `f = function (…)`, `o.f = function (…)`, `f: function (…)`, `f = (…) => …`. */
  let parameterOwners: Map<string, Set<string>> | undefined;
  function parameterFunctions(): Map<string, Set<string>> {
    if (parameterOwners) return parameterOwners;
    const owners = new Map<string, Set<string>>();
    const add = (fn: string | undefined, from: number, to: number): void => {
      if (fn === undefined) return;
      for (const param of bindingNames(m.slice(from, to))) {
        const set = owners.get(param) ?? new Set<string>();
        set.add(fn);
        owners.set(param, set);
      }
    };
    for (const match of m.matchAll(PARAMETERS)) {
      const paren = match.index + match[0].length - 1;
      const close = closeOf[paren] ?? -1;
      if (close < 0) continue;
      const own = /^function\s+([A-Za-z_$][\w$]*)/.exec(match[0]);
      add(own?.[1] ?? assignedName(match.index), paren + 1, close);
    }
    for (const match of m.matchAll(ARROW)) {
      const end = back(match.index - 1);
      const paren = m[end] === ")" ? matchingOpen(end) : -1;
      if (paren >= 0) add(assignedName(paren), paren + 1, end);
      else if (isWordChar(m[end] ?? " ")) {
        let start = end;
        while (start > 0 && isWordChar(m[start - 1]!)) start--;
        add(assignedName(start), start, end + 1);
      }
    }
    parameterOwners = owners;
    return owners;
  }
  /** The literals of the arguments of every call of a function by its name, also through `call` or `apply`. */
  let callOpens: Map<string, number[]> | undefined;
  const callTextMemo = new Map<string, string[]>();
  function callTexts(fn: string): string[] {
    const cached = callTextMemo.get(fn);
    if (cached) return cached;
    if (!callOpens) {
      callOpens = new Map();
      for (const match of m.matchAll(CALL_OF_NAME)) {
        const open = match.index + match[0].length - 1;
        const list = callOpens.get(match[1]!);
        if (list) list.push(open);
        else callOpens.set(match[1]!, [open]);
      }
    }
    const texts = new Set<string>();
    for (const open of callOpens.get(fn) ?? []) if ((closeOf[open] ?? -1) > open) for (const text of literalTextsIn(open + 1, closeOf[open]!)) texts.add(text);
    const out = [...texts];
    callTextMemo.set(fn, out);
    return out;
  }
  /** The name a value that starts at `at` is assigned to or keyed by: `f = …`, `o.f = …`, `f: …`. */
  function assignedName(at: number): string | undefined {
    const before = back(at - 1);
    if (m[before] !== ":" && !(m[before] === "=" && !"=!<>".includes(m[before - 1] ?? ""))) return undefined;
    const end = back(before - 1);
    let start = end + 1;
    while (start > 0 && isWordChar(m[start - 1]!)) start--;
    return start <= end ? m.slice(start, end + 1) : undefined;
  }

  /** The parts of a script after text built at run time, to where the script ends (encoded-query.ts `scriptContinuation`). */
  const scriptRest = (pieces: readonly QueryPiece[], from: number, role: QueryRole, operator: string | null | undefined): QueryPiece[] => {
    const out: QueryPiece[] = [];
    for (let k = from; k < pieces.length; k++) {
      const piece = pieces[k]!;
      if (!("text" in piece)) {
        out.push(piece);
        continue;
      }
      const next = scriptContinuation(piece.text, role, operator);
      out.push({ text: next.text });
      if (next.ended) break;
    }
    return out;
  };

  /** The calls whose arguments are a query's conditions, as the scan reads them (FIX-156). */
  function conditionCalls(): Array<{
    open: number;
    close: number;
    what: string;
    conditions: (index: number, count: number) => boolean;
    role: (index: number, count: number) => QueryRole;
  }> {
    const out: ReturnType<typeof conditionCalls> = [];
    const at =
      (index: number) =>
      (i: number): boolean =>
        i === index;
    for (let open = m.indexOf("("); open !== -1; open = m.indexOf("(", open + 1)) {
      const close = closeOf[open] ?? -1;
      if (close < 0) continue;
      // An optional call (`gr.addQuery?.(…)`) is a call.
      const chained = back(open - 1);
      const callee = m[chained] === "." && m[chained - 1] === "?" ? chained - 1 : open;
      const end = back(callee - 1);
      let start = end + 1;
      while (start > 0 && isWordChar(m[start - 1]!)) start--;
      if (start > end) continue;
      const method = decodeEscapes(m.slice(start, end + 1));
      const name = receiverBefore(callee);
      const global = name === undefined ? undefined : stripGlobal(name);
      const built = /(?<![\w$.])new\s+([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*$/.exec(m.slice(Math.max(0, start - 200), end + 1));
      const cls = built ? stripGlobal(built[1]!.replace(/\s+/g, "")) : undefined;
      const queryArg = cls !== undefined ? QUERY_ARG_CLASSES.get(cls) : global !== undefined ? QUERY_ARG_METHODS.get(global) : undefined;
      if (queryArg !== undefined) {
        out.push({ open, close, what: cls !== undefined ? `new ${cls}()` : `${global}()`, conditions: at(queryArg), role: () => "query" });
        continue;
      }
      if (global === "A4S.count" || global === "GlideQuery.parse") {
        out.push({ open, close, what: `${global}()`, conditions: at(1), role: () => "query" });
        continue;
      }
      const dot = back(start - 1);
      if (m[dot] !== "." || m[dot - 1] === ".") continue;
      // `gr.addQuery.call(gr, …)`, `gr.addQuery.apply(gr, list)`.
      if (method === "call" || method === "apply") {
        const innerEnd = back(dot - (m[dot - 1] === "?" ? 2 : 1));
        let innerStart = innerEnd + 1;
        while (innerStart > 0 && isWordChar(m[innerStart - 1]!)) innerStart--;
        const inner = decodeEscapes(m.slice(innerStart, innerEnd + 1));
        const innerAt = global === undefined ? undefined : QUERY_ARG_METHODS.get(global.slice(0, -method.length - 1));
        if (innerAt !== undefined) {
          out.push({
            open,
            close,
            what: `${inner}()`,
            conditions: method === "call" ? at(innerAt + 1) : at(1),
            role: (i) => (method === "call" || i === 1 ? "query" : "either"),
          });
        } else if (CONDITION_METHODS.has(inner)) {
          out.push({
            open,
            close,
            what: `${inner}()`,
            conditions: (i) => i >= 1,
            role: (i, count) => (method === "call" ? argumentRole(inner, i - 1, count - 1) : "either"),
          });
        }
        continue;
      }
      if (!QUERY_METHODS.has(method) || !CONDITION_METHODS.has(method)) continue;
      const receiver = name === undefined ? undefined : name.slice(0, name.length - method.length - 1);
      if (noConditionReceiver(receiver, method)) continue;
      out.push({ open, close, what: `${method}()`, conditions: () => true, role: (i, count) => argumentRole(method, i, count) });
    }
    return out;
  }

  /**
   * A receiver whose method named like a condition's adds none: an ECMAScript built-in; a variable
   * every write gives an instance of a class the catalogue shows to lack conditions
   * (`CONDITIONLESS_CLASSES`); the platform's own global of a class that is no record, aggregate,
   * query, bulk write or filter, nor the system object (`GlideProperties.get(name)`), while the
   * script declares neither it nor writes a member of its name or of the method's (review round 1).
   */
  function noConditionReceiver(receiver: string | undefined, method: string): boolean {
    if (receiver === undefined) return false;
    if (serverGlobal(receiver.split(".")[0]!)?.id === "ecmascript" || ECMASCRIPT_OBJECTS.has(stripGlobal(receiver))) return true;
    const platform = stripGlobal(receiver);
    const group = platform.includes(".") || CONDITION_CLASS_GLOBALS.has(platform) ? undefined : serverGlobal(platform)?.id;
    if (
      (group === "platform" || group === "platform-internal") &&
      !hasWith &&
      !declared.has(platform) &&
      !memberWrittenNamed(platform) &&
      !memberWrittenNamed(method)
    )
      return true;
    const receivers = receiversOf(receiver);
    return receivers.length > 0 && receivers.every((r) => r.name !== undefined && CONDITIONLESS_CLASSES.has(r.name));
  }

  /**
   * A condition's evaluator taken as a value, where the scan reads no call of it (review round 1):
   * a condition method of a receiver that may have conditions, `GlideFilter.checkRecord` and the
   * catalogue's other conditions, `A4S.count` and `GlideQuery.parse`, not called (nor through
   * `call` or `apply`, where the scan reads that) and not written; a catalogued condition's class
   * not constructed or named as an object. Offsets of their names.
   */
  function takenEvaluators(): number[] {
    const out: number[] = [];
    for (const match of m.matchAll(/(?<!\.)\.\s*([A-Za-z_$][\w$]*)(?![\w$])/g)) {
      const name = decodeEscapes(match[1]!);
      const dot = match.index;
      const receiver = receiverBefore(dot);
      const global = receiver === undefined ? undefined : `${stripGlobal(receiver)}.${name}`;
      const catalogued = global !== undefined && QUERY_ARG_METHODS.has(global);
      const evaluator = catalogued || global === "A4S.count" || global === "GlideQuery.parse";
      if (!evaluator && !CONDITION_METHODS.has(name)) continue;
      const after = skip(dot + match[0].length);
      if (m[after] === "(" || (m[after] === "=" && m[after + 1] !== "=" && m[after + 1] !== ">")) continue;
      // `?.(`, `?.call(` and `?.apply(` call it too.
      const member = m[after] === "." ? after + 1 : m[after] === "?" && m[after + 1] === "." ? after + 2 : -1;
      if (member !== -1 && m[skip(member)] === "(") continue;
      if (member !== -1 && (catalogued || CONDITION_METHODS.has(name))) {
        const via = skip(member);
        const word = wordAt(via);
        const paren = word === undefined ? -1 : skip(via + word.length);
        if ((word === "call" || word === "apply") && (m[paren] === "(" || (m[paren] === "?" && m[paren + 1] === "." && m[skip(paren + 2)] === "("))) continue;
      }
      if (!evaluator && noConditionReceiver(receiver, name)) continue;
      // A run's parameter (`A4S.params.query`) is text where the script leaves `A4S` alone.
      if (receiver !== undefined && stripGlobal(receiver) === "A4S.params" && trustOfScan().params) continue;
      out.push(dot + match[0].length - match[1]!.length);
    }
    for (const cls of QUERY_ARG_CLASSES.keys()) {
      for (const match of m.matchAll(new RegExp(`(?<![\\w$.])${cls}(?![\\w$])`, "g"))) {
        if (/(?<![\w$.])new\s+$/.test(m.slice(Math.max(0, match.index - 16), match.index)) || m[skip(match.index + cls.length)] === ".") continue;
        if (declared.has(cls)) continue;
        out.push(match.index);
      }
    }
    return out;
  }

  let queryLines: Set<number> | undefined;
  const queryHitLines = (): Set<number> =>
    (queryLines ??= new Set([...hits.values()].filter((h) => h.rule === QUERY_SCRIPT_RULE).map((h) => source.positionAt(h.offset).line)));
  const dynamicInfos = new Map<number, Finding>();
  /**
   * A `javascript:` value's script that text built at run time may continue: the scan then reads the
   * script again, trusting none of it (review round 1, ruling A). Any value the script spells, or a
   * `--file` text holds, whose script runs to its text's end, other than one allow-listed helper
   * call, wherever the text goes (review round 2); and the forms below where the scan sees such text
   * go on with one.
   */
  let valueAtRunTime =
    strings.some((s) => opensValueScript(s.value)) ||
    templates.some((t) => t.quasis.some(opensValueScript)) ||
    regexes.some((r) => opensValueScript(r.pattern)) ||
    joinedStrings().some(opensValueScript) ||
    decodedList.some((d) => opensValueScript(d.value)) ||
    Object.values(options.files ?? {}).some(opensValueScript);
  /** The known texts of parts, one list a part: a hole's own list, so that a part many conditions get is read once (review round 4). */
  const piecesTexts = (pieces: readonly QueryPiece[]): Array<readonly string[]> =>
    pieces.map((piece) => ("text" in piece ? [piece.text] : (piece.texts ?? [])));
  /** OD-47's info at a condition with a part built at run time that spells no javascript: (ruling A), one a line. */
  const unverifiedInfos = new Map<number, Finding>();
  const unverifiedAt = (at: number, what: string): void => {
    const { line, column } = source.positionAt(at);
    if (queryHitLines().has(line) || unverifiedInfos.has(line)) return;
    unverifiedInfos.set(line, {
      rule: QUERY_RUNTIME_RULE,
      action: "info",
      resolve: "fix",
      line,
      column,
      snippet: source.snippet(line, column),
      message:
        `${what} gets a part built at run time (a variable the scan does not follow, a call's result, a field, a parameter), which may be a javascript: value: ` +
        "the instance runs such a value's script when the query runs, and the analyzer cannot see it, so the answer is unverified. " +
        "Build the condition from literals, or pass text you do not trust as a --file.",
      confidence: "medium",
    });
  };
  for (const at of takenEvaluators()) {
    const { line } = source.positionAt(at);
    if (queryHitLines().has(line)) continue;
    // What it is given may be a javascript: value the script spells (ruling A).
    if (!scanKeyword) {
      unverifiedAt(at, `${wordAt(at) ?? "a query's method"}, taken without a call,`);
      continue;
    }
    hit(
      at,
      QUERY_SCRIPT_RULE,
      `${wordAt(at) ?? "a query's method"} taken without a call`,
      "the scan reads no call of a query's condition method kept elsewhere (an object's member, a list, a call's argument), " +
        `in a script that spells a javascript: value, which what it is given may hold; ${QUERY_SCRIPT_WHY}`,
    );
    hits.get(`${at}|${QUERY_SCRIPT_RULE}`)!.fix = RUNTIME_FIX;
    queryHitLines().add(line);
  }
  // Literals joined by `+` that hold javascript: and go on with text the scan does not read
  // (`'…javascript:…' + v`, `.concat(v)`), and a template's part that a `${…}` follows.
  for (let i = 0; i < strings.length && !valueAtRunTime; i++) {
    let value = strings[i]!.value;
    while (i + 1 < strings.length && m[skip(strings[i]!.end)] === "+" && skip(skip(strings[i]!.end) + 1) === strings[i + 1]!.start)
      value += strings[++i]!.value;
    if (!hasKeyword(value)) continue;
    const after = skip(strings[i]!.end);
    if ((m[after] === "+" && m[after + 1] !== "+" && m[after + 1] !== "=") || /^\.\s*concat\s*\(/.test(m.slice(after, after + 24))) valueAtRunTime = true;
  }
  if (templates.some((t) => t.holes.length > 0 && t.quasis.slice(0, -1).some(hasKeyword))) valueAtRunTime = true;
  // Each condition's parts, read innermost first: an argument with text built at run time then
  // claims the literals it holds, which an argument around it carries no more, and the never list
  // reads them there, as the parsed path reads the texts an argument spells (review round 4).
  const calls = conditionCalls();
  const partsOf = new Map<(typeof calls)[number], Array<{ pieces: QueryPiece[]; spelled: string[] } | undefined>>();
  const joinedOnce = new WeakMap<readonly QueryPiece[], QueryPiece[]>();
  for (const call of [...calls].sort((x, y) => x.close - y.close)) {
    const ranges = argumentRanges(call.open, call.close);
    partsOf.set(
      call,
      ranges.map(([from, to], index) => {
        const start = skip(from);
        if (!call.conditions(index, ranges.length) || start >= to) return undefined;
        claimScope = [start, to];
        const parts = conditionPieces(start, to, 0);
        claimScope = undefined;
        let pieces = joinedOnce.get(parts);
        if (!pieces) joinedOnce.set(parts, (pieces = joinPieces(parts)));
        if (!pieces.some(isUnknownPiece)) return { pieces, spelled: [] };
        const spelled = literalTextsIn(start, to, true);
        claimLiterals(start, to);
        return { pieces, spelled };
      }),
    );
  }
  /**
   * What a condition's parts give in a role, worked out once a list of parts, role and operator, so
   * that a value many conditions get (a variable's) is read once (review round 4): whether text
   * built at run time is part of it, B-018's problem, whether a javascript: value's script that
   * such text continues is in it, the scripts that such text goes on with or may start (one that
   * starts within an earlier one holds nothing the earlier one does not), and a dynamic filter.
   */
  interface PartsReading {
    readonly unknown: boolean;
    readonly problem: () => QueryScript | undefined;
    readonly continued: boolean;
    readonly scripts: ReadonlyArray<{ readonly pieces: QueryPiece[]; readonly spelled: boolean }>;
    readonly dynamic: boolean;
  }
  const readings = new WeakMap<readonly QueryPiece[], Map<string, PartsReading>>();
  const readingsJudged = new WeakSet<PartsReading>();
  const readParts = (pieces: QueryPiece[], role: QueryRole, operator: string | null | undefined): PartsReading => {
    const key = `${role}\0${operator === undefined ? "u" : operator === null ? "n" : `s${operator}`}`;
    let byKey = readings.get(pieces);
    if (!byKey) readings.set(pieces, (byKey = new Map()));
    const cached = byKey.get(key);
    if (cached) return cached;
    let lastUnknown = pieces.length - 1;
    while (lastUnknown >= 0 && !isUnknownPiece(pieces[lastUnknown]!)) lastUnknown--;
    // A script that starts before an earlier one ends reads nothing that one does not: its known
    // parts, names and name runs are the earlier one's from there on, and a spelled body adds no
    // word, as the keyword's colon is no name's character. A spelled one is skipped so only within a
    // spelled one, which reads the name runs too (review rounds 4 and 5).
    const scripts: Array<{ pieces: QueryPiece[]; spelled: boolean }> = [];
    let spelledTo = 0;
    let readTo = 0;
    pieces.forEach((piece, i) => {
      const next = pieces[i + 1];
      if (!next) return;
      if ("text" in piece && "hole" in next) {
        if (i < spelledTo) return;
        let rest: QueryPiece[] | undefined;
        for (const body of queryBodies(piece.text, role, operator, "any") ?? []) {
          if (!body.open) continue;
          rest ??= scriptRest(pieces, i + 1, role, operator);
          scripts.push({ pieces: [{ text: body.body }, ...rest], spelled: true });
        }
        if (rest) readTo = Math.max(readTo, (spelledTo = i + rest.length));
      } else if ("hole" in piece && piece.unknown === true && i >= readTo) {
        const rest = scriptRest(pieces, i + 1, role, operator);
        readTo = i + rest.length;
        scripts.push({ pieces: [piece, ...rest], spelled: false });
      }
    });
    let problem: { value: QueryScript | undefined } | undefined;
    const reading: PartsReading = {
      unknown: lastUnknown >= 0,
      problem: () => (problem ??= { value: sequenceProblem(pieces, role, { ...(typeof operator === "string" ? { operator } : {}), boundaries: true }) }).value,
      continued: pieces.some((piece, i) => i < lastUnknown && "text" in piece && hasKeyword(piece.text)),
      scripts,
      dynamic:
        (typeof operator === "string" && operator.trim().toUpperCase() === "DYNAMIC") ||
        pieces.some((piece) => "text" in piece && dynamicFilters(piece.text, role, operator).length > 0),
    };
    byKey.set(key, reading);
    return reading;
  };
  for (const call of calls) {
    const ranges = argumentRanges(call.open, call.close);
    const literalOperator = ranges.length === 3 ? literalArg(skip(ranges[1]![0])) : undefined;
    ranges.forEach(([from, to], index) => {
      const argument = partsOf.get(call)![index];
      if (argument === undefined) return;
      const { pieces, spelled } = argument;
      const start = skip(from);
      const role: QueryRole = call.role(index, ranges.length);
      // The operator a call names belongs to its value, the last of three arguments.
      const operator = role === "value" && ranges.length === 3 && index === 2 ? (literalOperator ?? null) : undefined;
      const { line, column } = source.positionAt(start);
      const site = { line, column, snippet: source.snippet(line, column) };
      const reading = readParts(pieces, role, operator);
      // Text built at run time may hold or start a javascript: value here (review round 1).
      const unknown = reading.unknown;
      // Ruling A: the condition's parts as the parsed path reads a string at a query (B-018): a
      // javascript: value the script spells, also through a decoder or a string method, that text
      // built at run time can begin, end or continue is X, one EXEC-QUERY-SCRIPT on a line (a
      // string's own refusal stands); other text built at run time is OD-47's info. A whole string
      // literal is judged above, as the scan judges every string literal.
      const whole = stringAt.get(start);
      const problem = whole !== undefined && skip(whole.end) >= to ? undefined : reading.problem();
      if (problem && !queryHitLines().has(line)) {
        hit(start, QUERY_SCRIPT_RULE, `${call.what}'s condition`, `${problem.problem}; ${QUERY_SCRIPT_WHY}`);
        queryHitLines().add(line);
      }
      const decodedFirst = firstAt(decodedList, start);
      if (decodedFirst < decodedList.length && decodedList[decodedFirst]!.start < to) {
        for (const run of pieces)
          if ("text" in run && hasKeyword(run.text)) for (const finding of bodyJudge().judge(queryBodies(run.text, role, operator), site)) keepBody(finding);
      }
      if (unknown && !problem) unverifiedAt(start, call.what);
      // A javascript: value's script that text built at run time continues: the never list then trusts none of the script (review round 1).
      if (reading.continued) valueAtRunTime = true;
      // A value's script that text built at run time goes on with, or that such text may start;
      // and the never list reads every known text of the condition by name, in any order (review
      // round 1). Once a reading: a value many conditions get adds nothing at the next (review round 4).
      if (!readingsJudged.has(reading)) {
        readingsJudged.add(reading);
        // Step 4: each value's script of the condition's known text, joined across its parts and the
        // variables the scan follows, whole, as the parsed path reads it, where that text does not
        // pass whole, as a literal's are (a blank script and an allow-listed call are not read).
        pieces.forEach((piece, i) => {
          if (!("text" in piece) || !hasKeyword(piece.text) || !stringScriptProblem(piece.text)) return;
          const after = pieces[i + 1];
          for (const finding of bodyJudge().judge(queryBodies(piece.text, role, operator, after && "hole" in after ? after.hole : undefined), site))
            keepBody(finding);
        });
        for (const script of reading.scripts) for (const finding of bodyJudge().runtime(script.pieces, site, script.spelled)) keepBody(finding);
        if (unknown) for (const finding of bodyJudge().names(piecesTexts(pieces), site)) keepBody(finding);
      }
      if (spelled.length > 0) for (const finding of bodyJudge().names([spelled], site)) keepBody(finding);
      if (reading.dynamic && !dynamicInfos.has(start)) {
        dynamicInfos.set(start, {
          rule: "CALL-SCRIPT-INCLUDE",
          action: "info",
          resolve: "fix",
          line,
          column,
          snippet: site.snippet,
          message: `${call.what} names a dynamic filter (the DYNAMIC operator), whose script the instance runs when the query runs; the analyzer does not see what that script does, as with a script include's call.`,
          confidence: "medium",
        });
      }
    });
  }

  // Step 4 (the lead's, from B-513's sweep): a `javascript:` value's script that the script spells
  // across operands a `+` joins is read as one text, on both sides of a literal's end, as the parsed
  // path reads it: B-018 judges the chain's parts as one string, and the never list reads each
  // value's script of its known text whole, and past text built at run time between the literals the
  // known parts after that text, as a condition's parts are read above. A chain is read where it may
  // spell a `javascript:`: across its own operands' known texts (literals, templates, decoded calls,
  // variables the scan follows), or in a literal, a template, a decoded call or such a chain inside
  // it, whose operand may then start a value's script. Past MAX_JOIN_NESTING such chains inside one
  // another, one is refused unread, so each character is read by at most that many chains.
  {
    const keywordAt = [
      ...strings.filter((s) => hasKeyword(s.value)).map((s) => s.start),
      ...templates.filter((t) => t.quasis.some(hasKeyword)).map((t) => t.start),
      ...decodedList.filter((d) => hasKeyword(d.value)).map((d) => d.start),
    ].sort((x, y) => x - y);
    /** Whether `list`, sorted, holds an offset within `a…b`. */
    const anyWithin = (list: readonly number[], a: number, b: number): boolean => {
      let [lo, hi] = [0, list.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid]! < a) lo = mid + 1;
        else hi = mid;
      }
      return lo < list.length && list[lo]! < b;
    };
    const variableParts = new Map<string, QueryPiece[]>();
    const variableOf = (a: number, b: number): QueryPiece[] | undefined => {
      const name = /^[A-Za-z_$]/.test(m[a] ?? "") ? wordAt(a) : undefined;
      if (name === undefined || a + name.length !== b) return undefined;
      let parts = variableParts.get(name);
      if (!parts) variableParts.set(name, (parts = joinPieces(variablePieces(name, 1))));
      return parts;
    };
    /** An operand's known text: a literal, a template with no `${…}`, a decoded call, a variable the scan follows to one text, in parentheses too. */
    const operandText = (from: number, to: number): string | undefined => {
      let [a, b] = [from, to];
      for (let i = 0; i < MAX_GROUPS && m[a] === "(" && closeOf[a] === b - 1; i++) [a, b] = [skip(a + 1), back(b - 2) + 1];
      if (a >= b) return undefined;
      const s = stringAt.get(a);
      if (s && s.end === b) return s.value;
      const t = templateAt.get(a);
      if (t && t.end === b && t.holes.length === 0) return t.quasis[0] ?? "";
      const d = decodedAt.get(a);
      if (d && d.end === b) return d.value;
      const parts = variableOf(a, b);
      const only = parts?.length === 1 ? parts[0] : undefined;
      return only && "text" in only ? only.text : undefined;
    };
    /** Whether a chain's own operands spell a `javascript:`: their known texts joined where they stand side by side, or a variable's parts. */
    const spellsOwn = (operands: ReadonlyArray<[number, number]>): boolean => {
      let run = "";
      for (const [a, b] of operands) {
        const text = operandText(a, b);
        if (text !== undefined) {
          run += text;
          continue;
        }
        if (hasKeyword(run) || variableOf(a, b)?.some((piece) => ("text" in piece ? hasKeyword(piece.text) : (piece.texts ?? []).some(hasKeyword))))
          return true;
        run = "";
      }
      return hasKeyword(run);
    };
    const chains = plusChains().map((operands) => ({ operands, start: operands[0]![0], end: operands[operands.length - 1]![1] }));
    const own = chains
      .filter((chain) => spellsOwn(chain.operands))
      .map((chain) => chain.start)
      .sort((x, y) => x - y);
    const spelling = chains
      .filter((chain) => anyWithin(own, chain.start, chain.end) || anyWithin(keywordAt, chain.start, chain.end))
      .sort((x, y) => x.start - y.start || y.end - x.end);
    /** A chain's site, its snippet read only for a finding: a line's snippet costs the line's length. */
    const siteOf = (at: number): { line: number; column: number; snippet: string } => {
      const { line, column } = source.positionAt(at);
      let snippet: string | undefined;
      return {
        line,
        column,
        get snippet(): string {
          return (snippet ??= source.snippet(line, column));
        },
      };
    };
    const unfollowedLines = new Set<number>();
    // The literals a script's long operand holds, which the never list reads by name once: a later
    // chain's operand no longer holds them, so chains inside one another read each once.
    const readOnce = { strings: freeOf(strings.length), templates: freeOf(templates.length), decoded: freeOf(decodedList.length) };
    const held = new Map<QueryPiece, () => void>();
    /**
     * An operand's parts: a literal, a template or a decoded call, in parentheses too, or an operand
     * as long as MAX_OPERAND at most, as a condition's are read; a longer one is text built at run
     * time that may hold the literals in it that no script has handed the never list yet, read
     * without its structure, as a chain inside it is read on its own.
     */
    const operandParts = (from: number, to: number): QueryPiece[] => {
      let [a, b] = [from, to];
      for (let i = 0; i < MAX_GROUPS && m[a] === "(" && closeOf[a] === b - 1; i++) [a, b] = [skip(a + 1), back(b - 2) + 1];
      if (a >= b) return [];
      if (stringAt.get(a)?.end === b || templateAt.get(a)?.end === b || decodedAt.get(a)?.end === b || b - a <= MAX_OPERAND) return conditionPieces(a, b, 1);
      const texts: string[] = [];
      const taken: Array<[Int32Array, number]> = [];
      const take = (next: Int32Array, i: number, ...values: string[]): void => {
        texts.push(...values);
        taken.push([next, i]);
      };
      eachWithin(strings, readOnce.strings, a, b, true, (lit, i) => take(readOnce.strings, i, lit.value));
      eachWithin(templates, readOnce.templates, a, b, true, (t, i) => take(readOnce.templates, i, ...t.quasis));
      eachWithin(decodedList, readOnce.decoded, a, b, true, (d, i) => take(readOnce.decoded, i, d.value));
      const piece: QueryPiece = { hole: "any", unknown: true, texts };
      held.set(piece, () => {
        for (const [next, i] of taken) next[i] = i + 1;
      });
      return [piece];
    };
    // The ends of the chains that hold the next one, outer ones first.
    const holding: number[] = [];
    for (const chain of spelling) {
      while (holding.length > 0 && holding[holding.length - 1]! <= chain.start) holding.pop();
      const depth = holding.length;
      holding.push(chain.end);
      const site = siteOf(chain.start);
      const { line } = site;
      if (depth >= MAX_JOIN_NESTING) {
        if (!unfollowedLines.has(line)) {
          unfollowedLines.add(line);
          keepBody(bodyJudge().unfollowed(site, `The scan stopped reading operands that \`+\` joins inside more than ${MAX_JOIN_NESTING} such joins`));
        }
        continue;
      }
      const keywordParts = new Set<QueryPiece>();
      const parts: QueryPiece[] = [];
      for (const [a, b] of chain.operands) {
        const operand = operandParts(a, b);
        if (anyWithin(keywordAt, a, b) || anyWithin(own, a, b)) for (const piece of operand) if ("hole" in piece) keywordParts.add(piece);
        parts.push(...operand);
      }
      /** Reads a script: the literals of its long operands are read now, and no later chain's part holds them again. */
      const read = (script: QueryPiece[], spelled: boolean): void => {
        for (const piece of script) held.get(piece)?.();
        for (const finding of bodyJudge().runtime(script, site, spelled)) keepBody(finding);
      };
      const pieces = joinPieces(parts);
      const problem = sequenceProblem(pieces, "either", { boundaries: true });
      if (problem && !queryHitLines().has(line)) {
        hit(chain.start, QUERY_SCRIPT_RULE, "Operands joined by `+`", `${problem.problem}; if they reach a query, ${QUERY_SCRIPT_WHY}`);
        queryHitLines().add(line);
      }
      // Each script from its start to where it ends; one that starts within an earlier one reads
      // nothing more, as a condition's are read (review rounds 4 and 5).
      let spelledTo = 0;
      let readTo = 0;
      pieces.forEach((piece, i) => {
        const next = pieces[i + 1];
        if ("text" in piece) {
          if (!hasKeyword(piece.text)) return;
          if (opensValueScript(piece.text)) valueAtRunTime = true;
          const follower = next && "hole" in next ? next.hole : undefined;
          // As a literal's are: where the text does not pass whole.
          if (stringScriptProblem(piece.text))
            for (const finding of bodyJudge().judge(queryBodies(piece.text, "either", undefined, follower), site)) keepBody(finding);
          if (follower === undefined || i < spelledTo) return;
          let rest: QueryPiece[] | undefined;
          for (const body of queryBodies(piece.text, "either", undefined, "any") ?? []) {
            if (!body.open) continue;
            rest ??= scriptRest(pieces, i + 1, "either", undefined);
            read([{ text: body.body }, ...rest], true);
          }
          if (rest) {
            valueAtRunTime = true;
            readTo = Math.max(readTo, (spelledTo = i + rest.length));
          }
        } else if (next && i >= readTo && (keywordParts.has(piece) || (piece.texts ?? []).some(hasKeyword))) {
          // A part that may hold a spelled javascript: may start a value's script that the known parts after it go on with.
          const rest = scriptRest(pieces, i + 1, "either", undefined);
          readTo = i + rest.length;
          valueAtRunTime = true;
          // A variable's text held past MAX_OPERAND characters (finding 6): a never-list name it may end is read as
          // spelled with the known text after it.
          read([piece, ...rest], cutPieces.has(piece));
        }
      });
    }
  }

  // FIX-156's step 6 (the lead's call of 23:50, 2026-12-17): a value's script that runs to its string's end goes on with
  // what the script appends to its variable (`q += x`), read in order by the scan's name reader (scan-names.ts); and in
  // a script that spells such a value, every literal of the script is judged as a known part after text built at run
  // time, as what the value is appended or joined to (through a list, a member, a call's result) may be any of them
  // (value-growth.ts). Where the first such value stands: its literal, template, pattern or decoded call, or one that
  // may spell the keyword with the part next to it (review round 10's finding 3), else the first literal of the joined
  // ones that spell it.
  // Review round 13's finding 3: the decodings step 6 reads are a known text's `split` then `join` too, as the walk's
  // reader folds it (the scan's other readings keep their own).
  const stepFolds = decodedCalls(true);
  const stepFoldList = [...stepFolds.values()].sort((x, y) => x.start - y.start);
  // Review round 13's finding 2: where the script's texts, its `--file` texts too, may spell `javascript:` across parts,
  // however few of its characters each holds, a text that may start or complete it so is one too, as an edge is.
  const chains = keywordChains([
    ...strings.map((s) => s.value),
    ...templates.flatMap((t) => t.quasis),
    ...regexes.map((r) => r.pattern),
    ...stepFoldList.map((d) => d.value),
    ...Object.values(options.files ?? {}),
  ]);
  const opens = (text: string): boolean => opensKeyword(text) || (chains !== undefined && chainsAt(chains, text));
  const firstOpen = [
    ...strings.filter((s) => opens(s.value)),
    ...templates.filter((t) => t.quasis.some(opens)),
    ...regexes.filter((r) => opens(r.pattern)),
    ...stepFoldList.filter((d) => opens(d.value)),
  ].reduce((first, at) => Math.min(first, at.start), Infinity);
  const joinedOpen = firstOpen === Infinity && joinedStrings().some(opensValueScript) ? strings.find((s) => hasKeyword(s.value))?.start : undefined;
  // Its fold of FIX-NEW-file-value-continued (OD-77 E17-Q1, the lane lead's call of 03:25, 2026-12-18): where a --file
  // text holds such a value and the script reads its parameters, the scan cannot tell what the script appends to or
  // joins with what the read gives: X at the first read, and every part built at run time of what the script appends to
  // is read as each such text too, beside every literal by name.
  const openFiles = Object.values(options.files ?? {}).filter((text) => opensValueScript(text) || (chains !== undefined && chainsAt(chains, text)));
  const parameterRead = openFiles.length > 0 ? PARAMETER_READ.exec(m)?.index : undefined;
  if (parameterRead !== undefined) {
    hit(
      parameterRead,
      QUERY_SCRIPT_RULE,
      "A read of the run's parameters, where a --file text holds a javascript: value whose script runs to the end of the text,",
      `the scan cannot tell what the script appends to it or joins with it; if it reaches a query, ${QUERY_SCRIPT_WHY}`,
    );
  }
  if (firstOpen !== Infinity || joinedOpen !== undefined || parameterRead !== undefined) {
    const at = firstOpen !== Infinity ? firstOpen : (joinedOpen ?? parameterRead!);
    const { line, column } = source.positionAt(at);
    const grown = [...m.matchAll(GROWN)].map((match) => match.index);
    // Review round 12's finding 2: a decoding the scan's folds read (character codes, a fully escaped `unescape`), as
    // plusChains reads it, is an added text too: in order where a `+=` grows a value, and among the known parts and the
    // pairing below. One whose function the script may have replaced is that text or text built at run time.
    const decodedName = (d: Decoded): SpelledName => (d.kept ? textName(d.value) : { kind: "choice", of: [textName(d.value), UNKNOWN_NAME] });
    const foldDecoded: ScannedFold = (k) => {
      const d = stepFolds.get(k);
      return d ? { name: decodedName(d), end: d.end } : undefined;
    };
    // Every literal of such a script is judged as a known part after text built at run time, as code where it parses
    // and by name, as what the value is appended or joined to may be any of them (review round 10's finding 1); and
    // where what a `+=` grows does not pass, B-018's refusal (finding 5).
    judgeGrowth({
      judge: bodyJudge(),
      values: scannedNames(masked, grown, foldDecoded).map((name) => ({ name })),
      seeds: [],
      site: { line, column, snippet: source.snippet(line, column) },
      parts: [...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...stepFoldList.map((d) => d.value)],
      ...(parameterRead !== undefined ? { runTime: { texts: openFiles, seeds: true } } : {}),
      ...(chains ? { chains } : {}),
      flag: (_, problem) =>
        hit(
          at,
          QUERY_SCRIPT_RULE,
          "What the script appends to a javascript: value's script that runs to the end of its string",
          `${problem.problem}; if it reaches a query, ${QUERY_SCRIPT_WHY}`,
        ),
      report: keepBody,
    });
    // Review round 10's finding 2 on the scan, which reads no list, fill or member's append in order: in a script that
    // has such a form (UNORDERED), such a value's script may go on into any literal of the script, and one that holds
    // code it cannot parse alone (a parenthesis; a construct only the instance's engine parses) is judged right after it,
    // as code where the joined script parses, and refused unread where it does not, as FIX-113 refuses a value's script
    // that does not parse; but where it only ends early, text built at run time may go on after it (point 4). A literal
    // that parses alone is read as a known part above, and an allow-listed helper's script is no such value's (B1).
    // Past MAX_GROWTH_ALTERNATIVES such pairs, the script is refused unread.
    const literals = [...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis)];
    const opened = !UNORDERED.test(m)
      ? []
      : [...literals, ...openFiles]
          .filter(opensValueScript)
          .flatMap((text) => (queryBodies(text, "either", undefined, "any") ?? []).filter((body) => body.open && !queryScriptVerdict(body.body).ok))
          .map((body) => body.body);
    // A literal that holds such code, or a value's text whose text before its own script does (finding 2's second value);
    // a decoding the scan's folds read too (review round 12's finding 2), as what such a script may go on into.
    const code = [
      ...new Set(
        [...literals, ...stepFoldList.map((d) => d.value)].filter(
          (text) => outsideScripts(text).includes("(") && parseStop(outsideScripts(text)) !== undefined,
        ),
      ),
    ];
    const site = { line, column, snippet: source.snippet(line, column) };
    if (opened.length * code.length > MAX_GROWTH_ALTERNATIVES) {
      keepBody(
        bodyJudge().unfollowed(
          site,
          `The text scan stopped reading what the script goes on with after a javascript: value's script that runs to the end of its string (more than ${MAX_GROWTH_ALTERNATIVES} literals after such scripts)`,
        ),
      );
    } else {
      for (const body of [...new Set(opened)])
        for (const text of code) {
          const joined = body + text;
          for (const finding of bodyJudge().judge([{ body: joined, runs: true, open: parseStop(joined) === "end" }], site)) keepBody(finding);
        }
    }
  }

  let literal = 0;
  for (const match of keywordMatches(source.text)) {
    while (literal < strings.length && strings[literal]!.end <= match.start) literal++;
    const s = strings[literal];
    if (s && s.start < match.start) continue;
    const rest = source.text.slice(match.end, match.end + SHOWN_REST).split(/[\n\r\u2028\u2029]/)[0] ?? "";
    const what = `\`${shownScript(source.text.slice(match.start, match.end) + rest)}\``;
    hit(
      match.start,
      QUERY_SCRIPT_RULE,
      `${what} outside a string literal the scan reads`,
      `the scan cannot tell which string holds it; if it reaches a query, ${QUERY_SCRIPT_WHY}`,
    );
    // An E4X literal, a literal the scan misread, a comment, a regular expression, a template: the
    // never list cannot read the script it may hold (FIX-113). The masker chooses a regular
    // expression's start by the token before it, and a misread there shifts the literals after it,
    // which no list of the forms Rhino reads otherwise can rule out (review rounds 2 and 3). A
    // string literal's scripts are read above, within the bounds the masker reads
    // (FIX-NEW-scan-misread-literal-exemption).
    const { line, column } = source.positionAt(match.start);
    keepBody(bodyJudge().unread({ line, column, snippet: source.snippet(line, column) }, what));
  }

  /** A literal that is a whole argument of a query's condition, of a `gs` log call or of the plugin manager's `isActive` (B-946 review round 1). */
  function dataArgument(s: StringLiteral): boolean {
    const before = back(s.start - 1);
    const after = m[skip(s.end)];
    if ((m[before] !== "(" && m[before] !== ",") || (after !== ")" && after !== ",")) return false;
    const paren = m[before] === "(" ? before : openParen(before - 1);
    if (paren === undefined) return false;
    if (/\bGlidePluginManager\s*\(\s*\)\s*\.\s*isActive\s*$/.test(m.slice(Math.max(0, paren - 128), paren))) return true;
    const name = receiverBefore(paren);
    if (name === undefined) return false;
    if (/\.(?:addQuery|addOrCondition|where|orWhere)$/.test(name)) return true;
    const global = stripGlobal(name);
    return global.startsWith("gs.") && ALONE_CALLS.has(global) && usedOnlyToCall("gs");
  }

  // The records a write's references name (B-946 review round 1): the scan knows no reference's
  // table, so a field a row names, or one it cannot read, refuses the script.
  const reached = scanReferenceWrites({
    masked: m,
    strings,
    joined: joinedLiterals(),
    texts: templates.flatMap((t) => t.quasis.map((value) => ({ start: t.start, value }))),
    hasWith,
    decode: decodeEscapes,
    skip,
    back,
    argumentEnd,
  });
  if (reached) {
    const rows = new Map<string, { h: ReturnType<typeof neverFieldNameHits>[number]; fields: string[] }>();
    for (const name of [...reached.fields, ...(reached.unread ? [undefined] : [])]) {
      for (const h of neverFieldNameHits(name, REFERENCE_OPS, place)) {
        const row = rows.get(h.row.rule) ?? { h, fields: [] };
        if (name !== undefined) row.fields.push(name);
        rows.set(h.row.rule, row);
      }
    }
    for (const { h, fields } of rows.values()) hit(reached.at, h.row.rule, reached.what, neverReferenceEffect(h, fields));
  }

  // The operations of a key-management namespace (B-946): each use the scan does not read as one
  // whose name holds none of the matcher's words (`new sn_kmf_ns.KMFCryptoOperation(m, 'LITERAL')`).
  const keyManagement = scanKeyManagement({
    masked: m,
    strings,
    joined: joinedLiterals(),
    texts: templates.flatMap((t) => t.quasis.map((value) => ({ start: t.start, value }))),
    isData: dataArgument,
    decode: decodeEscapes,
    skip,
  });
  for (const use of keyManagement.uses) hit(use.at, use.hit.row.rule, use.hit.pattern, neverNamespaceEffect(use.hit, use.how, use.read));

  // The name of a method of a call matcher on every receiver (`'setCurrentApplicationId'`), a whole
  // argument of a call other than a query, a string test, a record's getter or a `gs` log call:
  // handed to code that may read that member of what it is given and call it (FIX-112).
  for (const s of strings) {
    if (!METHOD_NAME.test(s.value)) continue;
    const h = neverCallHit(undefined, s.value);
    const before = m[back(s.start - 1)];
    const after = m[skip(s.end)];
    if (!h || (before !== "(" && before !== ",") || (after !== ")" && after !== ",") || alone(s)) continue;
    hit(s.start, h.row.rule, `'${s.value}' handed to a call`, neverCallEffect(h, "a name handed to code the scan cannot follow, which may read and call it"));
  }

  // The whole text, in every decoding the engine may apply (FIX-153): escapes decoded, comments
  // kept, literals joined by `+` or `.concat`, a template's literal holes. A write method's name
  // anywhere gives its tier, whatever the scan reads as its receiver or call form, and the never
  // list's names and switches found there are never-blocked. This only adds findings: the finer
  // reading above is not consulted and never removes one.
  {
    const decoded = decodeWithOffsets(source.text);
    const lineOf = (offset: number): number => source.positionAt(offset).line;
    // A finding on a known table answers for that table only (B-260): one found here names none, and is not left out for it.
    const general = [...hits.values()].filter((h) => h.table === undefined || NEVER_RULES.has(h.rule));
    const seen = new Set(general.map((h) => `${lineOf(h.offset)}|${h.rule}`));
    for (const f of bodyFindings.values()) seen.add(`${f.line}|${f.rule}`);
    const add = (offset: number, rule: string, what: string, effect: string): void => {
      const key = `${lineOf(offset)}|${rule}`;
      if (seen.has(key)) return;
      seen.add(key);
      hit(offset, rule, what, effect);
    };
    // A rule the finer reading found already is the tier of the script; a second finding of it adds none.
    const judgedAt = new Set([...hits.values()].map((h) => h.offset));
    const ruleSeen = new Set(general.map((h) => h.rule));
    const rawOffset = (index: number): number => decoded.at[index] ?? 0;
    // A name in a comment the masker read is no mention of it (the finer reading's pinned verdict): the names the never list reads come from the text without its comments.
    // A `<` followed by what opens an XML literal (a name, `>`, `!`, `?`, `{`, `/`), wherever a value may start: no context is trusted.
    const XML_LITERAL_START = /<[A-Za-z_>!?{/]/;
    // Only a comment of plain words is blanked: one that holds a call, an assignment or a statement end may be code the masker misread (a regex it took for a division opens a fake comment).
    // A comment counts as one only where it starts its line (a fake one a misread opens starts inside a regular expression, after its `[`, `\\` or the like).
    // Where the masker flagged a slash it may have read otherwise than the engine, or where the text holds an XML literal (its text opens a fake comment), no comment is trusted: a fake one may hold plain words only.
    const plainComments =
      masked.ambiguousSlash === true || XML_LITERAL_START.test(masked.text)
        ? []
        : masked.comments.filter(
            (c) => /(?:^|\n)[ \t]*$/.test(source.text.slice(Math.max(0, c.start - 200), c.start)) && !/[();={}]/.test(source.text.slice(c.start, c.end)),
          );
    const uncommented = [...decoded.text];
    {
      let c = 0;
      for (let i = 0; i < uncommented.length; i++) {
        const at = decoded.at[i] ?? 0;
        while (c < plainComments.length && plainComments[c]!.end <= at) c++;
        if (plainComments[c] !== undefined && plainComments[c]!.start <= at) uncommented[i] = " ";
      }
    }
    const wordTexts = [uncommented.join(""), joinLiterals(uncommented.join(""))];
    const writeOps = new Set<NeverOp>();
    let writeAt: number | undefined;
    // A write method gives a never-list table, property or preference its write where its name stands
    // outside a string literal the masker read (code, comments, regular expressions, templates: what
    // a misread blanked is there too) or is a whole literal. It gives its tier only where the text
    // can run it: not in a comment, a template or a sentence of a string.
    const writeWords = new Map<string, { offset: number; code: boolean; built: boolean }>();
    /** The first place of each word in code that no finding stands at (B-260). */
    const unjudgedAt = new Map<string, number>();
    const writeWord = (word: string, offset: number, code: boolean, built = false): void => {
      if (code && !judgedAt.has(offset) && !unjudgedAt.has(word)) unjudgedAt.set(word, offset);
      const known = writeWords.get(word);
      if (!known) writeWords.set(word, { offset, code, built });
      else writeWords.set(word, { offset: known.code || !code ? known.offset : offset, code: known.code || code, built: known.built || built });
    };
    const blank = [...masked.comments, ...templates].sort((x, y) => x.start - y.start);
    let next = 0;
    let inBlank = 0;
    // The words a name of the never list may be read from: outside a string (a string's sentence or a name handed to a log call is the finer reading's), in the code an exec sink runs, or built by a join.
    const switchWords = new Map<string, number>();
    const builtWords = new Set<string>();
    const execSink = /\b(?:eval|Function|evaluateString|evaluateScript)\b/.test(decoded.text);
    for (const w of decoded.text.matchAll(METHOD_WORD)) {
      const at = rawOffset(w.index);
      while (next < strings.length && strings[next]!.end <= at) next++;
      // A string handed to eval or a Function constructor is code: with such a sink named, a word in a string or a template counts as code.
      const inString = strings[next] !== undefined && strings[next]!.start <= at;
      if (!inString || execSink) if (!switchWords.has(w[0])) switchWords.set(w[0], at);
      if (!execSink && inString) {
        // A whole literal whose escapes the masker read as digits (a legacy octal one) is a name once decoded.
        const lit = strings[next]!;
        const before = decoded.text[w.index - 1];
        if (
          (before === "'" || before === '"') &&
          decoded.text[w.index + w[0].length] === before &&
          rawOffset(w.index - 1) === lit.start &&
          rawOffset(w.index + w[0].length) === lit.end - 1
        )
          writeWord(w[0], lit.start, true);
        continue;
      }
      while (inBlank < blank.length && blank[inBlank]!.end <= at) inBlank++;
      writeWord(w[0], at, execSink || blank[inBlank] === undefined || blank[inBlank]!.start > at);
    }
    for (const lit of strings) if (METHOD_NAME.test(lit.value)) writeWord(lit.value, lit.start, true);
    for (const lit of joinedLiterals()) {
      if (!METHOD_NAME.test(lit.value)) continue;
      writeWord(lit.value, lit.start, true, true);
      if (!switchWords.has(lit.value)) switchWords.set(lit.value, lit.start);
      builtWords.add(lit.value);
    }
    for (const [word, { offset, code, built }] of writeWords) {
      if (PLAIN_MEMBERS.has(word) && !built) continue;
      for (const entry of lookupBareMethod(word, namesClass)) {
        if (entry.rule === null && !entry.dml) continue;
        if (!entry.dml && !entry.rule?.startsWith("WRITE")) continue;
        if (entry.method.endsWith("*") && !namesClass(entry.class)) continue;
        writeAt = Math.min(writeAt ?? offset, offset);
        const ops = entry.dml ? neverMethodOps(word) : NEVER_OPS;
        for (const op of ops) writeOps.add(op);
        const tiered = code && (entry.dml || entry.rule === "WRITE-SCHEMA" || namesClass(entry.class));
        const tierAt = judgedAt.has(offset) ? unjudgedAt.get(word) : offset;
        if (tiered && entry.rule !== null && !ruleSeen.has(entry.rule) && tierAt !== undefined) add(tierAt, entry.rule, `${word} (named)`, entry.effect);
      }
    }
    for (const [word, offset] of switchWords) {
      const switchHit = neverCallHit(undefined, word);
      if (switchHit) add(offset, switchHit.row.rule, `${word} (named)`, neverCallEffect(switchHit, "its name stands in the text, in some decoding"));
      const namespace = keyManagement.named ? undefined : neverNamespaceHit(word);
      if (namespace) add(offset, namespace.row.rule, word, neverNamespaceEffect(namespace, "where the scan cannot read the operation", false));
    }
    const named = neverNamesIn(wordTexts, place);
    for (const h of named.calls) {
      const cls = h.pattern.slice(0, h.pattern.lastIndexOf("."));
      for (const [word, offset] of switchWords) {
        if (PLAIN_MEMBERS.has(word) && !builtWords.has(word)) continue;
        const call = neverCallHit(cls, word);
        if (call && !call.pattern.startsWith("*.") && !call.pattern.endsWith(".*"))
          add(offset, call.row.rule, `${word} (named)`, neverCallEffect(call, `its class and its name both stand in the text, in some decoding`));
      }
    }
    if (writeOps.size > 0) {
      const at = writeAt ?? 0;
      for (const h of named.tables) if (h.matcher.ops.some((op) => writeOps.has(op))) add(at, h.row.rule, "a write method (named)", neverNamedEffect(h));
      // FIX-287: a part of the MFA row's the finer reading's text does not hold, found in a decoding.
      let part: string | undefined;
      if (heldPart() === undefined) {
        const blanked = blankTableNames(uncommented, rawOffset).join("");
        part = neverExtensionPartInScript([blanked, joinLiterals(blanked)], [], place);
      }
      if (part !== undefined)
        for (const op of writeOps)
          for (const h of neverHierarchyUnknownHits(null, op, place))
            add(at, h.row.rule, "a write method (named)", neverHierarchyEffect([...writeOps], null, h, part));
      for (const h of named.properties) add(at, h.row.rule, "a write method (named)", neverNamedEffect(h));
      for (const h of named.preferences) add(at, h.row.rule, "a write method (named)", neverNamedEffect(h));
    }
  }

  // PERF-HUGE-TABLE (FIX-006): a huge table named in a literal, with no window the scan can tie to its queries (FIX-125).
  const literals = [
    ...strings,
    ...joinedLiterals(),
    ...templates.filter((t) => t.holes.length === 0 && t.quasis.length === 1).map((t) => ({ start: t.start, end: t.end, value: t.quasis[0]! })),
  ].sort((a, b) => a.start - b.start);
  const structure = structureOf();
  const heavy = hugeTableTextFinding(source, literals, () =>
    windowedTables(structure, { raw: options.raw === true, opaque: mayRename, helper: windowHelperCall() }),
  );

  // CORR-UPDATE-UNLOADED (FIX-088): a write on a record no call in the text loads.
  const unloaded = unloadedWrites(structure, { helper: helperInDoubt() }).map((write) => {
    const { line, column } = source.positionAt(write.offset);
    return unloadedScanFinding(write, { line, column }, source.snippet(line, column));
  });

  // EXEC-UNMODELED (FIX-152): the forms of the class the text shows, tier X; in a script whose text,
  // in any decoding the scan reads, can name a never-list target, each row it can name, refused on
  // every profile (never-text.ts).
  const unmodeled = unmodeledScan({
    masked,
    ownFunctions,
    assigned: (variable) => assignedAt.get(variable)?.map((at) => m.slice(at, at + 64)),
    assignedAt: (variable) => assignedAt.get(variable),
    raw: options.raw === true,
    unlisted: unlistedMethodOf,
    classesOf: (variable) => {
      const assigned = variables.get(variable);
      if (!assigned) return undefined;
      const names = [...assigned.values()].map((r) => r.name);
      return names.every((name) => name !== undefined) ? (names as string[]) : undefined;
    },
  });
  for (const form of unmodeled) hit(form.offset, UNMODELED_RULE, form.what, UNMODELED_SCAN_EFFECT);
  const first = unmodeled[0];
  if (first) {
    // FIX-153's decoding of the whole text (every escape decoded, comments kept, literals joined): what it reads, the text test reads.
    const whole = decodeWithOffsets(source.text).text;
    const texts = [
      source.text,
      whole,
      joinLiterals(whole),
      ...strings.map((s) => s.value),
      ...templates.flatMap((t) => t.quasis),
      ...joinedStrings(),
      ...escapedWords,
      ...decodedTexts(masked),
      ...Object.values(options.files ?? {}),
    ];
    // One refusal per row: a row the scan's own checks refuse already is not repeated.
    const refused = new Set([...hits.values()].map((h) => h.rule));
    // A decoding the scan cannot fold names every target in a script of the class (FIX-152 rounds 3 and 4).
    // Where every form is one only decodings the script's own text and a value read at run time both reach make, such a
    // decoding spells nothing (the lead's call on decodings: the straddle's X, never only by a whole name beside it).
    const mixedSilent = unmodeled.every((form) => form.mixed === true);
    const spellings = [...partialSpellings(masked, mixedSilent), ...unmodeled.flatMap((form) => (form.spelling ? [form.spelling] : []))];
    for (const h of neverTextHits(texts, spellings))
      if (!refused.has(h.rule))
        hit(first.offset, h.rule, first.what, `a form the scan does not model, in a script whose text ${h.what}: ${neverRowWhat(h.rule)}`);
  }

  // The sys_ids the scripts of the script's javascript: values hold, where they write a table of a
  // control's named records, which they run inside the run, after before() (FIX-273).
  const bodyKeys = judge?.targets?.recordKeys ?? [];
  if (bodyKeys.length > 0) sink.recordKeys = [...new Set([...(sink.recordKeys ?? []), ...bodyKeys])];

  const findings: Finding[] = [
    ...internals.sort((a, b) => a.line - b.line || a.column - b.column),
    ...[...hits.values()]
      .sort((a, b) => a.offset - b.offset)
      .map((h): Finding => {
        const { line, column } = source.positionAt(h.offset);
        const never = NEVER_RULES.has(h.rule);
        // Outside a frame an untied write is refused whatever the flags (FIX-159); in one it is the never list's row.
        const untied = h.rule === UNRESOLVED_TABLE_RULE && !options.frame;
        return {
          rule: h.rule,
          action: "block",
          resolve: never || untied ? "none" : "approve",
          line,
          column,
          snippet: source.snippet(line, column),
          message: `${h.what}: ${h.effects.join("; or ")}. The script does not parse, so a text scan found this; ` + "fix the syntax for an exact check.",
          ...(h.fix ? { fix: h.fix } : {}),
          confidence: "medium",
          ...(never ? { never: true as const } : {}),
          ...(h.table !== undefined ? { table: h.table } : {}),
        };
      }),
    ...bodyFindings.values(),
    ...dynamicInfos.values(),
    ...[...unverifiedInfos.values()].filter((f) => !queryHitLines().has(f.line)),
    ...unloaded,
    ...(heavy ? [heavy] : []),
  ];
  // FIX-156 review round 1: a javascript: value's script that text built at run time continues may
  // replace any of the script's code: the never list's findings of a scan that trusts none of it
  // count too, and so do the sys_ids it hands before() (FIX-273).
  if (valueAtRunTime && !options.distrust) {
    const distrustedKeys: { recordKeys?: string[] } = {};
    findings.push(...distrustedNever(findings, fallbackFindings(source, { ...options, distrust: true }, distrustedKeys)));
    if (distrustedKeys.recordKeys) sink.recordKeys = [...new Set([...(sink.recordKeys ?? []), ...distrustedKeys.recordKeys])];
  }
  return findings;
}

/**
 * The never list's findings of a judgment that trusts none of the script's code (FIX-156 review
 * round 1) that the judgment trusting it lacks, each saying why: a `javascript:` value's script
 * that text built at run time continues, which may replace that code.
 */
export function distrustedNever(found: readonly Finding[], distrusted: readonly Finding[]): Finding[] {
  const key = (f: Finding): string => `${f.rule}@${f.line}:${f.column}`;
  const known = new Set(found.filter((f) => f.never === true).map(key));
  return distrusted
    .filter((f) => f.never === true && !known.has(key(f)))
    .map((f) => ({
      ...f,
      message:
        `${f.message} (The script holds a javascript: value whose script text built at run time continues; ` +
        "that text may replace any of the script's code, so the never list trusts none of it here.)",
    }));
}

// ---------------------------------------------------------------------------------------
// Fail closed

/**
 * The finding for a crash of the analyzer (FIX-112): the walk did not complete, so the never list
 * cannot be excluded, and only the text scan, with its limits, judged the script. Like a scan that
 * fails (B-259 review round 7), it names no flag and no flag sends it (`resolve: "none"`), on every
 * profile, whatever the scan found (FIX-026 and FIX-009 named `--force --write` for a script that
 * writes).
 */
export function internalFinding(error: unknown): Finding {
  return {
    rule: ANALYZER_INTERNAL,
    action: "block",
    resolve: "none",
    line: 0,
    column: 0,
    snippet: "",
    message:
      `The analyzer failed on this script (${errorMessage(error)}), so it could not check the script against the never list, ` +
      "and no flag sends it. This is a bug in ai-4-snow, not in the script.",
  };
}

/**
 * The ANALYZER-INTERNAL finding when the text scan failed too (B-259 review round 7): nothing
 * checked the script, so it names no flag and no flag sends it (`resolve: "none"`), even where the
 * parse error beside it is one `--force` may lower. The analyzer's own failure, if any, is named
 * with it.
 */
export function scanFailedFinding(scanError: unknown, analyzerError?: unknown): Finding {
  const failed =
    analyzerError === undefined
      ? `The text scan failed on this script (${errorMessage(scanError)})`
      : `The analyzer failed on this script (${errorMessage(analyzerError)}), and so did its text scan (${errorMessage(scanError)})`;
  return {
    rule: ANALYZER_INTERNAL,
    action: "block",
    resolve: "none",
    line: 0,
    column: 0,
    snippet: "",
    message: `${failed}, so nothing checked it, and no flag sends it. This is a bug in ai-4-snow, not in the script.`,
  };
}

/**
 * The methods FIX-273 reads a record's key from, as the scan names them: filters, loads, query runs
 * and field sets, and `GlideQuery.parse`. Named where the scan reads no call of them, their arguments
 * go unread (review round 2).
 */
const SCAN_KEY_METHODS: ReadonlySet<string> = new Set([
  "get",
  "addQuery",
  "addOrCondition",
  "addCondition",
  "where",
  "orWhere",
  ...NEVER_NULL_FILTERS.keys(),
  "addEncodedQuery",
  "applyEncodedQuery",
  "query",
  "_query",
  "queryNoDomain",
  "parse",
  "setValue",
  "setDisplayValue",
  "setNewGuidValue",
  "applyTemplate",
]);
/** A record's runs of its query that take `addQuery`'s filter (FIX-273 review round 2). */
const SCAN_QUERY_RUNS: ReadonlySet<string> = new Set(["query", "_query", "queryNoDomain"]);
/** The multiple writes, made of a table the scan may spell (FIX-273). */
const SCAN_MULTIPLE_WRITES: ReadonlySet<string> = new Set(["GlideMultipleUpdate", "GlideMultipleDelete"]);
/** The text scan's findings; when the scan itself fails, an ANALYZER-INTERNAL that no flag lowers in their place (B-259 review round 7). */
export function scanOrRefuse(
  source: Source,
  options: Pick<AnalyzeOptions, "raw" | "files" | "frame" | "knowledge" | "rollback" | "unread"> = {},
): { findings: Finding[]; targets?: WriteTargets; error?: unknown } {
  try {
    // The sys_ids before() reads (FIX-273): the scan's only write targets.
    const sink: { recordKeys?: string[] } = {};
    const findings = fallbackFindings(source, options, sink);
    return sink.recordKeys ? { findings, targets: { tables: [], properties: [], recordKeys: sink.recordKeys } } : { findings };
  } catch (error) {
    return { findings: [scanFailedFinding(error)], error };
  }
}

/** The message and stack of a failure, for the history entry. */
export function internalErrorOf(error: unknown): NonNullable<Analysis["internalError"]> {
  return {
    message: errorMessage(error),
    ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
  };
}

/**
 * Runs `analyze` and turns any exception into an ANALYZER-INTERNAL analysis that no flag lowers
 * (FIX-112), with the fallback scan's findings when that scan still works; when it fails too, one
 * ANALYZER-INTERNAL that names both failures (B-259 review round 7). `internalError` carries the
 * stack for the history entry.
 */
export function analyzeFailClosed(source: Source, options: AnalyzeOptions, analyze: () => Analysis): Analysis {
  try {
    return analyze();
  } catch (error) {
    const scan = scanOrRefuse(source, {
      raw: options.raw,
      files: options.files,
      frame: options.frame,
      knowledge: options.knowledge,
      rollback: options.rollback,
      unread: options.unread,
    });
    return {
      engine: ENGINE_VERSION,
      target: { es: options.es ?? DEFAULT_ES_LEVEL },
      parsed: false,
      // The walk did not complete: an ANALYZER-INTERNAL that no flag lowers beside the text scan's
      // findings (FIX-112); when the text scan fails too, one that names both (B-259 review round 7).
      findings: scan.error === undefined ? [internalFinding(error), ...scan.findings] : [scanFailedFinding(scan.error, error)],
      internalError: internalErrorOf(error),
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

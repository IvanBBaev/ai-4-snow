// Correctness rules (reviews/07 §4.4, SAN-13). Pure: no I/O.
//
// All tier R. The rules that predict a runtime failure (CORR-UNDEFINED-VAR, CORR-BR-CONTEXT,
// CORR-CLIENT-API, CORR-NEXT-BEFORE-QUERY, CORR-AGG-NO-AGGREGATE) are escalated from warn to
// block by the policy when the script also writes (RUNTIME_FAILURE_CORR): a failure halfway
// through a write loop leaves partial changes.
//
// Without knowledge, an undeclared name that starts with a capital letter may be a script
// include, so CORR-UNDEFINED-VAR reports it only when it is a typo of a declared name; with
// `isScriptInclude` (knowledge script_includes.tsv) every unknown name is reported. Its did-you-mean
// (typoIndex) looks a name up among the declared names of a length within the distance, and in a
// deletion index once comparing them one by one costs as much, so its work grows with the names, not
// with their pairs (FIX-308). Every step of it counts: past MAX_TYPO_WORK steps it stops, and the
// script is refused unread, a certain block listed first among the blocks after the never list's and
// a frame's, never the check skipped, which would lower a typo's block to a warning.
// CORR-DOTWALK-UNKNOWN needs the knowledge's dot-walk (`walkPath`) and reports a walk through
// a field that is not a reference; a field that does not exist at all is KB-UNKNOWN-FIELD's.
// CORR-RETURN-JAVA is info: wrapper v2's replacer serialises records and elements (B-217).
// CORR-AGG-IMPLICIT-GROUP blocks a wrong answer rather than a failure, without knowledge (OD-34,
// U15): an aggregate on a field groups the rows by that field unless the script calls
// setGroup(false), so a single next() reads one group's value, not the whole result's. So does
// ordering, on any aggregate, COUNT included: orderBy() adds its field to the groups (B-031; the
// platform's documentation, not observed on an instance yet).
// CORR-UPDATE-UNLOADED (B-037) predicts a write to the wrong record: update() on a record nothing
// loaded inserts a new one. It escalates like the runtime failures, and its certain form (a record
// made in place that no load call or hand-over may reach before the write) is a block that neither
// --force nor a comment lowers.
// The CORR-UM-* rules (B-030) judge the values an updateMultiple() writes: a field set by direct
// assignment blocks (the platform asks for setValue()), a limit or window and an empty string warn.

import type {
  AnyNode,
  AssignmentExpression,
  BinaryExpression,
  CallExpression,
  CatchClause,
  Expression,
  Identifier,
  MemberExpression,
  ReturnStatement,
  WithStatement,
} from "../../../vendor/acorn/acorn.mjs";
import { scopeNamespace, serverGlobal, stripGlobal } from "../api.js";
import { calledMember, childrenOf, isFunction, isLoop, isVariableName, parentMap, staticPropertyName, type CallNode } from "../ast.js";
import { parseEncodedQuery } from "../encoded-query.js";
import { TABLE_HELPER } from "../helper-runs.js";
import { heldMethods, mayRebind, memberNameOf, methodRuns, OWN_BUILT_INS, runsOthers, type InvocationContext } from "../invocations.js";
import { A4S_MEMBERS } from "../params-trust.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { READ_ONLY_SINKS } from "../record-escapes.js";
import { everyWriteIs, type Binding, type Definition, type NameTest, type Scope, type ScopeAnalysis } from "../scope.js";
import type { Position } from "../types.js";
import { aliasedGlobalName, globalName, isUntyped, likely, mayBeOther, type Values, type ValueSet } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { leavesOf, ownCalls, type OwnCalls, type Place } from "./own-calls.js";
import { ownValues } from "./own-values.js";
import { composeRules, QUERY_BUILDING, recordTracker, unwrap, type KnowledgeHooks, type MemberUse, type RecordTracker, type RecordUse } from "./records.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const CORRECTNESS_RULES: readonly RuleDef[] = [
  { id: "CORR-UNDEFINED-VAR", tier: "R", suppressible: true },
  { id: "CORR-BR-CONTEXT", tier: "R", suppressible: true },
  { id: "CORR-CLIENT-API", tier: "R", suppressible: true },
  { id: "CORR-GS-PRINT-SCOPED", tier: "R", suppressible: true },
  { id: "CORR-RESERVED-NAME", tier: "R", suppressible: true },
  { id: "CORR-RETURN-JAVA", tier: "R", suppressible: true },
  { id: "CORR-PUSH-ELEMENT", tier: "R", suppressible: true },
  { id: "CORR-STRICT-EQ-ELEMENT", tier: "R", suppressible: true },
  { id: "CORR-NEXT-BEFORE-QUERY", tier: "R", suppressible: true },
  { id: "CORR-QUERY-ORDER", tier: "R", suppressible: true },
  { id: "CORR-AGG-NO-AGGREGATE", tier: "R", suppressible: true },
  { id: "CORR-AGG-IMPLICIT-GROUP", tier: "R", suppressible: true },
  { id: "CORR-GET-UNCHECKED", tier: "R", suppressible: true },
  { id: "CORR-UPDATE-UNLOADED", tier: "R", suppressible: true },
  { id: "CORR-UM-ASSIGN", tier: "R", suppressible: true },
  // A warning outside a frame; in one the change could reach more records than its approval names (B-947).
  {
    id: "CORR-UM-LIMIT",
    tier: "R",
    suppressible: true,
    frame: "refuse",
    frameText: {
      message: "In a story frame a change reaches the records its approval names and no others.",
      fix: "Remove the limit and the bulk update: name the records of the change, and update each one.",
    },
  },
  { id: "CORR-UM-CLEAR", tier: "R", suppressible: true },
  { id: "CORR-NO-OUTPUT", tier: "R", suppressible: true },
  { id: "CORR-EMPTY-CATCH", tier: "R", suppressible: true },
  { id: "CORR-DOTWALK-UNKNOWN", tier: "R", suppressible: true },
  // B-227: the script names the wrapper's internals. A certain block: nothing lowers it.
  { id: "META-WRAPPER-INTERNAL", tier: "R", suppressible: false },
];

export interface CorrectnessRuleOptions extends Pick<KnowledgeHooks, "isScriptInclude" | "walkPath"> {
  /** The script is posted without the wrapper (`--raw`): no `A4S`, and its names are free. */
  raw?: boolean;
  /** The target is a scoped application: `gs.print`, `gs.log`, `gs.sleep` and `Packages` fail. */
  scoped?: boolean;
  /** The record tracker this rule runs, when another rule of the same walk reads it too. */
  tracker?: RecordTracker;
}

/** Names the wrapper declares around the script (src/protocol.ts). */
export const WRAPPER_NAMES: readonly string[] = ["A4S", "__a4s", "__ai4snowResult"];

/** The wrapper's internals: its prelude object (emit, meta, the API with the write helpers) and its result slot. */
export const WRAPPER_INTERNALS: readonly string[] = ["__a4s", "__ai4snowResult"];

/**
 * META-WRAPPER-INTERNAL (B-227): a script that names the wrapper's internals reaches the write
 * helpers past the analyzer and can print the wrapper's own result, error, capped and meta
 * markers, which the CLI trusts. It is a certain block on every profile: no --force, no
 * comment and no flag lowers it.
 */
export function wrapperInternalFinding(name: string, position: Position, snippet: string): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      `${name} belongs to the run's wrapper, not to the script: through it a script could write past the analyzer ` +
      "and print the wrapper's own result and meta markers, so nothing sends a script that names it.",
    fix: name === "__ai4snowResult" ? "Return the result instead." : "Use A4S (A4S.params, A4S.count, A4S.table, …) and return the result.",
    certain: true,
  };
}

/**
 * Rhino members that reach past the script (B-227): `__parent__` a function's scope (the
 * wrapper's and the prelude's, with the markers' emitter and nonce), `__proto__` an object's
 * prototype, which it can also rewire, and `caller` the calling function (on `arguments`, the
 * caller's arguments). Whether ServiceNow's Rhino exposes `__parent__` is unobserved: B-139
 * (FIX-041); until then they block (fail closed). A Map: `__proto__` cannot key an object literal.
 */
export const SCOPE_MEMBERS: ReadonlyMap<string, string> = new Map([
  ["__parent__", "a function's scope"],
  ["__proto__", "an object's prototype"],
  ["caller", "the calling function"],
]);

/**
 * What lets a script forge the type the analyzer gives a value (FIX-041), for the message of a read
 * that the type no longer vouches for.
 */
const FORGERY =
  "it replaces or defines what the type rests on, sets a prototype, reads a property descriptor, copies into or writes by a " +
  "computed name on a value the analyzer cannot type, uses its own top-level arguments or a variable named arguments, or uses with, Proxy or Reflect";
const FORGERY_FIX =
  "or remove what lets the script forge the value's type: Object.defineProperty and the like, a __proto__ key, a copy into or a write by a " +
  "computed name on this, a parameter or a global, a replaced A4S.table, the script's own top-level arguments, with, Proxy, Reflect.";

/**
 * META-WRAPPER-INTERNAL for one of {@link SCOPE_MEMBERS}: a certain block, like a named internal.
 * `forged`: a `caller` read from a value the analyzer types, in a script that may forge the type (FIX-041).
 */
export function scopeMemberFinding(name: string, position: Position, snippet: string, forged = false): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      `.${name} reaches ${SCOPE_MEMBERS.get(name) ?? "past the script"} in Rhino, and through it the run's wrapper: a script could ` +
      "print the wrapper's own result and meta markers, which the CLI trusts, so nothing sends a script that uses it." +
      (forged ? ` The analyzer types the value it reads from, but the script may have forged that type: ${FORGERY}.` : ""),
    fix:
      name === "caller"
        ? "Pass what the function needs as an argument; for a property of your own data, use another name (row.callerName)" +
          (forged ? `, ${FORGERY_FIX}` : ".")
        : name === "__proto__"
          ? "Use Object.create() or Object.getPrototypeOf() instead."
          : "Remove it: a script needs no scope object.",
    certain: true,
  };
}

/**
 * META-WRAPPER-INTERNAL for a member read by a computed name the analyzer cannot resolve to known
 * strings (FIX-041), on a value that may be a function, `arguments` or `this`: the name may be one
 * of {@link SCOPE_MEMBERS}. A certain block, like the name itself. Why the value may be one:
 * `untyped`, the analyzer cannot type it; `forged`, it types it but the script may forge the type;
 * `scanned`, only the text scan judged the script, which cannot tell such a value from data.
 */
export function computedMemberFinding(position: Position, snippet: string, basis: "untyped" | "forged" | "scanned" = "untyped"): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      (basis === "scanned"
        ? "This reads a member by a computed name, and only a text scan judged the script (it does not parse), which cannot tell the name or what it reads from. "
        : basis === "forged"
          ? `This reads a member by a name computed at run time, from a value whose type the script may have forged (${FORGERY}), so it may be a function, arguments or this. `
          : "This reads a member by a name computed at run time, from a value that may be a function, arguments or this (the analyzer cannot type it). ") +
      "The name may be Rhino's __parent__, __proto__ or caller, which reach the run's wrapper: a script could print the wrapper's own result " +
      "and meta markers, which the CLI trusts, so nothing sends it.",
    fix:
      basis === "scanned"
        ? "Fix the syntax (Rhino-only syntax included) so the analyzer can resolve the name, or use a literal name (obj.name or obj['name'])."
        : basis === "forged"
          ? `Use a literal name (obj.name or obj['name']), ${FORGERY_FIX}`
          : "Use a literal name (obj.name or obj['name']). For data looked up by key, keep it in an object or array literal of the script's own " +
            "(var byKey = {}; byKey[key]), or read the keys of the same object in a loop (for (var k in row) { row[k]; }).",
    certain: true,
  };
}

/**
 * The run's wrapper prints its markers with these (B-227): `JSON` and `JSON.stringify`, a
 * `toJSON` on a built-in's prototype (JSON consults it), `gs.print`, and `Function.prototype.call`
 * and `apply` (the prelude's fallback without `bind`). The prelude captures them before the
 * script's first line, so a change reaches only the script's own result; changing one is a
 * certain block as well (defence in depth). `owner` is the global the member is on (`this` for
 * the global object); the description, or undefined for any other member.
 */
export function printPathMember(owner: string, name: string): string | undefined {
  if (owner === "JSON" && name === "stringify") return "JSON.stringify";
  if (owner === "this" && name === "JSON") return "JSON";
  if (owner === "gs" && name === "print") return "gs.print";
  if (owner === "Function.prototype" && (name === "call" || name === "apply")) return `Function.prototype.${name}`;
  if (owner.endsWith(".prototype") && name === "toJSON") return `${owner}.toJSON`;
  return undefined;
}

/** META-WRAPPER-INTERNAL for a change to the wrapper's print path; `through` names a define call. */
export function printPathFinding(what: string, position: Position, snippet: string, through?: string): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      `The script changes ${what}${through ? ` through ${through}` : ""}: the run's wrapper prints the markers the CLI trusts ` +
      "(result, error, meta) with it, so nothing sends a script that changes it.",
    fix: "Leave it as it is and return the value you want to see; a toJSON method on an object of your own is fine.",
    certain: true,
  };
}

/** Calls whose output reaches the run's `logs`. */
const OUTPUT_CALLS = new Set(["print", "info", "log", "warn", "error", "debug", "addInfoMessage", "addErrorMessage"]);
/** gs methods a scoped application cannot call. */
const GLOBAL_ONLY_GS = new Set(["print", "log", "sleep"]);
/** Record methods that read the loaded row. */
const ROW_READS = new Set(["next", "_next", "hasNext", "getValue", "getDisplayValue", "getUniqueValue", "getRowCount", "getAggregate"]);
/** Record methods that read a field of the row (CORR-GET-UNCHECKED). */
const FIELD_READS = new Set(["getValue", "getDisplayValue", "getUniqueValue", "getElement"]);
/** Record methods that neither load nor change the row. */
const ROW_NEUTRAL = new Set([
  "isValid",
  "isValidField",
  "isValidRecord",
  "getTableName",
  "getLabel",
  "getRecordClassName",
  "getEncodedQuery",
  "canRead",
  "getElement",
]);
/** Record methods that change the query after query(). */
const QUERY_CHANGES = new Set([
  "addQuery",
  "addEncodedQuery",
  "addNullQuery",
  "addNotNullQuery",
  "addActiveQuery",
  "addInactiveQuery",
  "orderBy",
  "orderByDesc",
  "setLimit",
  "chooseWindow",
  "addAggregate",
  "groupBy",
  "setGroup",
]);
/** GlideElement methods: a trailing one is not a dot-walk segment. */
const ELEMENT_METHODS = new Set([
  "getDisplayValue",
  "getValue",
  "toString",
  "nil",
  "changes",
  "changesFrom",
  "changesTo",
  "getRefRecord",
  "getED",
  "getLabel",
  "getName",
  "getTableName",
  "setValue",
  "setDisplayValue",
  "getChoices",
  "getChoiceValue",
  "getGlideObject",
  "getBooleanValue",
  "getHTMLValue",
  "getJournalEntry",
  "getDecryptedValue",
  "canRead",
  "canWrite",
  "hasValue",
  "length",
  "sys_id",
]);

/** Platform classes whose instances are Java objects (a script include's instance is plain JavaScript). */
const isJavaClass = (name: string): boolean => /^(global\.)?Glide/.test(name) || JAVA_CLASSES.has(name.replace(/^(global|sn_ws)\./, ""));
const JAVA_CLASSES = new Set(["XMLDocument2", "XMLNode", "RESTMessageV2", "SOAPMessageV2"]);

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

function sourceName(node: AnyNode): string {
  const n = unwrap(node);
  if (n.type === "Identifier") return n.name;
  if (n.type === "MemberExpression" && !n.computed && n.property.type === "Identifier") {
    const object = sourceName(n.object);
    return object === "" ? "" : `${object}.${n.property.name}`;
  }
  if (n.type === "CallExpression") {
    const callee = sourceName(n.callee);
    return callee === "" ? "" : `${callee}(…)`;
  }
  return "";
}

/** A name longer than this is never a typo of another: the did-you-mean compares only shorter names. */
const MAX_TYPO_NAME = 64;

/** The rows {@link editDistance} computes in, reused by every call: a longer name never reaches them. */
const DISTANCE_ROWS = [0, 1, 2].map(() => new Float64Array(MAX_TYPO_NAME + 2));
/** The rows the last {@link editDistance} computed: the did-you-mean counts them as its work (FIX-308). */
let distanceRows = 0;

/**
 * Damerau-Levenshtein distance (optimal string alignment), capped at `max + 1`, which is also the
 * answer when either name is longer than {@link MAX_TYPO_NAME}. It keeps rolling rows (the row
 * before the last too, for a transposition), computes only the cells within `max` of the
 * diagonal and stops at the first row past `max`, so memory and time stay bounded: a call allocates
 * nothing, and its time grows with the rows it computes, each `max` cells either side (FIX-308).
 */
export function editDistance(a: string, b: string, max = 2): number {
  distanceRows = 0;
  const over = max + 1;
  if (a.length > MAX_TYPO_NAME || b.length > MAX_TYPO_NAME || Math.abs(a.length - b.length) > max) return over;
  // A cell outside the band is past `max` (its distance is at least |i - j|): it reads as `over`. Of
  // the cells outside, only the one each side of a row's band is read, by that row and the next.
  let [before, previous, current] = DISTANCE_ROWS as [Float64Array, Float64Array, Float64Array];
  for (let j = 0; j <= Math.min(b.length, max + 1); j++) previous[j] = Math.min(j, over);
  for (let i = 1; i <= a.length; i++) {
    distanceRows = i;
    const low = Math.max(1, i - max);
    const high = Math.min(b.length, i + max);
    let best = Math.min(i, over);
    current[0] = best;
    if (low > 1) current[low - 1] = over;
    for (let j = low; j <= high; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2]! + 1);
      const cell = Math.min(v, over);
      current[j] = cell;
      if (cell < best) best = cell;
    }
    if (high < b.length) current[high + 1] = over;
    if (best > max) return over;
    const done = before;
    before = previous;
    previous = current;
    current = done;
  }
  return previous[b.length]!;
}

/**
 * The steps the did-you-mean may spend on one script (FIX-308), each about the time of one row of a
 * comparison ({@link editDistance}). Every loop of the check counts: a declared name taken in one, a
 * comparison one plus a step per row it computes, a lookup's class-like reading one, a key built into a
 * deletion index {@link KEY_STEPS} (which also bounds the index's memory), a key looked up
 * {@link PROBE_STEPS}, and each key a lookup's slot holds one. Past it the check stops and the script
 * is refused unread ({@link TYPO_UNREAD}): a certain CORR-UNDEFINED-VAR block that no flag or comment
 * lowers. The check is never skipped instead, which would lower a typo's block to a warning.
 */
export const MAX_TYPO_WORK = 32_000_000;

/** The did-you-mean's answer once it has spent {@link MAX_TYPO_WORK}: it did not finish, so it cannot tell. */
export const TYPO_UNREAD: unique symbol = Symbol("typo check past its bound");

/** Whether `finding` is the refusal of a did-you-mean that stopped at {@link MAX_TYPO_WORK}: CORR-UNDEFINED-VAR is certain only there. */
export const isTypoBound = (finding: { rule: string; certain?: boolean }): boolean => finding.rule === "CORR-UNDEFINED-VAR" && finding.certain === true;

/** The steps of a key built into a deletion index. */
const KEY_STEPS = 4;
/** The steps of a key looked up in a deletion index. */
const PROBE_STEPS = 2;
/** The leading characters of a name its deletion keys are made of. */
const TYPO_KEY_LENGTH = 12;
/** A length with fewer declared names is always compared name by name. */
const MIN_INDEXED = 16;

/** How many keys {@link deletionKeys} makes for a name of `length` with up to two deletions. */
const keysOf = (length: number): number => {
  const n = Math.min(length, TYPO_KEY_LENGTH);
  return 1 + n + (n * (n - 1)) / 2;
};

/** The base of the keys' polynomial hash (odd, so that a power of it is never 0 modulo 2^32), and its powers. */
const KEY_BASE = 0x01000193;
const KEY_POWERS = ((): Int32Array => {
  const powers = new Int32Array(TYPO_KEY_LENGTH + 1);
  powers[0] = 1;
  for (let k = 1; k < powers.length; k++) powers[k] = Math.imul(powers[k - 1]!, KEY_BASE);
  return powers;
})();
/** Where {@link deletionKeys} works: the hashes of a name's leading and of its trailing characters, and the keys it makes. */
const KEY_PREFIX = new Int32Array(TYPO_KEY_LENGTH + 1);
const KEY_SUFFIX = new Int32Array(TYPO_KEY_LENGTH + 1);
const KEY_SCRATCH = new Uint32Array(keysOf(TYPO_KEY_LENGTH));

/**
 * The hashes of the strings made from the first {@link TYPO_KEY_LENGTH} characters of `name` by
 * deleting at most `deletions` of them (the symmetric-delete method), sorted and each once, in the
 * first places of KEY_SCRATCH; it gives their number. The hash is polynomial modulo 2^32 (Horner:
 * h·KEY_BASE + c), so a string's leading part, the part between two deletions and its trailing part
 * combine in a few multiplications. Two names within optimal-string-alignment distance d of each other
 * have a common subsequence that leaves out at most d characters of either (an edit leaves out at most
 * one of each); cut to the same number of leading characters, it still leaves out at most d of either
 * cut. So the cuts share a string made with at most d deletions from each: a name within the distance
 * always shares a key with the name looked up, and a key that two strings share only by their hashes
 * gives a name that is compared and found too far.
 */
function deletionKeys(name: string, deletions: number): number {
  const n = Math.min(name.length, TYPO_KEY_LENGTH);
  for (let i = 0; i < n; i++) KEY_PREFIX[i + 1] = Math.imul(KEY_PREFIX[i]!, KEY_BASE) + name.charCodeAt(i);
  KEY_SUFFIX[n] = 0;
  for (let i = n - 1; i >= 0; i--) KEY_SUFFIX[i] = Math.imul(name.charCodeAt(i), KEY_POWERS[n - 1 - i]!) + KEY_SUFFIX[i + 1]!;
  let count = 0;
  KEY_SCRATCH[count++] = KEY_PREFIX[n]!;
  for (let i = 0; i < n && deletions > 0; i++) {
    KEY_SCRATCH[count++] = Math.imul(KEY_PREFIX[i]!, KEY_POWERS[n - 1 - i]!) + KEY_SUFFIX[i + 1]!;
    // `middle` is the hash of the characters between the two deletions.
    for (let j = i + 1, middle = 0; j < n && deletions > 1; j++) {
      KEY_SCRATCH[count++] = Math.imul(KEY_PREFIX[i]!, KEY_POWERS[n - 2 - i]!) + Math.imul(middle, KEY_POWERS[n - 1 - j]!) + KEY_SUFFIX[j + 1]!;
      middle = Math.imul(middle, KEY_BASE) + name.charCodeAt(j);
    }
  }
  const keys = KEY_SCRATCH.subarray(0, count).sort();
  let kept = 0;
  for (let i = 0; i < count; i++) if (kept === 0 || keys[i] !== keys[kept - 1]) keys[kept++] = keys[i]!;
  return kept;
}

/** Where a key's chain is in a deletion index of 2^`bits` slots. */
export type KeySlot = (hash: number, bits: number) => number;

/** A key's slot by Fibonacci hashing. */
const slotOf: KeySlot = (hash, bits) => Math.imul(hash, 0x9e3779b1) >>> (32 - bits);

/**
 * The deletion index of the declared names of one length: their keys chained by slot. A key is put
 * at the head of its slot's chain, so building the index costs a step per key whatever the keys; a
 * lookup walks its slot's chain, and each key it meets there, of its hash or another's, counts.
 */
interface DeletionIndex {
  /** Over 2^`bits` slots: one more than the slot's latest key; 0 is empty. */
  readonly heads: Int32Array;
  readonly bits: number;
  /** Each key's hash, its name's place among the names of the length, and one more than the key before it in its slot (0 ends). */
  readonly hashes: Uint32Array;
  readonly places: Int32Array;
  readonly next: Int32Array;
}

/** The deletion index of `names`, all of one length: their keys with up to two deletions. */
function deletionIndex(names: readonly string[], slot: KeySlot): DeletionIndex {
  const most = names.length * keysOf(names[0]!.length);
  const bits = 32 - Math.clz32(2 * most - 1);
  const [heads, hashes, places, next] = [new Int32Array(2 ** bits), new Uint32Array(most), new Int32Array(most), new Int32Array(most)];
  let keys = 0;
  names.forEach((name, place) => {
    for (let k = 0, count = deletionKeys(name, 2); k < count; k++) {
      const at = slot(KEY_SCRATCH[k]!, bits);
      hashes[keys] = KEY_SCRATCH[k]!;
      places[keys] = place;
      next[keys] = heads[at]!;
      heads[at] = ++keys;
    }
  });
  return { heads, bits, hashes, places, next };
}

/** The did-you-mean over one script's declared names (FIX-308). */
export interface TypoIndex {
  /** The bindings it was made from. */
  readonly bindings: readonly Binding[];
  /**
   * The declared name `name` is most likely a typo of: the nearest within the distance (1 up to 4
   * characters, 2 above), the first declared of the nearest. A capitalised name read where a name of
   * the same letters with a lower-case first letter is declared is a class named like its variable
   * (`var helper = new Helper()`), not a typo of it (FIX-007), unless the script also declares a
   * capitalised name of those letters, which it then misspells; a name assigned or counted (`Count++`)
   * is not given that reading (`classLike` false). {@link TYPO_UNREAD} once the check has spent its steps.
   */
  closest(name: string, classLike: boolean): string | undefined | typeof TYPO_UNREAD;
  /** The steps spent so far. */
  spent(): number;
  /** The lengths whose names have their deletion index built so far. */
  indexed(): number[];
}

/** The declared names of one length. */
interface TypoBucket {
  /** Their places among the declared names, in order. */
  readonly ids: number[];
  /** The steps spent comparing names with them one by one. */
  compared: number;
  index?: DeletionIndex;
}

/**
 * The did-you-mean of CORR-UNDEFINED-VAR over `bindings` (FIX-308): the answer comparing a name with
 * every declared name gives, in work that grows with the names rather than with their pairs, and
 * every step of it counted. The declared names are grouped by length, and a name is compared only with
 * those of a length within its distance. Once comparing a length's names one by one has cost what their
 * deletion index costs, the index is built, and from then on it yields the names to compare: every one
 * within the distance, and others only where names share their first {@link TYPO_KEY_LENGTH}
 * characters or a hash. The class-like reading counts the declared names by length and lower-cased
 * spelling once. Each answer is kept. Past `budget` steps it answers {@link TYPO_UNREAD} from then on.
 * `slot` places the index's keys; a test may crowd them into one slot.
 */
export function typoIndex(bindings: readonly Binding[], budget = MAX_TYPO_WORK, slot: KeySlot = slotOf): TypoIndex {
  let work = 0;
  let unread = false;
  const spend = (steps: number): boolean => {
    if (work + steps > budget) unread = true;
    else work += steps;
    return !unread;
  };
  // The names a typo may be of, each once, in the order of their first declaration; a name longer
  // than MAX_TYPO_NAME is never within the distance.
  const names: string[] = [];
  const buckets = new Map<number, TypoBucket>();
  const declared = new Set<string>();
  for (const { kind, name } of bindings) {
    if (kind === "implicit" || name.length > MAX_TYPO_NAME || declared.has(name)) continue;
    declared.add(name);
    let bucket = buckets.get(name.length);
    if (!bucket) buckets.set(name.length, (bucket = { ids: [], compared: 0 }));
    bucket.ids.push(names.length);
    names.push(name);
  }
  spend(bindings.length);
  const answers = new Map<string, string | undefined>();
  // By length and lower-cased spelling: the declared names that start with a lower-case letter, and the others.
  let cases: Map<string, [number, number]> | undefined;
  let seen: Int32Array | undefined;
  let lookups = 0;

  /** Whether the capitalised `name` reads as a class named like a declared variable (FIX-007); undefined past the bound. */
  const namedLikeVariable = (name: string): boolean | undefined => {
    if (!cases) {
      if (!spend(names.length)) return undefined;
      cases = new Map();
      for (const other of names) {
        const key = `${other.length} ${other.toLowerCase()}`;
        const counts = cases.get(key) ?? [0, 0];
        counts[/^[a-z]/.test(other) ? 0 : 1]++;
        cases.set(key, counts);
      }
    }
    if (!spend(1)) return undefined;
    const [variables, classes] = cases.get(`${name.length} ${name.toLowerCase()}`) ?? [0, 0];
    // The name itself, when it is declared, is no twin of itself.
    const self = declared.has(name);
    const lower = /^[a-z]/.test(name);
    return variables - (self && lower ? 1 : 0) > 0 && classes - (self && !lower ? 1 : 0) === 0;
  };

  const find = (name: string, classLike: boolean): string | undefined | typeof TYPO_UNREAD => {
    if (classLike) {
      const named = namedLikeVariable(name);
      if (named === undefined) return TYPO_UNREAD;
      if (named) return undefined;
    }
    const max = name.length <= 4 ? 1 : 2;
    let best = -1;
    let bestDistance = max + 1;
    /** Compares `name` with the declared name `id`: the steps it took, or -1 past the bound. */
    const compare = (id: number): number => {
      const other = names[id]!;
      const distance = other === name ? max + 1 : editDistance(name, other, max);
      const steps = 1 + (other === name ? 0 : distanceRows);
      if (!spend(steps)) return -1;
      if (distance < bestDistance || (distance === bestDistance && distance <= max && id < best)) {
        best = id;
        bestDistance = distance;
      }
      return steps;
    };
    lookups++;
    let wanted: Uint32Array | undefined;
    for (let length = name.length - max; length <= name.length + max; length++) {
      const bucket = buckets.get(length);
      if (!bucket) continue;
      const cost = bucket.ids.length * keysOf(length) * KEY_STEPS;
      if (!bucket.index && bucket.ids.length >= MIN_INDEXED && bucket.compared >= cost) {
        if (!spend(cost)) return TYPO_UNREAD;
        bucket.index = deletionIndex(
          bucket.ids.map((id) => names[id]!),
          slot,
        );
      }
      const index = bucket.index;
      if (!index) {
        for (const id of bucket.ids) {
          const steps = compare(id);
          if (steps < 0) return TYPO_UNREAD;
          bucket.compared += steps;
        }
        continue;
      }
      wanted ??= KEY_SCRATCH.slice(0, deletionKeys(name, max));
      seen ??= new Int32Array(names.length);
      for (const hash of wanted) {
        if (!spend(PROBE_STEPS)) return TYPO_UNREAD;
        for (let key = index.heads[slot(hash, index.bits)]!; key !== 0; key = index.next[key - 1]!) {
          if (!spend(1)) return TYPO_UNREAD;
          if (index.hashes[key - 1] !== hash) continue;
          const id = bucket.ids[index.places[key - 1]!]!;
          if (seen[id] === lookups) continue;
          seen[id] = lookups;
          if (compare(id) < 0) return TYPO_UNREAD;
        }
      }
    }
    return best < 0 ? undefined : names[best];
  };

  return {
    bindings,
    closest(name, classLike) {
      if (name.length > MAX_TYPO_NAME) return undefined;
      const asked = `${classLike ? "C" : "c"}${name}`;
      if (answers.has(asked)) return answers.get(asked);
      if (unread) return TYPO_UNREAD;
      const answer = find(name, classLike);
      if (answer !== TYPO_UNREAD) answers.set(asked, answer);
      return answer;
    },
    spent: () => work,
    indexed: () => [...buckets].filter(([, bucket]) => bucket.index).map(([length]) => length),
  };
}

/** The identifier an element or record expression starts from: `gr` of `gr.a.b`, `gr.getElement('x')`. */
function rootBinding(expr: AnyNode, ctx: WalkContext): Binding | undefined {
  let n = unwrap(expr);
  for (;;) {
    if (n.type === "MemberExpression") n = unwrap(n.object);
    else if (n.type === "CallExpression" && n.callee.type === "MemberExpression") n = unwrap(n.callee.object);
    else break;
  }
  return n.type === "Identifier" ? ctx.binding(n) : undefined;
}

/** Every value is a GlideElement; a helper's record in doubt counts as its record (values.ts `likely`): these rules only add findings (FIX-141). */
const isElement = (values: ValueSet): boolean => {
  const kept = likely(values);
  return kept.length > 0 && kept.every((v) => v.kind === "Element");
};

/** How many object or array literals and variables CORR-PUSH-ELEMENT follows into one stored value. */
const MAX_VALUE_DEPTH = 32;

/** The `with` statements a bare scope member is read off (FIX-285); past them, off an object the analyzer cannot type (fail closed). */
export const MAX_WITH_READ = 32;

/** The aliases `ownersOf` follows before it answers every owner of a print-path member or of a define function. */
const MAX_OWNER_CHAIN = 256;
/**
 * Members that define or re-parent another object's members, so a scope member may become an
 * enumerable key and no type holds (FIX-041), and the descriptor reads that hand out such a
 * function, or a copy function, without naming it.
 */
const MEMBER_DEFINERS: ReadonlySet<string> = new Set([
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
  "__defineGetter__",
  "__defineSetter__",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "__lookupGetter__",
  "__lookupSetter__",
]);
/** Members that copy members into their first argument (FIX-041): into a global, `gs` or `A4S`, they replace what a type rests on. */
const MEMBER_COPIERS: ReadonlySet<string> = new Set(["assign", "extend", "extendsObject"]);
/** The record classes `new` types as a GlideRecord (values.ts). */
const RECORD_CLASSES: readonly string[] = ["GlideRecord", "GlideRecordSecure", "GlideAggregate"];
const PRINT_PATH_OWNERS: string[] = [
  "this",
  "JSON",
  "gs",
  "Object",
  "Reflect",
  "Function.prototype",
  "Object.prototype",
  "Array.prototype",
  "String.prototype",
  "Number.prototype",
  "Boolean.prototype",
  "Date.prototype",
];

/**
 * `gr.getValue('<field>')` for an element read from a record (`gr.state`, `gr.getElement('state')`,
 * `gr.caller_id.manager`), built from the element's field path; undefined when the record or the
 * field is not one known name.
 */
function valueRead(element: AnyNode, ctx: WalkContext): string | undefined {
  const fields = new Set(likely(ctx.valueOf(element)).map((v) => (v.kind === "Element" ? v.field : "")));
  const [field] = fields;
  if (fields.size !== 1 || !field) return undefined;
  let n = unwrap(element);
  for (;;) {
    const object = n.type === "MemberExpression" ? n.object : n.type === "CallExpression" && n.callee.type === "MemberExpression" ? n.callee.object : undefined;
    if (!object) return undefined;
    n = unwrap(object);
    if (ctx.valueOf(n).some((v) => v.kind === "GR")) break;
  }
  const record = sourceName(n);
  return record ? `${record}.getValue('${field}')` : undefined;
}

type CallUse = MemberUse & { call: CallExpression };

/** The aggregates CORR-AGG-IMPLICIT-GROUP blocks on a field (OD-34). */
const GROUPED_AGGREGATES = new Set(["MAX", "MIN", "SUM", "AVG"]);
/** GlideAggregate calls that group, or order the groups by a total: the script chose its own groups. */
const GROUP_CHOICES = new Set(["groupBy", "addTrend", "orderByAggregate"]);
/** GlideAggregate calls that add their field to the groups (B-031). */
const GROUP_ORDERS = new Set(["orderBy", "orderByDesc"]);
/** Reads of a group's own value: a script that names the group it reads takes no total. */
const GROUP_READS = new Set(["getValue", "getDisplayValue", "getElement"]);
const NEXT = new Set(["next", "_next"]);

const argOf = (m: CallUse, index: number): Expression | undefined => {
  const arg = m.call.arguments[index];
  return arg && arg.type !== "SpreadElement" ? arg : undefined;
};

/** What CORR-AGG-IMPLICIT-GROUP reports: an aggregate on a field, or (`type` undefined) the call that orders by one. */
interface ImplicitGroup {
  use: CallUse;
  type: string | undefined;
  field: string | undefined;
  /** An orderBy() or orderByDesc() adds a group too. */
  ordered: boolean;
  /** The orders' fields whose group the script reads the value of: it wants that group's answer. */
  group: ReadonlyArray<string | undefined>;
  /** Another field orders the record, which the script does not read. */
  others: boolean;
}

/** The groupBy() calls a fix writes out, at most: past it the fix offers setGroup(false) only. */
const MAX_FIX_GROUPS = 3;

/**
 * CORR-AGG-IMPLICIT-GROUP: the first `addAggregate(MAX|MIN|SUM|AVG, field)` of a GlideAggregate,
 * or else its first `orderBy(field)` or `orderByDesc(field)` whatever it aggregates (B-031), that
 * leaves grouping on up to its last query() (no groupBy(), no setGroup() other than
 * setGroup(true), no order by an aggregate) and reads an aggregate after one next() per query(),
 * in the function of that query(); undefined otherwise. An ordered script that also reads every
 * field orderBy() and orderByDesc() name names its group, so its order is no finding; an aggregate on
 * a field still is, unless the script reads that field too, since it groups the rows as well. An encoded query's
 * `ORDERBY` is not known to group, so it is no finding of its own; it excuses only a `MAX` of the field
 * it orders by, descending, or an aggregate whose group the script names as above. Its `GROUPBY` is the script's choice.
 */
function implicitGroup(
  calls: readonly CallUse[],
  members: readonly MemberUse[],
  values: Values,
  parents: ReadonlyMap<AnyNode, AnyNode>,
): ImplicitGroup | undefined {
  const queries = calls.filter((m) => m.name === "query" || m.name === "_query");
  const nexts = calls.filter((m) => NEXT.has(m.name ?? ""));
  if (!queries.length || nexts.length !== 1 || !calls.some((m) => m.name === "getAggregate")) return undefined;
  // A next() in a helper or a callback may run once per group, and one in a loop that its
  // query() is not in reads group after group.
  const next = nexts[0]!;
  if (!queries.every((q) => q.fn === next.fn && next.loops.every((loop) => q.loops.includes(loop)))) return undefined;
  // A call after the last query() does not change its groups (CORR-QUERY-ORDER reports it).
  const lastQuery = Math.max(...queries.map((q) => q.call.start));
  const orders: Array<{ use: CallUse; field: string | undefined }> = [];
  const encoded: Array<{ field: string; descending: boolean }> = [];
  for (const m of calls) {
    if (m.loopTest && (NEXT.has(m.name ?? "") || m.name === "hasNext")) return undefined;
    if (m.call.start > lastQuery) continue;
    if (GROUP_CHOICES.has(m.name ?? "")) return undefined;
    if (m.name === "setGroup") {
      const on = argOf(m, 0);
      if (on?.type !== "Literal" || on.value !== true) return undefined;
    }
    if (GROUP_ORDERS.has(m.name ?? "") && m.call.arguments.length > 0) {
      const field = argOf(m, 0);
      if (!field || !values.isNone(field)) orders.push({ use: m, field: field && values.stringOf(field) });
    }
    if (m.name === "addEncodedQuery") {
      const arg = argOf(m, 0);
      const query = (arg && values.stringOf(arg)) ?? "";
      if (!/ORDERBY|GROUPBY/.test(query)) continue;
      // The terms count, not the text: a value may hold either word. A query with a parser error may have a term that was not read (FIX-324).
      const { orderBy, groupBy, errors } = parseEncodedQuery(query);
      if (groupBy.length > 0 || (errors.length > 0 && (query.includes("GROUPBY") || orderBy.length === 0))) return undefined;
      encoded.push(...orderBy.map((o) => ({ field: o.field.name, descending: o.descending })));
    }
  }
  const ordered = orders.length > 0;
  const orderFields = [...new Set([...orders, ...encoded].map((o) => o.field))];
  const reads: GroupReads | undefined = orderFields.length > 0 ? groupReads(members, values, parents) : undefined;
  const isRead = (field: string | undefined): boolean => reads !== undefined && (field === undefined ? reads.called : readsField(reads, field));
  const group = orderFields.filter(isRead);
  const others = group.length < orderFields.length;
  // Every ordering method adds a group, so one the script does not read leaves its answer a part of the group it names.
  const unread = orders.find((o) => !isRead(o.field));
  const named = group.length > 0 && !unread;
  for (const m of calls) {
    if (m.name !== "addAggregate" || m.call.start > lastQuery) continue;
    const typeArg = argOf(m, 0);
    const fieldArg = argOf(m, 1);
    const type = typeArg ? values.stringOf(typeArg)?.toUpperCase() : undefined;
    if (type === undefined || !GROUPED_AGGREGATES.has(type) || !fieldArg) continue;
    if ((fieldArg.type === "Literal" && fieldArg.value === null) || (fieldArg.type === "Identifier" && fieldArg.name === "undefined")) continue;
    const field = values.stringOf(fieldArg);
    if (field === "" || (!ordered && encoded.length > 0 && firstGroupHolds(type, field, encoded[0]!))) continue;
    if (reads && named && (field === undefined ? reads.unknown : readsField(reads, field))) continue;
    return { use: m, type, field, ordered, group, others };
  }
  return unread && { ...unread, type: undefined, ordered, group, others };
}

/** The groups' own values a script reads, by field path. */
interface GroupReads {
  /** The paths read, each with every path it goes through: `caller_id` and `caller_id.user_name`. */
  paths: Set<string>;
  /** The paths followed by a key the analyzer cannot read: any field under one may be read. */
  open: Set<string>;
  /** A read by a method, of any field. */
  called: boolean;
  /** A read by a method, of a field the analyzer cannot name. */
  unknown: boolean;
}

/** The segments of a field path followed, at most: past it any field under the path may be read. */
const MAX_PATH_SEGMENTS = 32;

/** The paths a dotted field path goes through, itself last. */
function pathsThrough(path: string): string[] {
  const out: string[] = [];
  for (const segment of path.split(".", MAX_PATH_SEGMENTS)) out.push(out.length ? `${out[out.length - 1]}.${segment}` : segment);
  return out;
}

function groupReads(members: readonly MemberUse[], values: Values, parents: ReadonlyMap<AnyNode, AnyNode>): GroupReads {
  const reads: GroupReads = { paths: new Set(), open: new Set(), called: false, unknown: false };
  for (const m of members) {
    let path = m.name;
    let node: AnyNode = m.member;
    if (m.call) {
      if (!GROUP_READS.has(m.name ?? "")) continue;
      reads.called = true;
      const arg = argOf(m as CallUse, 0);
      path = arg && values.stringOf(arg);
      node = m.call;
      if (path === undefined) reads.unknown = true;
    }
    if (path === undefined || m.assigned) continue;
    const found = pathsThrough(path);
    // The members that follow, each a segment more: `ga.caller_id.user_name`, `ga.caller_id['user_name']`.
    let open = false;
    for (let parent = parents.get(node); parent; parent = parents.get(node)) {
      if (parent.type === "MemberExpression" && parent.object === node) {
        const key = staticPropertyName(parent) ?? (parent.computed ? values.stringOf(parent.property) : undefined);
        if (key === undefined || found.length >= MAX_PATH_SEGMENTS) {
          open = true;
          break;
        }
        found.push(`${found[found.length - 1]}.${key}`);
      } else if (parent.type !== "ChainExpression" && parent.type !== "ParenthesizedExpression") {
        // A write of the last member reads only what it goes through.
        if (parent.type === "AssignmentExpression" && parent.left === node) found.pop();
        break;
      }
      node = parent;
    }
    for (const read of found) reads.paths.add(read);
    if (open) reads.open.add(found[found.length - 1]!);
  }
  return reads;
}

/** True when the script reads, or may read, the group's own value of `field`. */
const readsField = (reads: GroupReads, field: string): boolean =>
  reads.unknown || reads.paths.has(field) || (reads.open.size > 0 && pathsThrough(field).some((path) => reads.open.has(path)));

/**
 * True when the encoded query's order puts the total in the first group of the aggregate's own field: the `MAX` with a
 * descending order (an aggregated field the analyzer cannot read may be the order's), until B-139 has observed where empty
 * values sort. No other aggregate: the `MIN`'s first group is the empty one where a row has the field empty (FIX-320, OD-79 E19-Q3).
 */
const firstGroupHolds = (type: string, field: string | undefined, order: { field: string; descending: boolean }): boolean =>
  type === "MAX" && order.descending && (field === undefined || order.field === field);

interface Reported {
  rule: string;
  action: "block" | "warn" | "info";
  message: string;
  position: Position;
  fix?: string;
  suggestions?: string[];
  /** The finding holds whatever the flags: neither --force nor a comment lowers it (PolicyFinding.certain). */
  certain?: boolean;
}

/** The CORR-* rules, as one rule of the shared walk. */
export function correctnessRule(options: CorrectnessRuleOptions = {}): WalkRule {
  const tracker = options.tracker ?? recordTracker({ doubted: true });
  const unloaded = unloadedWriteRule(tracker, options.raw === true);
  const reported = new Set<string>();
  const undefinedNames = new Set<string>();
  // Undeclared names, reported in finish: a `typeof name` guard anywhere in the script means
  // the script expects the name to be missing.
  const guarded = new Set<string>();
  const undefinedUses: Array<Reported & { name: string }> = [];
  // FIX-308: the did-you-mean's index of the script's declared names, and the certain block of a check that stopped at its bound.
  let typos: TypoIndex | undefined;
  let typoBound: Reported | undefined;
  let output = false;
  let lastStatement: AnyNode | undefined;

  // B-030: the arms that cannot lead to code after them, and the statements that may skip code.
  const paths: Paths = { choiceOf: new Map(), fallsOn: new Set(), leaving: new Set(), skippable: [], jumps: [] };

  const report = (ctx: WalkContext | FinishContext, r: Reported): void => {
    const { line, column } = r.position;
    // One finding per occurrence: an earlier finding of the rule elsewhere on the line never hides it.
    const key = `${r.rule}@${line}:${column}`;
    if (reported.has(key)) return;
    reported.add(key);
    const finding: PolicyFinding = {
      rule: r.rule,
      action: r.action,
      resolve: "fix",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message: r.message,
    };
    if (r.fix) finding.fix = r.fix;
    if (r.suggestions?.length) finding.suggestions = r.suggestions;
    if (r.certain) finding.certain = true;
    ctx.report(finding);
  };

  /** META-WRAPPER-INTERNAL, once per line (B-227). */
  const reportInternal = (ctx: WalkContext | FinishContext, finding: PolicyFinding): void => {
    const key = `META-WRAPPER-INTERNAL@${finding.line}`;
    if (reported.has(key)) return;
    reported.add(key);
    ctx.report(finding);
  };

  /** The names a member key may have: its own, or every string a computed key may evaluate to. */
  const keyNames = (key: AnyNode, computed: boolean, ctx: WalkContext): string[] => {
    if (computed) return ctx.valueOf(key).flatMap((v) => (v.kind === "Str" ? [v.value] : []));
    if (key.type === "Identifier") return [key.name];
    return key.type === "Literal" && typeof key.value === "string" ? [key.value] : [];
  };

  // FIX-041: what the reads of a member by a name the analyzer cannot resolve (and B-227's
  // `caller` reads) rely on, known only once the walk is over; such a read waits for `finish`
  // unless its receiver is untyped and no for-in loop vouches for its key.
  // - The types the analyzer gives a receiver rest on the platform's names (`new GlideRecord`,
  //   `A4S.table`) and on its literals' prototypes. `writtenMembers` holds every member name the
  //   script writes on a value whose type does not vouch (A4S, gs, a global, a prototype, a
  //   parameter, `new Object(A4S)`); `definer` says it defines members or prototypes
  //   (`Object.defineProperty`, `setPrototypeOf`, a `__proto__` key) or reads a descriptor, which
  //   hands out such a function unnamed; `copiesInto` that it copies members into such a value
  //   (`Object.assign`); `opaqueWrite` that it writes a member by a name it cannot resolve on one
  //   (`this[k] = v`, which may be the global object); `wrapperArguments` that it uses its own
  //   top-level `arguments`, through which it can re-point the wrapper's `A4S` parameter, and
  //   `a4sTable` that it may call `A4S.table`, whose records the analyzer types.
  // - `argumentsEscape`: an `arguments` object (whose `caller` is a scope member) may reach a value
  //   other than `arguments[…]` itself; `argumentsWritten`: a write of `arguments[i]` may re-point
  //   a parameter; `enumerable`: a scope member may become an enumerable key (written by its name).
  const writtenMembers = new Set<string>();
  let definer = false;
  let copiesInto = false;
  let opaqueWrite = false;
  let wrapperArguments = false;
  let a4sTable = false;
  let a4sEscapes = false;
  let argumentsEscape = false;
  let argumentsWritten = false;
  let enumerable = false;
  let sawWith = false;
  let sawReflection = false;
  interface PendingRead {
    /** The finding, saying whether the receiver's type is one the script may have forged. */
    finding: (forged: boolean) => PolicyFinding;
    /** The names the receiver's type rests on; undefined when it is untyped. */
    typedBy: readonly string[] | undefined;
    /** The for-in loop that vouches for the key: an A4S member's link, and whether its object is a parameter. */
    forIn?: { links: readonly string[]; param: boolean };
  }
  const pendingReads: PendingRead[] = [];

  /**
   * The names a receiver's type rests on (FIX-041, reviews rounds 1 and 2): a script that replaces
   * one of them, or a prototype, may hand a function or `arguments` behind that type. Only a record,
   * a record's field (the platform's Java objects), an array or object literal and a string vouch;
   * the last two rest on no name, as only a define call can change their built-in prototypes.
   * Undefined when the receiver may be a function or `arguments` whatever the script does: absent
   * (a parameter's pattern), untyped (a function, `arguments`, `this`, a parameter, a call's
   * result) or typed without relying on it (`mayBeOther`), or of a kind no legitimate computed read needs and the script can reach into: a
   * GlideQuery, a user, a session, any other class's instance (a script include, `new Object(x)`).
   */
  const typeBasis = (receiver: AnyNode | undefined, ctx: WalkContext): string[] | undefined => {
    if (!receiver) return undefined;
    const names = new Set<string>();
    for (const v of ctx.valueOf(receiver)) {
      if (v.kind === "Str" || v.kind === "Plain") continue;
      // What a tag or an alias of A4S gave may be anything (FIX-108, FIX-089).
      if (mayBeOther(v)) return undefined;
      // A record comes from its class, A4S.table or a field's getRefRecord, a field from a record by
      // its path or getElement; a constructor's `prototype` becomes its instances' prototype.
      if (v.kind === "GR") for (const n of [v.class, "table", "getRefRecord", "prototype"]) names.add(n);
      else if (v.kind === "Element") for (const n of [...RECORD_CLASSES, "table", "getRefRecord", "getElement", "prototype", ...v.path]) names.add(n);
      else return undefined;
    }
    return [...names];
  };

  /**
   * META-WRAPPER-INTERNAL for a scope member (B-227) at `key`. `caller` only on a read from a
   * value that may be a function or `arguments`: one the analyzer cannot type, or one whose type
   * the script may have forged (FIX-041, `finish` decides); a property of an object literal is
   * data (`row.caller`).
   */
  const scopeMember = (key: AnyNode, computed: boolean, receiver: AnyNode | undefined, written: boolean, ctx: WalkContext): void => {
    const names = keyNames(key, computed, ctx).filter((n) => SCOPE_MEMBERS.has(n) && (n !== "caller" || !written));
    if (names.length === 0) return;
    const name = names.find((n) => n !== "caller") ?? "caller";
    const at = positionOf(key);
    const finding = (forged: boolean): PolicyFinding => scopeMemberFinding(name, at, ctx.source?.snippet(at.line, at.column) ?? "", forged);
    const typedBy = name === "caller" ? typeBasis(receiver, ctx) : undefined;
    if (typedBy === undefined) reportInternal(ctx, finding(false));
    else pendingReads.push({ finding, typedBy });
  };

  /** The `with` statements around the walk's node, innermost last (FIX-285). */
  const withsAround: WithStatement[] = [];

  /**
   * A scope member (B-227) by its bare name inside `with` (FIX-285): there a name is first a member of
   * the object, so it is read off the objects around it, as `o.caller` is, and refused alike: once,
   * off the innermost object the analyzer cannot type, else off the innermost it types (refused in
   * `finish`, as any typed read in a script with `with` is). Past MAX_WITH_READ statements around it,
   * off an object it cannot type (fail closed), so that a read costs no more however deep they nest.
   */
  const withScopeMember = (node: Identifier, ctx: WalkContext): void => {
    if (withsAround.length === 0) return;
    const parent = ctx.parent;
    const written = parent?.type === "AssignmentExpression" && parent.left === node && parent.operator === "=";
    let typed: AnyNode | undefined;
    for (let i = withsAround.length - 1, read = 0; i >= 0; i--, read++) {
      if (read >= MAX_WITH_READ) {
        scopeMember(node, false, undefined, written, ctx);
        return;
      }
      const { object } = withsAround[i]!;
      // The object is read before its `with` begins.
      if (node.start >= object.start && node.end <= object.end) continue;
      if (typeBasis(object, ctx) === undefined) {
        scopeMember(node, false, object, written, ctx);
        return;
      }
      typed ??= object;
    }
    if (typed) scopeMember(node, false, typed, written, ctx);
  };

  /**
   * True when `expr` is always a number, a boolean, null or undefined, so no member's name (FIX-041):
   * a literal, arithmetic, a comparison, and a variable every write of which is one (a loop counter).
   * Past {@link MAX_VALUE_DEPTH} operators or {@link MAX_OWNER_CHAIN} variables it is not (fail closed).
   */
  const numberShape = (expr: AnyNode, depth: number, name: NameTest): boolean => {
    const e = unwrap(expr);
    if (depth >= MAX_VALUE_DEPTH) return false;
    const of = (part: AnyNode): boolean => numberShape(part, depth + 1, name);
    switch (e.type) {
      case "Literal":
        return e.regex === undefined && (e.bigint !== undefined || e.value === null || typeof e.value === "number" || typeof e.value === "boolean");
      case "UnaryExpression":
        return e.operator !== "typeof";
      case "UpdateExpression":
        return true;
      case "BinaryExpression":
        return e.operator !== "+" || (of(e.left) && of(e.right));
      case "LogicalExpression":
        return of(e.left) && of(e.right);
      case "ConditionalExpression":
        return of(e.consequent) && of(e.alternate);
      case "SequenceExpression":
        return of(e.expressions[e.expressions.length - 1]!);
      case "AssignmentExpression":
        if (e.operator === "=") return of(e.right);
        return !["+=", "||=", "&&=", "??="].includes(e.operator) || (of(e.left) && of(e.right));
      case "Identifier":
        return name(e, depth);
      default:
        return false;
    }
  };
  let numbers: ((expr: AnyNode) => boolean) | undefined;
  const numeric = (expr: AnyNode, ctx: WalkContext): boolean => {
    // A global may be set through the global object (`this.i = …`): never a counter.
    numbers ??= everyWriteIs(ctx.scopes, numberShape, { follows: (binding) => binding.kind !== "implicit", most: MAX_OWNER_CHAIN });
    return numbers(expr);
  };

  /** A key whose value the code fixes: a literal, or a template with no `${…}`. */
  const fixedKey = (key: AnyNode): boolean => key.type === "Literal" || (key.type === "TemplateLiteral" && key.expressions.length === 0);

  /** A computed key that names no member FIX-041 looks for: fixed, folded to strings (B-227 judges those), or a number. */
  const resolvedKey = (key: AnyNode, ctx: WalkContext): boolean => fixedKey(key) || ctx.valueOf(key).every((v) => v.kind === "Str") || numeric(key, ctx);

  /**
   * Whether `a` and `b` name the same object at every point of a for-in loop over `a` (FIX-041):
   * "param" or "variable" for a variable written at most once (never a global, which the global
   * object can re-point, nor `arguments`, declared or not), "frame" for `this` (the same only in
   * one function), the link of a member of the wrapper's A4S (`A4S.params`: the same unless the
   * script writes that member or lets A4S itself escape; `finish` checks), and `false` otherwise.
   */
  const sameObject = (a: AnyNode, b: AnyNode, ctx: WalkContext): "param" | "variable" | "frame" | string[] | false => {
    const x = unwrap(a);
    const y = unwrap(b);
    if (x.type === "ThisExpression" && y.type === "ThisExpression") return "frame";
    if (x.type === "Identifier" && y.type === "Identifier" && x.name === y.name && x.name !== "arguments") {
      const binding = ctx.binding(x);
      if (!binding && !ctx.binding(y)) return x.name === "A4S" ? [] : false;
      if (!binding || binding !== ctx.binding(y) || binding.kind === "implicit" || binding.definitions.length > 1) return false;
      return binding.kind === "param" ? "param" : "variable";
    }
    if (x.type !== "MemberExpression" || y.type !== "MemberExpression") return false;
    const name = staticPropertyName(x);
    const [rx, ry] = [unwrap(x.object), unwrap(y.object)];
    const wrapper = (r: AnyNode): boolean => r.type === "Identifier" && r.name === "A4S" && !ctx.binding(r);
    return name !== undefined && name === staticPropertyName(y) && wrapper(rx) && wrapper(ry) ? [name] : false;
  };

  /** The walk is in `loop`'s body, in the loop's own function: `this` is the loop's. */
  const inLoopFrame = (loop: AnyNode & { body: AnyNode }, ctx: WalkContext): boolean => {
    const at = ctx.ancestors.indexOf(loop);
    if (at < 0 || ctx.ancestors[at + 1] !== loop.body) return false;
    return !ctx.ancestors
      .slice(at + 1)
      .some((a) => (isFunction(a) && a.type !== "ArrowFunctionExpression") || a.type === "PropertyDefinition" || a.type === "StaticBlock");
  };

  /**
   * The key of a for-in loop over the object `receiver` names (FIX-041): such a loop enumerates
   * keys, and none of {@link SCOPE_MEMBERS} is enumerable unless the script makes it so, so the
   * read names none of them (`finish` checks what the script does). Every write of the key is
   * such a loop's head; the links of an A4S member, and whether the object is a parameter (a
   * write of `arguments[i]` may re-point it), or undefined when the key is not one.
   */
  const forInKey = (key: AnyNode, receiver: AnyNode, ctx: WalkContext): PendingRead["forIn"] => {
    const binding = key.type === "Identifier" ? ctx.binding(key) : undefined;
    if (!binding || binding.kind === "implicit" || binding.definitions.length === 0) return undefined;
    const links = new Set<string>();
    let param = false;
    for (const d of binding.definitions) {
      const loop = d.node;
      if (d.kind !== "iterate" || loop.type !== "ForInStatement") return undefined;
      const head = loop.left.type === "VariableDeclaration" ? loop.left.declarations.length === 1 && loop.left.declarations[0]!.id : loop.left;
      if (head !== d.target) return undefined;
      const same = sameObject(loop.right, receiver, ctx);
      if (same === false) return undefined;
      if (same === "frame" && (binding.definitions.length !== 1 || !inLoopFrame(loop, ctx))) return undefined;
      if (same === "param") param = true;
      if (Array.isArray(same)) for (const link of same) links.add(link);
    }
    return { links: [...links], param };
  };

  /**
   * META-WRAPPER-INTERNAL for a member read by a computed name (FIX-041) that does not fold to
   * strings, from a value that may be a function, `arguments` or `this` (an absent `receiver` is
   * a parameter's pattern): the name may be one of {@link SCOPE_MEMBERS}. A number and the for-in
   * key of the same object read none, and a typed value none unless the script may have forged its
   * type (`finish` decides both). Inside `with`, any name may be the object's member, so only a
   * fixed key holds there.
   */
  const computedRead = (key: AnyNode, receiver: AnyNode | undefined, ctx: WalkContext): void => {
    const at = positionOf(key);
    const finding = (forged: boolean): PolicyFinding => computedMemberFinding(at, ctx.source?.snippet(at.line, at.column) ?? "", forged ? "forged" : "untyped");
    if (withsAround.length > 0) {
      if (!fixedKey(key)) reportInternal(ctx, finding(false));
      return;
    }
    if (resolvedKey(key, ctx)) return;
    const typedBy = typeBasis(receiver, ctx);
    const forIn = receiver ? forInKey(key, receiver, ctx) : undefined;
    if (typedBy === undefined && !forIn) reportInternal(ctx, finding(false));
    else pendingReads.push({ finding, typedBy, ...(forIn ? { forIn } : {}) });
  };

  /**
   * FIX-041: what lets a for-in loop's object or keys, or a type, change. A4S used other than as
   * one of its own members (passed, aliased, a computed member, `A4S.__defineGetter__`,
   * `A4S.valueOf()`) may re-point `A4S.params`; the script's own top-level `arguments` (whose
   * first element is the wrapper's non-strict `A4S` parameter) may re-point A4S itself, and with it
   * `A4S.params` and what `A4S.table` returns; `arguments`, declared or not, used other than as
   * `arguments[…]` or `arguments.name` (passed, aliased, or the `this` of `arguments[i]()`) may put
   * an `arguments` object behind a loop; Proxy and Reflect may enumerate any key.
   */
  const wrapperReach = (node: Identifier, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (node.name === "A4S") {
      const member = parent?.type === "MemberExpression" && parent.object === node ? parent : undefined;
      const name = member && (!member.computed || fixedKey(member.property)) ? staticPropertyName(member) : undefined;
      if (name === undefined || !A4S_MEMBERS.has(name)) a4sEscapes = true;
      if (name === undefined || name === "table") a4sTable = true;
    } else if (node.name === "arguments") {
      if (!ctx.ancestors.some((a) => isFunction(a) && a.type !== "ArrowFunctionExpression")) a4sEscapes = wrapperArguments = true;
      const member = parent?.type === "MemberExpression" && parent.object === node ? parent : undefined;
      const outer = ctx.ancestors[ctx.ancestors.length - 2];
      const called = (outer?.type === "CallExpression" && outer.callee === member) || (outer?.type === "TaggedTemplateExpression" && outer.tag === member);
      if (!member || called) argumentsEscape = true;
    } else if (node.name === "Proxy" || node.name === "Reflect") {
      sawReflection = true;
    }
  };

  /** A member the node only stores into or deletes (FIX-041): `o[k] = v`, a pattern's or a for-in head's target, `delete o[k]`. */
  const storedOnly = (node: AnyNode, ctx: WalkContext): boolean => {
    const parent = ctx.parent;
    switch (parent?.type) {
      case "AssignmentExpression":
        return parent.left === node && parent.operator === "=";
      case "AssignmentPattern":
      case "ForInStatement":
      case "ForOfStatement":
        return parent.left === node;
      case "ArrayPattern":
      case "RestElement":
        return true;
      case "Property":
        return parent.value === node && ctx.ancestors[ctx.ancestors.length - 2]?.type === "ObjectPattern";
      case "UnaryExpression":
        return parent.operator === "delete";
      default:
        return false;
    }
  };

  /**
   * Every global `node` may name (fail closed), through aliases, either branch of a condition
   * and computed names the analyzer resolves (`Object.prototype`, `var j = JSON` → `JSON`):
   * `this` for the global object, and `this.JSON` is `JSON`. A name the script assigns without
   * declaring it is still the global.
   */
  const ownersOf = (node: AnyNode, ctx: WalkContext, seen: Set<Binding> = new Set()): string[] => {
    // A chain of aliases too long to follow may end at any print-path owner: it fails closed (FIX-026).
    if (seen.size >= MAX_OWNER_CHAIN) return PRINT_PATH_OWNERS;
    switch (node.type) {
      case "ThisExpression":
        return ["this"];
      case "MemberExpression": {
        const names = keyNames(node.property, node.computed, ctx);
        return ownersOf(node.object, ctx, seen).flatMap((base) => names.map((name) => (base === "this" ? name : `${base}.${name}`)));
      }
      case "ConditionalExpression":
        return [...ownersOf(node.consequent, ctx, seen), ...ownersOf(node.alternate, ctx, seen)];
      case "LogicalExpression":
        return [...ownersOf(node.left, ctx, seen), ...ownersOf(node.right, ctx, seen)];
      case "SequenceExpression":
        return ownersOf(node.expressions[node.expressions.length - 1]!, ctx, seen);
      case "AssignmentExpression":
        return ownersOf(node.right, ctx, seen);
      case "Identifier": {
        const binding = ctx.binding(node);
        if (!binding || binding.kind === "implicit") return [node.name === "globalThis" || node.name === "global" ? "this" : node.name];
        if (seen.has(binding)) return [];
        seen.add(binding);
        return binding.definitions.flatMap((d) => ((d.kind === "init" || d.kind === "assign") && d.value ? ownersOf(d.value, ctx, seen) : []));
      }
      default:
        return [];
    }
  };

  /** True when `node` is written: assigned, updated, or a for-in/of or destructuring target. */
  const isWritten = (node: AnyNode, ctx: WalkContext): boolean => {
    const parent = ctx.parent;
    switch (parent?.type) {
      case "AssignmentExpression":
      case "AssignmentPattern":
      case "ForInStatement":
      case "ForOfStatement":
        return parent.left === node;
      case "UpdateExpression":
      case "ArrayPattern":
      case "RestElement":
        return true;
      case "Property":
        return parent.value === node && ctx.ancestors[ctx.ancestors.length - 2]?.type === "ObjectPattern";
      default:
        return false;
    }
  };

  /** META-WRAPPER-INTERNAL for a change of the wrapper's print path (B-227): `names` of `owner`. */
  const printPath = (owner: AnyNode, names: readonly string[], at: AnyNode, ctx: WalkContext, through?: string): void => {
    const what = ownersOf(owner, ctx)
      .flatMap((base) => names.map((name) => printPathMember(base, name)))
      .find((w) => w !== undefined);
    if (what === undefined) return;
    const position = positionOf(at);
    reportInternal(ctx, printPathFinding(what, position, ctx.source?.snippet(position.line, position.column) ?? "", through));
  };

  /** `Object.defineProperty(JSON, 'stringify', …)` and the other ways to define a member. */
  const definePrintPath = (node: CallExpression, callee: MemberExpression, method: string, ctx: WalkContext): void => {
    const [target, second] = node.arguments;
    if (!target) return;
    if (method === "__defineGetter__" || method === "__defineSetter__") {
      printPath(callee.object, keyNames(target, true, ctx), target, ctx, method);
      return;
    }
    for (const fn of new Set(ownersOf(callee, ctx))) {
      if ((fn === "Object.defineProperty" || fn === "Reflect.defineProperty") && second) printPath(target, keyNames(second, true, ctx), second, ctx, fn);
      if (fn !== "Object.defineProperties" && fn !== "Object.assign") continue;
      for (const source of node.arguments.slice(1)) {
        if (source.type !== "ObjectExpression") continue;
        for (const p of source.properties) if (p.type === "Property") printPath(target, keyNames(p.key, p.computed, ctx), p.key, ctx, fn);
      }
    }
  };

  /** The `next()` loops the walk is in, by their record binding. */
  const nextLoopDrivers = (ctx: WalkContext): Set<Binding> =>
    new Set(
      ctx.loops.filter((l) => l.driverRole === "iterator" && (l.driverMethod === "next" || l.driverMethod === "_next") && l.driver).map((l) => l.driver!),
    );

  /**
   * An element of the record a surrounding next() loop advances: the object is reused for every
   * row. Each literal is searched once, so a value that holds itself (`item = {prev: item}`) ends,
   * and at most {@link MAX_VALUE_DEPTH} literals and variables deep.
   */
  const reusedElement = (expr: AnyNode, ctx: WalkContext, drivers: Set<Binding>, seen = new Set<AnyNode>(), depth = 0): AnyNode | undefined => {
    const e = unwrap(expr);
    if (isElement(ctx.valueOf(e))) {
      const root = rootBinding(e, ctx);
      return root && drivers.has(root) ? e : undefined;
    }
    if (seen.has(e) || depth >= MAX_VALUE_DEPTH) return undefined;
    seen.add(e);
    if (e.type === "ObjectExpression") {
      for (const p of e.properties)
        if (p.type === "Property" && !p.computed) {
          const found = reusedElement(p.value, ctx, drivers, seen, depth + 1);
          if (found) return found;
        }
    }
    if (e.type === "ArrayExpression") {
      for (const el of e.elements)
        if (el && el.type !== "SpreadElement") {
          const found = reusedElement(el, ctx, drivers, seen, depth + 1);
          if (found) return found;
        }
    }
    if (e.type === "Identifier") {
      const binding = ctx.binding(e);
      const definition = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
      const value = definition?.value ? unwrap(definition.value) : undefined;
      if (value && (value.type === "ObjectExpression" || value.type === "ArrayExpression")) return reusedElement(value, ctx, drivers, seen, depth + 1);
    }
    return undefined;
  };

  const pushElement = (ctx: WalkContext, element: AnyNode, how: string): void =>
    report(ctx, {
      rule: "CORR-PUSH-ELEMENT",
      action: "block",
      message: `${how} stores ${sourceName(element) || "a field"}, a GlideElement the loop reuses for every row: every entry ends up with the last row's value.`,
      position: positionOf(element),
      fix: `Store the value instead: ${sourceName(element) ? `String(${sourceName(element)})` : "String(gr.field)"} or gr.getValue('field').`,
    });

  const visitIdentifier = (node: AnyNode & { type: "Identifier" }, ctx: WalkContext): void => {
    if (!isVariableName(ctx.parent, ctx.key)) return;
    if (!options.raw && SCOPE_MEMBERS.has(node.name)) withScopeMember(node, ctx);
    // A declared `arguments` keeps the arguments object (FIX-041, review round 1).
    if (!options.raw && (node.name === "arguments" || !ctx.binding(node))) wrapperReach(node, ctx);
    if (ctx.binding(node)) return;
    const parent = ctx.parent;
    if (parent?.type === "UnaryExpression" && parent.operator === "typeof") {
      guarded.add(node.name);
      return;
    }
    const name = node.name;
    const position = positionOf(node);
    if (options.scoped && name === "Packages") {
      report(ctx, {
        rule: "CORR-GS-PRINT-SCOPED",
        action: "block",
        message: "Packages (Java access) is not available in a scoped application.",
        position,
        fix: "Use a platform API instead of Java classes.",
      });
      return;
    }
    if (undefinedNames.has(name)) return;
    // The wrapper defines its internals; META-WRAPPER-INTERNAL reports every use of them.
    if (!options.raw && WRAPPER_INTERNALS.includes(name)) return;
    const group = serverGlobal(name);
    if (group && !group.available && group.rule) {
      undefinedNames.add(name);
      const browser = group.rule === "CORR-CLIENT-API";
      undefinedUses.push({
        name,
        rule: group.rule,
        action: "block",
        message: browser
          ? `${name} is a browser API; it does not exist in a server-side script.`
          : `${name} exists only in business rules and other record scripts; a background script has none.`,
        position,
        fix: browser
          ? name === "console"
            ? "Use gs.info() to log, or return the value."
            : "Use the server-side API (GlideRecord, gs) instead."
          : "Read the record with new GlideRecord(table) and get(sys_id) instead.",
      });
      return;
    }
    const wrapperName = options.raw === true && WRAPPER_NAMES.includes(name);
    if (group && !wrapperName) return;
    if (!group && (name.startsWith("Glide") || scopeNamespace(name) || options.isScriptInclude?.(name))) return;
    const typo = closestDeclared(name, ctx.scopes.bindings, position, /^[A-Z]/.test(name));
    // Past the check's bound the name is unread: the certain block refuses the script (FIX-308).
    if (typo === TYPO_UNREAD) {
      undefinedNames.add(name);
      return;
    }
    if (!typo && !wrapperName && !options.isScriptInclude && /^[A-Z]/.test(name)) return;
    undefinedNames.add(name);
    undefinedUses.push(undefinedVar(name, typo, position));
  };

  const undefinedVar = (name: string, typo: string | undefined, position: Position): Reported & { name: string } => {
    const wrapperName = options.raw === true && WRAPPER_NAMES.includes(name);
    return {
      name,
      rule: "CORR-UNDEFINED-VAR",
      action: typo ? "block" : "warn",
      message: wrapperName
        ? `${name} is defined by the wrapper, and --raw posts the script without it: ${name} is not defined.`
        : typo
          ? `${name} is not defined; the script declares ${typo}. The run would fail with a ReferenceError.`
          : `${name} is not declared in the script and is not a known server-side global; the run fails with a ReferenceError if it is not defined on the instance.`,
      position,
      fix: wrapperName ? "Drop --raw, or do not use the wrapper's helpers." : typo ? `Use ${typo}.` : `Declare ${name} with var, or check the spelling.`,
      ...(typo ? { suggestions: [typo] } : {}),
    };
  };

  /**
   * The declared name `name` at `position` is most likely a typo of (typoIndex, FIX-007). Once the
   * check has spent MAX_TYPO_WORK it answers TYPO_UNREAD, and the name it stopped at gets the certain
   * block that refuses the script unread (FIX-308).
   */
  const closestDeclared = (name: string, bindings: readonly Binding[], position: Position, classLike = false): string | undefined | typeof TYPO_UNREAD => {
    if (typos?.bindings !== bindings) typos = typoIndex(bindings);
    const typo = typos.closest(name, classLike);
    if (typo === TYPO_UNREAD) typoBound ??= typoBoundFinding(name, position);
    return typo;
  };

  const typoBoundFinding = (name: string, position: Position): Reported => ({
    rule: "CORR-UNDEFINED-VAR",
    action: "block",
    message:
      `${name} is not declared, and the check of whether an undeclared name is a typo of a declared one stopped here, ` +
      `at its bound of ${MAX_TYPO_WORK} steps: the script has too many undeclared names to compare with the declared names of a like length. ` +
      "It cannot tell whether this name or a later one is a typo, so the script is refused unread, whatever the flags.",
    position,
    fix: "Split the script into smaller scripts, or declare the names it uses.",
    certain: true,
  });

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const method = staticPropertyName(callee);
    if (method === undefined) return;
    if (!options.raw) definePrintPath(node, callee, method, ctx);
    // FIX-041: copying members into a value whose type does not vouch (a global, gs, A4S, `new Object(A4S)`) may replace what a type rests on.
    if (!options.raw && MEMBER_COPIERS.has(method)) {
      const target = node.arguments[0];
      if (!target || target.type === "SpreadElement" || typeBasis(target, ctx) === undefined) copiesInto = true;
    }
    const receiver = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    if (receiver === "gs" && OUTPUT_CALLS.has(method)) output = true;
    if (options.scoped && receiver === "gs" && GLOBAL_ONLY_GS.has(method)) {
      report(ctx, {
        rule: "CORR-GS-PRINT-SCOPED",
        action: "block",
        message: `gs.${method}() is available only in the global scope; in a scoped application the call fails${method === "print" ? ", even inside try/catch" : ""}.`,
        position: positionOf(callee.property),
        fix: method === "sleep" ? "Remove gs.sleep()." : "Use gs.info().",
      });
    }
    if ((method === "push" || method === "unshift") && ctx.loops.length) {
      const drivers = nextLoopDrivers(ctx);
      if (!drivers.size || ctx.valueOf(callee.object).some((v) => v.kind === "GR" || v.kind === "Element")) return;
      for (const arg of node.arguments) {
        if (arg.type === "SpreadElement") continue;
        const element = reusedElement(arg, ctx, drivers);
        if (element) return pushElement(ctx, element, `${sourceName(callee) || method}()`);
      }
    }
  };

  const visitAssignment = (node: AnyNode & { type: "AssignmentExpression" }, ctx: WalkContext): void => {
    // `JSON = …` replaces the global the wrapper prints with (B-227); a declared JSON is the script's own.
    if (!options.raw && node.left.type === "Identifier" && node.left.name === "JSON" && (ctx.binding(node.left)?.kind ?? "implicit") === "implicit") {
      const position = positionOf(node.left);
      reportInternal(ctx, printPathFinding("JSON", position, ctx.source?.snippet(position.line, position.column) ?? ""));
    }
    if (node.operator !== "=" || node.left.type !== "MemberExpression" || !ctx.loops.length) return;
    const drivers = nextLoopDrivers(ctx);
    if (!drivers.size) return;
    const target = node.left;
    if (target.object.type === "ThisExpression" || ctx.valueOf(target.object).some((v) => v.kind === "GR" || v.kind === "Element")) return;
    const element = reusedElement(node.right, ctx, drivers);
    if (element) pushElement(ctx, element, `${sourceName(target) || "This assignment"} =`);
  };

  const visitBinary = (node: BinaryExpression, ctx: WalkContext): void => {
    if (node.operator !== "===" && node.operator !== "!==") return;
    const sides: Array<[Expression | AnyNode, Expression | AnyNode]> = [
      [node.left, node.right],
      [node.right, node.left],
    ];
    for (const [element, other] of sides) {
      if (!isElement(ctx.valueOf(element))) continue;
      const o = unwrap(other);
      const literal =
        (o.type === "Literal" && o.value !== null && o.regex === undefined) || o.type === "TemplateLiteral" || ctx.values.stringOf(o) !== undefined;
      if (!literal) continue;
      const name = sourceName(element) || "The field";
      report(ctx, {
        rule: "CORR-STRICT-EQ-ELEMENT",
        action: "warn",
        message: `${name} is a GlideElement object, so ${node.operator} with a primitive is always ${node.operator === "===" ? "false" : "true"}.`,
        position: positionOf(node),
        fix: `Compare the value: ${valueRead(element, ctx) ?? `String(${name})`} ${node.operator} …`,
      });
      return;
    }
  };

  const visitReturn = (node: ReturnStatement, ctx: WalkContext): void => {
    if (ctx.fn.node.type !== "Program" || !node.argument) return;
    output = true;
    const found = javaValue(node.argument, ctx, 0);
    if (!found) return;
    const what =
      found.kind === "GR"
        ? "a GlideRecord: the result shows only its table and sys_id"
        : found.kind === "Element"
          ? "a GlideElement: the result shows String(element), its raw value"
          : "a Java object: the result shows String(object)";
    report(ctx, {
      rule: "CORR-RETURN-JAVA",
      action: "info",
      message: `${sourceName(found.node) || "The returned value"} is ${what}.`,
      position: positionOf(found.node),
      fix: "Return plain values: gr.getValue('field'), gr.getDisplayValue('field'), String(x).",
    });
  };

  const javaValue = (expr: AnyNode, ctx: WalkContext, depth: number): { node: AnyNode; kind: string } | undefined => {
    const e = unwrap(expr);
    if (e.type === "ObjectExpression" && depth < 3) {
      for (const p of e.properties)
        if (p.type === "Property") {
          const found = javaValue(p.value, ctx, depth + 1);
          if (found) return found;
        }
      return undefined;
    }
    if (e.type === "ArrayExpression" && depth < 3) {
      for (const el of e.elements)
        if (el && el.type !== "SpreadElement") {
          const found = javaValue(el, ctx, depth + 1);
          if (found) return found;
        }
      return undefined;
    }
    const values = likely(ctx.valueOf(e));
    const java =
      values.length > 0 &&
      values.every((v) => v.kind === "GR" || v.kind === "Element" || v.kind === "User" || v.kind === "Session" || (v.kind === "Class" && isJavaClass(v.name)));
    return java ? { node: e, kind: values[0]!.kind } : undefined;
  };

  const visitCatch = (node: CatchClause, ctx: WalkContext): void => {
    if (node.body.body.length > 0) return;
    const text = ctx.source?.text.slice(node.body.start + 1, node.body.end - 1) ?? "";
    if (text.trim() !== "") return;
    report(ctx, {
      rule: "CORR-EMPTY-CATCH",
      action: "warn",
      message: "This catch block is empty: it swallows the error, and the run reports success without the cause.",
      position: positionOf(node),
      fix: "Log the error with gs.error(String(e)), return it, or let it throw.",
    });
  };

  /** `gr.short_description.name`: a walk through a field that is not a reference (knowledge). */
  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (!options.raw) {
      const written = parent?.type === "AssignmentExpression" && parent.left === node && parent.operator === "=";
      scopeMember(node.property, node.computed, node.object, written, ctx);
      if (isWritten(node, ctx)) printPath(node.object, keyNames(node.property, node.computed, ctx), node.property, ctx);
      // FIX-041: a member the script writes on a value whose type does not vouch (A4S, gs, a global,
      // a prototype, `new Object(A4S)`) may re-point `A4S.params` while a for-in loop reads it, or
      // replace a name a type rests on; on a record, a field, a literal or a string (`out.table = …`)
      // it replaces neither. One named like a scope member, or a define call, may make that name
      // enumerable; a write by a name the analyzer cannot resolve, on a value whose type does not
      // vouch (`this[k] = v`), may be any of them.
      const names = keyNames(node.property, node.computed, ctx);
      if (isWritten(node, ctx) || (parent?.type === "UnaryExpression" && parent.operator === "delete")) {
        const untyped = typeBasis(node.object, ctx) === undefined;
        if (untyped) for (const name of names) writtenMembers.add(name);
        if (names.some((name) => SCOPE_MEMBERS.has(name))) enumerable = true;
        if (names.includes("__proto__")) definer = true;
        if (node.computed && !resolvedKey(node.property, ctx) && untyped) opaqueWrite = true;
        const object = unwrap(node.object);
        if (object.type === "Identifier" && object.name === "arguments") argumentsWritten = true;
      } else if (names.includes("arguments")) argumentsEscape = true;
      if (names.some((name) => MEMBER_DEFINERS.has(name))) definer = true;
      if (names.some((name) => MEMBER_COPIERS.has(name)) && !(parent?.type === "CallExpression" && parent.callee === node)) copiesInto = true;
      if (node.computed && !storedOnly(node, ctx)) computedRead(node.property, node.object, ctx);
    }
    if (!options.walkPath) return;
    if (parent?.type === "MemberExpression" && parent.object === node) return;
    const called = parent?.type === "CallExpression" && parent.callee === node;
    for (const value of ctx.valueOf(node)) {
      if (value.kind !== "Element" || value.table === null) continue;
      let path = called ? value.path.slice(0, -1) : value.path;
      while (path.length > 1 && ELEMENT_METHODS.has(path[path.length - 1]!)) path = path.slice(0, -1);
      if (path.length < 2) continue;
      const walk = options.walkPath(value.table, path);
      if (!walk || walk.ok || walk.reason !== "not-reference" || walk.at === 0) continue;
      const through = path[walk.at - 1]!;
      report(ctx, {
        rule: "CORR-DOTWALK-UNKNOWN",
        action: "block",
        message: `${sourceName(node) || path.join(".")} walks through ${through}, which is not a reference field, so .${walk.segment} does not exist.`,
        position: positionOf(node),
        fix: `Read ${through} itself, or walk through a reference field.`,
      });
      return;
    }
  };

  const finish = (ctx: FinishContext): void => {
    if (!options.raw) {
      // FIX-041: a read waits here when its receiver is typed or a for-in loop vouches for its key.
      // A typed value vouches only while the script cannot have forged its type: it defines no
      // member or prototype and reads no descriptor, copies nothing into a value the analyzer
      // cannot type, writes on such a value no member by a name it cannot resolve (which may be
      // the global object, gs or A4S) and none named like what the type rests on (a constructor's
      // `prototype` too) or like a global the script assigns, has no binding named `arguments`
      // (which may hold an arguments object whatever its definitions say), and has no `with`, Proxy
      // or Reflect; a record (which may come from `A4S.table`) also while the script does not both
      // reach `A4S.table` and use its own top-level `arguments`, which can re-point the wrapper's
      // `A4S` parameter. A for-in key reads only the loop's object while nothing changes it: a
      // `with` may stand for the loop's object or its key, a Proxy (or Reflect, which can build
      // one's traps) may enumerate any key, and a define call may make a scope member enumerable.
      // `A4S.params`, a plain object, stays the wrapper's while the script writes no member of that
      // name and A4S reaches nothing but its own members (not through the script's own top-level
      // `arguments` either). Any other object may hold a scope member unless no `arguments` object
      // reaches it, no scope member becomes enumerable, and, for a parameter, no write of
      // `arguments[i]` re-points it.
      const assigned = ctx.scopes.bindings.some((b) => (b.kind === "implicit" && writtenMembers.has(b.name)) || b.name === "arguments");
      const forged = definer || copiesInto || opaqueWrite || sawWith || sawReflection || assigned;
      const voided = (name: string): boolean => writtenMembers.has(name) || (name === "table" && wrapperArguments && a4sTable);
      const loopHolds = ({ links, param }: NonNullable<PendingRead["forIn"]>): boolean =>
        !sawWith &&
        !sawReflection &&
        !definer &&
        (links.length > 0 ? !a4sEscapes && !links.some((link) => writtenMembers.has(link)) : !argumentsEscape && !enumerable && !(param && argumentsWritten));
      for (const read of pendingReads) {
        const typed = read.typedBy !== undefined && !forged && !read.typedBy.some(voided);
        if (!typed && !(read.forIn && loopHolds(read.forIn))) reportInternal(ctx, read.finding(read.typedBy !== undefined));
      }
      // Every use of the internals, declared, assigned or only read (B-227).
      const internals = [
        ...ctx.scopes.bindings.filter((b) => WRAPPER_INTERNALS.includes(b.name)).flatMap((b) => b.references),
        ...ctx.scopes.unresolved.filter((id) => WRAPPER_INTERNALS.includes(id.name)),
      ].sort((a, b) => a.start - b.start);
      for (const id of internals) {
        const at = positionOf(id);
        reportInternal(ctx, wrapperInternalFinding(id.name, at, ctx.source?.snippet(at.line, at.column) ?? ""));
      }
      for (const binding of ctx.scopes.bindings) {
        if (!WRAPPER_NAMES.includes(binding.name) || WRAPPER_INTERNALS.includes(binding.name)) continue;
        const at = binding.declarations[0] ?? binding.definitions[0]?.target;
        if (!at) continue;
        report(ctx, {
          rule: "CORR-RESERVED-NAME",
          action: "block",
          message: `${binding.name} is a name the run's wrapper uses (A4S.params and the A4S helpers); the script must not ${binding.kind === "implicit" ? "assign" : "declare"} it.`,
          position: positionOf(at),
          fix: `Rename ${binding.name}.`,
        });
      }
    }
    // `n++` or `n += 1` on a name never declared nor assigned with `=` reads it first.
    for (const binding of ctx.scopes.bindings) {
      if (binding.kind !== "implicit" || undefinedNames.has(binding.name) || serverGlobal(binding.name)) continue;
      if (!options.raw && WRAPPER_INTERNALS.includes(binding.name)) continue;
      if (!binding.definitions.every((d) => d.kind === "update" || d.kind === "compound")) continue;
      const at = positionOf(binding.references[0]!);
      const typo = closestDeclared(binding.name, ctx.scopes.bindings, at);
      undefinedNames.add(binding.name);
      if (typo !== TYPO_UNREAD) undefinedUses.push(undefinedVar(binding.name, typo, at));
    }
    // FIX-308: a check that stopped at its bound refuses the script, whatever guards its names.
    if (typoBound) report(ctx, typoBound);
    for (const use of undefinedUses) if (!guarded.has(use.name)) report(ctx, use);
    for (const record of tracker.records(ctx)) recordRules(record, ctx);
    for (const finding of bulkUpdateTraps(tracker, paths, ctx)) report(ctx, finding);
    for (const finding of unloaded.findings(ctx)) report(ctx, finding);
    if (!output && !options.raw) {
      const at = lastStatement ?? ctx.program;
      report(ctx, {
        rule: "CORR-NO-OUTPUT",
        action: "info",
        message: "The script returns no value and prints nothing: the run will return nothing.",
        position: { line: at.loc?.start.line ?? 1, column: (at.loc?.start.column ?? 0) + 1 },
        fix: "End with return <the answer>;",
      });
    }
  };

  const recordRules = (record: RecordUse, ctx: FinishContext): void => {
    const name = record.binding.name;
    const calls = record.members.filter((m): m is MemberUse & { call: CallExpression } => m.call !== undefined);
    const queries = calls.filter((m) => m.name === "query" || m.name === "_query");

    // CORR-NEXT-BEFORE-QUERY: only query building and row reads, and the record is never loaded.
    if (record.fresh && !record.escapes && queries.length === 0) {
      const known = record.members.every((m) =>
        m.call ? m.name !== undefined && (QUERY_BUILDING.has(m.name) || ROW_READS.has(m.name) || ROW_NEUTRAL.has(m.name)) : !m.assigned,
      );
      const read = calls.find((m) => ROW_READS.has(m.name ?? ""));
      if (known && read) {
        const loop = read.name === "next" || read.name === "_next" || read.name === "hasNext";
        report(ctx, {
          rule: "CORR-NEXT-BEFORE-QUERY",
          action: "block",
          message: loop
            ? `${name}.${read.name}() reads rows, but ${name}.query() is never called: it returns false${read.loopTest ? " and the loop never runs" : ""}.`
            : `${name}.${read.name}() reads a record that was never loaded: ${name}.query() or ${name}.get() is never called.`,
          position: positionOf(read.member.property),
          fix: `Call ${name}.query() after adding the conditions.`,
        });
      }
    }

    // CORR-QUERY-ORDER: a condition, limit or order added after the last query().
    if (queries.length && !record.escapes) {
      const last = queries[queries.length - 1]!.call.start;
      for (const m of calls) {
        if (m.call.start <= last || !QUERY_CHANGES.has(m.name ?? "")) continue;
        report(ctx, {
          rule: "CORR-QUERY-ORDER",
          action: "warn",
          message: `${name}.${m.name}() comes after ${name}.query(): it does not change the rows already queried.`,
          position: positionOf(m.member.property),
          fix: `Move it before ${name}.query(), or call query() again after it.`,
        });
      }
    }

    // CORR-AGG-NO-AGGREGATE: getAggregate of an aggregate that was never added.
    if (record.cls === "GlideAggregate" && !record.escapes) {
      const literal = (m: MemberUse & { call: CallExpression }): [string, string] | undefined => {
        const [type, field] = m.call.arguments;
        if (!type || type.type === "SpreadElement") return undefined;
        const t = ctx.values.stringOf(type);
        const f = field === undefined ? "" : field.type === "SpreadElement" ? undefined : ctx.values.stringOf(field);
        return t === undefined || f === undefined ? undefined : [t.toUpperCase(), f];
      };
      const added = calls.filter((m) => m.name === "addAggregate").map(literal);
      if (!added.includes(undefined) && !calls.some((m) => m.name === "addTrend")) {
        for (const m of calls) {
          if (m.name !== "getAggregate") continue;
          const wanted = literal(m);
          if (!wanted || added.some((a) => a![0] === wanted[0] && a![1] === wanted[1])) continue;
          const args = wanted[1] ? `'${wanted[0]}', '${wanted[1]}'` : `'${wanted[0]}'`;
          report(ctx, {
            rule: "CORR-AGG-NO-AGGREGATE",
            action: "block",
            message: `${name}.getAggregate(${args}) reads an aggregate that ${name}.addAggregate(${args}) never added: it returns nothing.`,
            position: positionOf(m.member.property),
            fix: `Call ${name}.addAggregate(${args}) before ${name}.query().`,
          });
        }
      }
    }

    // CORR-AGG-IMPLICIT-GROUP: one record, defined once, that no other code can reach.
    if (record.cls === "GlideAggregate" && record.fresh && !record.escapes && record.binding.definitions.length === 1) {
      const found = implicitGroup(calls, record.members, ctx.values, parentMap(ctx.program));
      // The group the script reads: groupBy() replaces the aggregated field's grouping, not an ordering's.
      const groupFix = (type: string | undefined): string | undefined => {
        if (!found?.group.length || found.group.length > MAX_FIX_GROUPS) return undefined;
        const groupBys = found.group.map((field) => `${name}.groupBy(${field === undefined ? "…" : `'${field}'`});`).join(" ");
        const others = found.others ? ` and take out every order by another field,` : "";
        return `Add ${groupBys} before ${name}.query()${others} for that group's ${type ?? "answer"}, or ${name}.setGroup(false); for every matching row's.`;
      };
      if (found && found.type === undefined) {
        const order = `${name}.${found.use.name}(${found.field === undefined ? "…" : `'${found.field}'`})`;
        report(ctx, {
          rule: "CORR-AGG-IMPLICIT-GROUP",
          action: "block",
          message:
            `${order} without ${name}.setGroup(false) also groups the rows by ${found.field ?? "that field"}, ` +
            `so the one ${name}.next() reads the first group only, not every matching row.`,
          position: positionOf(found.use.member.property),
          fix: groupFix(undefined) ?? `Add ${name}.setGroup(false); before ${name}.query(), or do not order ${name}.`,
        });
      } else if (found) {
        const { use, type, field, ordered } = found;
        const added = field === undefined ? `'${type}', …` : `'${type}', '${field}'`;
        report(ctx, {
          rule: "CORR-AGG-IMPLICIT-GROUP",
          action: "block",
          message:
            `${name}.addAggregate(${added}) without ${name}.setGroup(false) groups the rows by ${field ?? "that field"}, ` +
            // The first group of an ordered query may hold the right value (the newest date first).
            (ordered
              ? `so the one ${name}.next() reads the first group in the script's order only, not every matching row.`
              : `so the one ${name}.next() reads the first group's ${type}, not the ${type} of every matching row.`),
          position: positionOf(use.member.property),
          fix: groupFix(type) ?? `Add ${name}.setGroup(false); before ${name}.query().`,
        });
      }
    }

    // CORR-GET-UNCHECKED: get() as a statement, then the fields are read.
    // FIX-090: fields are read after a get() exactly when the last read of one comes after it.
    let lastRead = -1;
    for (const m of record.members) if (m.call ? FIELD_READS.has(m.name ?? "") : !m.assigned) lastRead = Math.max(lastRead, m.member.start);
    for (const get of calls) {
      if ((get.name !== "get" && get.name !== "_get") || get.used || lastRead <= get.call.end) continue;
      report(ctx, {
        rule: "CORR-GET-UNCHECKED",
        action: "info",
        message: `${name}.${get.name}() returns false when no record matches; the result is ignored and the fields are read anyway.`,
        position: positionOf(get.member.property),
        fix: `if (!${name}.get(…)) { return 'not found'; }`,
      });
    }
  };

  /** B-030: what a jump leaves (a break, a continue), or its function (a return, a throw). */
  function visitJump(node: AnyNode, ctx: WalkContext): void {
    let from: AnyNode | undefined;
    if (node.type === "BreakStatement" || node.type === "ContinueStatement")
      for (let i = ctx.ancestors.length - 1; i >= 0 && !from; i--) {
        const p = ctx.ancestors[i]!;
        if (
          node.label
            ? p.type === "LabeledStatement" && p.label.name === node.label.name
            : isLoop(p) || (node.type === "BreakStatement" && p.type === "SwitchStatement")
        )
          from = p;
      }
    paths.jumps.push({ start: node.start, fn: ctx.fn.node, from });
  }

  const own: WalkRule = {
    name: "correctness",
    // A member read by reflection is that member (FIX-112).
    reflected: true,
    enter: {
      Identifier: visitIdentifier,
      CallExpression: visitCall,
      AssignmentExpression: visitAssignment,
      BinaryExpression: visitBinary,
      ReturnStatement(node, ctx) {
        visitJump(node, ctx);
        visitReturn(node, ctx);
      },
      CatchClause: visitCatch,
      MemberExpression: visitMember,
      IfStatement(node, ctx) {
        for (const arm of [node.consequent, node.alternate]) {
          if (!arm) continue;
          paths.choiceOf.set(arm, node);
          if (leavesFunction(arm) && inPlainBlocks(ctx.ancestors)) paths.leaving.add(arm);
        }
      },
      ConditionalExpression(node) {
        paths.choiceOf.set(node.consequent, node);
        paths.choiceOf.set(node.alternate, node);
      },
      SwitchStatement(node) {
        for (const arm of node.cases) {
          paths.choiceOf.set(arm, node);
          if (!arm.consequent.some((statement) => exits(statement))) paths.fallsOn.add(arm);
        }
      },
      TryStatement(node) {
        paths.skippable.push(node.block);
      },
      LabeledStatement(node) {
        if (!isLoop(node.body)) paths.skippable.push(node);
      },
      DoWhileStatement(node) {
        paths.skippable.push(node.body);
      },
      BreakStatement: visitJump,
      ContinueStatement: visitJump,
      ThrowStatement: visitJump,
      ObjectPattern(node, ctx) {
        if (options.raw) return;
        // `var { __parent__: p } = f` reads f.__parent__; the source is unknown in a parameter.
        const parent = ctx.parent;
        const source =
          parent?.type === "VariableDeclarator" && parent.id === node
            ? (parent.init ?? undefined)
            : parent?.type === "AssignmentExpression" && parent.left === node
              ? parent.right
              : undefined;
        for (const p of node.properties) if (p.type === "Property") scopeMember(p.key, p.computed, source, false, ctx);
        // `var { [n]: v } = f` reads f[n] (FIX-041); `var { arguments: a } = f` reads f.arguments,
        // and a define or copy function taken out of Object may change what a type rests on.
        for (const p of node.properties) {
          if (p.type !== "Property") continue;
          if (p.computed) computedRead(p.key, source, ctx);
          const names = keyNames(p.key, p.computed, ctx);
          if (names.includes("arguments")) argumentsEscape = true;
          if (names.some((name) => MEMBER_DEFINERS.has(name))) definer = true;
          if (names.some((name) => MEMBER_COPIERS.has(name))) copiesInto = true;
        }
      },
      ObjectExpression(node) {
        // `{ __proto__: x }` sets the literal's prototype (FIX-041): its type no longer vouches.
        for (const p of node.properties) {
          if (p.type !== "Property" || p.computed) continue;
          const key = p.key.type === "Identifier" ? p.key.name : p.key.type === "Literal" ? p.key.value : undefined;
          if (key === "__proto__") definer = true;
        }
      },
      WithStatement(node) {
        sawWith = true;
        withsAround.push(node);
      },
      Program(node) {
        lastStatement = node.body[node.body.length - 1];
      },
    },
    leave: {
      WithStatement() {
        withsAround.pop();
      },
    },
    finish,
  };
  return composeRules("correctness", [tracker.rule, own, unloaded.rule]);
}

// ---------------------------------------------------------------------------------------
// CORR-UM-* (B-030; OD-34 Q6): the traps of GlideRecord's updateMultiple()
//
// updateMultiple() writes every record its query matches with the values set on the record
// before it. Three ways to set them give another result than the script means (I3-SCR-08):
// - CORR-UM-ASSIGN, a block: a field set by direct assignment (`gr.f = v`, `gr[f] = v`). The
//   platform's documentation asks for setValue() with updateMultiple(): a direct assignment can
//   update every record of the table, not the ones the query matches.
// - CORR-UM-LIMIT, a warning: setLimit() or chooseWindow() does not bound updateMultiple(), which
//   the documentation says not to combine with them. The fix is keyset batches of update().
// - CORR-UM-CLEAR, a warning: setValue(f, '') does not clear the field; 'NULL' does.
// A record is the variable of a GlideRecord or GlideRecordSecure the record tracker follows, with
// its plain aliases (`var g = gr`, `var gr = g2 = new GlideRecord(t)`), through a chain of any
// length whose variables are each written once: an alias of a variable written again may hold
// another record, so it is not joined. A member use counts for an updateMultiple() it may come before:
// - in the same function, earlier in the text, on a path that may lead to it: not in the other
//   branch of one `if` or `?:`, nor in another `case` of one `switch` that ends before it, nor in a
//   branch of an `if` that ends in return or throw (outside a loop, a switch and a try) before it.
//   Where the same record may come round again, those count too: in a loop around both, and in a
//   function that may run again on a record from outside it, with no new value before the
//   updateMultiple() each time. A new value of the record's variables that always comes between the
//   two ends it; one that a condition (`gr ||= …` too), a jump, a try, a do-while or a label may
//   skip does not;
// - in another function, which may run first, unless each of the two functions always gives the
//   variable its own value before. A function made after the updateMultiple() counts too.
// updateMultiple() counts in any form the tracker sees by its name (`gr['updateMultiple']()`,
// `gr.updateMultiple.call(gr)`). A variable that may hold a helper's record in doubt is judged too
// (FIX-142): these rules only add findings. One that is also given its own value again (`gr = gr`)
// has no type, so it is not followed. --force or a comment lowers the block.

const UM_LIMITS: ReadonlySet<string> = new Set(["setLimit", "chooseWindow"]);

/** Which arms (see {@link MemberUse.arms}) cannot lead to code after them. */
interface Paths {
  /** The `if`, `?:` or `switch` each arm is a choice of: one run takes one of its arms. */
  readonly choiceOf: Map<AnyNode, AnyNode>;
  /** The cases of a switch that may fall through to the next one. */
  readonly fallsOn: Set<AnyNode>;
  /** The arms of an `if` that always leave the function, so nothing after them runs. */
  readonly leaving: Set<AnyNode>;
  /** The statements the code after them may follow though they did not run to their end: a try's block, a labelled statement, a do-while's body. */
  readonly skippable: AnyNode[];
  /** The jumps, in source order: the statement a break or a continue leaves, undefined for a return or a throw. */
  readonly jumps: Array<{ readonly start: number; readonly fn: AnyNode; readonly from: AnyNode | undefined }>;
}

/** True when the statement is, or holds at its top level, a return or a throw. */
const leavesFunction = (node: AnyNode): boolean =>
  node.type === "ReturnStatement" || node.type === "ThrowStatement" || (node.type === "BlockStatement" && node.body.some(leavesFunction));

/** True when only blocks and `if`s are around a node in its function: no loop, switch, try or label to go on from. */
function inPlainBlocks(ancestors: readonly AnyNode[]): boolean {
  let i = ancestors.length - 1;
  while (i >= 0 && (ancestors[i]!.type === "BlockStatement" || ancestors[i]!.type === "IfStatement")) i--;
  return i < 0 || ancestors[i]!.type === "Program" || isFunction(ancestors[i]!);
}

/** A new value of a record's variables: a use before it does not reach an updateMultiple() after it. */
interface NewValue {
  readonly start: number;
  /** Where the innermost statement around it that may end early ends: past it, the value may be missing. */
  readonly end: number;
  /** The last jump before it that may skip it; `lastExit` counts a return or a throw too. */
  readonly lastJump: number;
  readonly lastExit: number;
}

/** The ends of the innermost of nested `parts` around a position; Infinity outside them. */
function innermostEnds(parts: readonly AnyNode[]): (position: number) => number {
  const edges: Array<{ start: number; end: number }> = [];
  const open: AnyNode[] = [];
  const close = (position: number): void => {
    while (open.length && open[open.length - 1]!.end <= position) {
      const { end } = open.pop()!;
      edges.push({ start: end, end: open[open.length - 1]?.end ?? Infinity });
    }
  };
  for (const part of [...parts].sort(byStart)) {
    close(part.start);
    edges.push({ start: part.start, end: part.end });
    open.push(part);
  }
  close(Infinity);
  return (position) => edges[firstFrom(edges, position + 1) - 1]?.end ?? Infinity;
}

/** The expressions one of which gives `expr`'s value, through ?:, ||, &&, sequences and assignments; undefined past MAX_GUARD_DEPTH. */
function valueLeaves(expr: AnyNode, depth = 0): AnyNode[] | undefined {
  if (depth > MAX_GUARD_DEPTH) return undefined;
  const e = valueNode(expr);
  const parts =
    e.type === "ConditionalExpression"
      ? [e.consequent, e.alternate]
      : e.type === "LogicalExpression"
        ? [e.left, e.right]
        : e.type === "AssignmentExpression"
          ? LOGICAL_ASSIGNMENTS.has(e.operator)
            ? [e.left, e.right]
            : [e.right]
          : undefined;
  if (!parts) return [e];
  const out: AnyNode[] = [];
  for (const part of parts) {
    const leaves = valueLeaves(part, depth + 1);
    if (!leaves) return undefined;
    for (const leaf of leaves) out.push(leaf);
  }
  return out;
}

/** Where the part of a loop that runs on every pass starts: after a for loop's init and a for-in's object. */
const repeatedFrom = (loop: AnyNode): number =>
  loop.type === "ForStatement"
    ? (loop.init?.end ?? loop.start)
    : loop.type === "ForInStatement" || loop.type === "ForOfStatement"
      ? loop.body.start
      : loop.start;

/** The new values looked at for one use and updateMultiple(), per arm; past them the use counts. */
const MAX_NEW_VALUES = 64;

/** How many of their first elements two lists share. */
function sharedStart(a: readonly AnyNode[], b: readonly AnyNode[]): number {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
}

/** The CORR-UM-* findings of the tracker's records (B-030). */
function bulkUpdateTraps(tracker: RecordTracker, paths: Paths, ctx: FinishContext): Reported[] {
  const tracked = new Map<Binding, RecordUse>();
  for (const record of tracker.records(ctx)) if (record.cls !== "GlideAggregate") tracked.set(record.binding, record);
  // The records joined by plain aliases (`var g = gr`), by union-find: linear in the variables,
  // whatever the length of a chain, and a cycle of aliases ends.
  const parent = new Map<Binding, Binding>();
  const find = (binding: Binding): Binding => {
    let root = binding;
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!;
    for (let b = binding; b !== root;) {
      const next = parent.get(b)!;
      parent.set(b, root);
      b = next;
    }
    return root;
  };
  // Every variable counts, so a chain goes on through a variable whose members nothing uses.
  for (const binding of ctx.scopes.bindings) parent.set(binding, binding);
  for (const binding of ctx.scopes.bindings) {
    const target = plainAlias(binding, ctx.scopes);
    if (target?.definitions.length === 1 && parent.has(target)) parent.set(find(binding), find(target));
  }
  const skippedFrom = innermostEnds(paths.skippable);
  const jumpsOf = new Map<AnyNode, Paths["jumps"]>();
  for (const jump of paths.jumps) {
    const list = jumpsOf.get(jump.fn);
    if (list) list.push(jump);
    else jumpsOf.set(jump.fn, [jump]);
  }
  // The function each variable of a group lives in, by the group's root; null when they differ, or
  // when one may hold a record from elsewhere: only a record of its own function is new on each run.
  const homes = new Map<Binding, AnyNode | null>();
  for (const binding of ctx.scopes.bindings) {
    const root = find(binding);
    let scope: Scope | null = binding.scope;
    while (scope && !(scope.node && isFunction(scope.node))) scope = scope.parent;
    const known = homes.get(root);
    const own = binding.definitions.every(
      (d) =>
        d.value !== undefined &&
        valueLeaves(d.value)?.every((leaf) => {
          if (leaf.type !== "Identifier") return leaf.type !== "MemberExpression";
          const held = ctx.scopes.resolve(leaf);
          return held ? find(held) === root : leaf.name === "undefined";
        }),
    );
    homes.set(root, own && scope?.node && (known === undefined || known === scope.node) ? scope.node : null);
  }
  const groups = new Map<Binding, RecordUse[]>();
  for (const record of tracked.values()) {
    const root = find(record.binding);
    const group = groups.get(root) ?? [];
    group.push(record);
    groups.set(root, group);
  }

  const out: Reported[] = [];
  for (const [root, group] of groups) {
    const uses = group.flatMap((record) => record.members.map((use) => ({ record, use })));
    const bulk = uses.filter(({ use }) => use.name === "updateMultiple" && !use.assigned);
    if (bulk.length === 0) continue;
    // Where each function gives one of the record's variables a new value, by the innermost arm around
    // it (undefined: none), in source order; a plain alias's own definition holds the same record.
    const values = new Map<AnyNode, Map<AnyNode | undefined, NewValue[]>>();
    for (const { binding } of group) {
      const target = plainAlias(binding, ctx.scopes);
      if (target && target !== binding && find(target) === root) continue;
      for (const { node, operator } of binding.definitions) {
        const write = tracker.writeAt(node);
        if (!write || LOGICAL_ASSIGNMENTS.has(operator ?? "")) continue;
        const byArm = values.get(write.fn) ?? new Map<AnyNode | undefined, NewValue[]>();
        values.set(write.fn, byArm);
        const jumps = jumpsOf.get(write.fn) ?? [];
        let lastExit = -1;
        let i = firstFrom(jumps, node.start) - 1;
        for (; i >= 0; i--) {
          const { start, from } = jumps[i]!;
          if (!from) lastExit = Math.max(lastExit, start);
          else if (from.start <= node.start && node.end <= from.end) break;
        }
        const lastJump = jumps[i]?.start ?? -1;
        const arm = write.arms[write.arms.length - 1];
        const list = byArm.get(arm);
        const made: NewValue = { start: node.start, end: skippedFrom(node.start), lastJump, lastExit: Math.max(lastExit, lastJump) };
        if (list) list.push(made);
        else byArm.set(arm, [made]);
      }
    }
    for (const byArm of values.values()) for (const list of byArm.values()) list.sort((a, b) => a.start - b.start);
    /** Where the last new value before `use` in its function that always comes before it starts; -1 when there is none. */
    const lastValue = (use: MemberUse): number => {
      const byArm = values.get(use.fn);
      let last = -1;
      if (byArm)
        for (const arm of [undefined, ...use.arms]) {
          const list = byArm.get(arm);
          if (!list) continue;
          let i = firstFrom(list, use.member.start) - 1;
          while (i >= 0 && list[i]!.start > last && list[i]!.end <= use.member.start) i--;
          if (i >= 0) last = Math.max(last, list[i]!.start);
        }
      return last;
    };
    // Per function, its updateMultiple() uses by place: the innermost arm, loop and skippable part
    // around them. Of the ones of one place after a use, the use reaches the first if it reaches any.
    interface Place {
      readonly uses: Array<{ readonly start: number; readonly value: number; readonly at: (typeof bulk)[number] }>;
      readonly arms: readonly AnyNode[];
      readonly loops: readonly AnyNode[];
    }
    const placesOf = new Map<AnyNode, Place[]>();
    const placeAt = new Map<AnyNode | undefined, Map<string, Place>>();
    for (const at of [...bulk].sort((a, b) => a.use.member.start - b.use.member.start)) {
      const { use } = at;
      const arm = use.arms[use.arms.length - 1];
      const inArm = placeAt.get(arm) ?? new Map<string, Place>();
      placeAt.set(arm, inArm);
      const loops = use.loops.filter((loop) => inside(use.fn, loop));
      const key = `${use.fn.start}:${skippedFrom(use.member.start)}:${loops[loops.length - 1]?.start ?? -1}`;
      let place = inArm.get(key);
      if (!place) {
        inArm.set(key, (place = { uses: [], arms: use.arms, loops }));
        const list = placesOf.get(use.fn);
        if (list) list.push(place);
        else placesOf.set(use.fn, [place]);
      }
      place.uses.push({ start: use.member.start, value: lastValue(use), at });
    }
    const inOrder = [...placesOf].map(([fn, places]) => ({ fn, uses: places.flatMap((place) => place.uses).sort(byStart) }));
    const first = inOrder.map(({ uses: list }) => list[0]!.at);
    const handed = inOrder.flatMap(({ uses: list }) => list.find(({ value }) => value < 0)?.at ?? []);
    /** The updateMultiple() of its own function that `use` may come before, if any. */
    const beforeInFunction = (use: MemberUse): (typeof bulk)[number] | undefined => {
      const end = use.member.end;
      const byArm = values.get(use.fn);
      const own = byArm ? use.arms.flatMap((arm) => [byArm.get(arm) ?? []]) : [];
      /** True when a new value on the use's own path always comes after it and before `to`, whatever jumps between. */
      const renewed = (to: number, jump: "lastJump" | "lastExit"): boolean =>
        [byArm?.get(undefined) ?? [], ...own].some((list) => {
          const from = firstFrom(list, end);
          const until = Math.min(list.length, from + MAX_NEW_VALUES);
          for (let i = from; i < until && list[i]!.start < to; i++) if (list[i]![jump] < end && to < list[i]!.end) return true;
          return false;
        });
      let left = use.arms.length - 1;
      while (left >= 0 && !paths.leaving.has(use.arms[left]!)) left--;
      const loops = use.loops.filter((loop) => inside(use.fn, loop));
      const runsAgain = use.fn.type !== "Program" && homes.get(root) !== use.fn;
      let found: Place["uses"][number] | undefined;
      for (const place of placesOf.get(use.fn) ?? []) {
        const to = place.uses[firstFrom(place.uses, end)];
        if (!to || (found && found.start < to.start) || to.value >= end) continue;
        // The first arm they do not share.
        const shared = sharedStart(use.arms, place.arms);
        const mine = use.arms[shared];
        const other = place.arms[shared];
        const choice = mine && paths.choiceOf.get(mine);
        const apart = left >= shared || (choice !== undefined && other !== undefined && paths.choiceOf.get(other) === choice && !paths.fallsOn.has(mine!));
        if (apart || renewed(to.start, "lastJump")) {
          // Not on one run of the code around both, but a next run of it may start with the same record.
          const loop = place.loops[sharedStart(loops, place.loops) - 1];
          const nextPass = loop !== undefined && to.value < repeatedFrom(loop) && !renewed(loop.end - 1, "lastJump");
          if (!nextPass && (!runsAgain || to.value >= 0 || renewed(use.fn.end - 1, "lastExit"))) continue;
        }
        found = to;
      }
      return found?.at;
    };
    // The updateMultiple() that `use` may come before, if any.
    const before = (use: MemberUse): (typeof bulk)[number] | undefined =>
      beforeInFunction(use) ?? (lastValue(use) < 0 ? first : handed).find(({ use: u }) => u.fn !== use.fn);
    for (const { record, use } of uses) {
      const at = before(use);
      if (!at) continue;
      const name = record.binding.name;
      const bulkCall = `${at.record.binding.name}.updateMultiple()`;
      if (use.assigned) {
        out.push({
          rule: "CORR-UM-ASSIGN",
          action: "block",
          message:
            `${name}.${use.name ?? "[…]"} = … sets ${use.name === undefined ? "a field" : `the field ${use.name}`} by direct assignment before ${bulkCall}: ` +
            "the platform's documentation asks for setValue() with updateMultiple(), and a direct assignment can update every record " +
            "of the table instead of the records the query matches.",
          position: positionOf(use.member),
          fix: `Set it with ${name}.setValue('${use.name ?? "field"}', value) before ${bulkCall}.`,
        });
        continue;
      }
      // Called, or taken to be run another way (`gr.setLimit.call(gr, 10)`).
      if (UM_LIMITS.has(use.name ?? "")) {
        out.push({
          rule: "CORR-UM-LIMIT",
          action: "warn",
          message:
            `${name}.${use.name}() does not bound ${bulkCall}, which the platform's documentation says not to combine with ` +
            "setLimit() or chooseWindow(): it may update every record the query matches.",
          position: positionOf(use.member.property),
          fix:
            "Update in keyset batches instead: orderBy('sys_id'), addQuery('sys_id', '>', the last sys_id of the batch before), " +
            "setLimit(n), query(), then update() each record in a next() loop.",
        });
      }
      if (use.call && use.name === "setValue") {
        const [fieldArg, valueArg] = use.call.arguments;
        if (!valueArg || valueArg.type === "SpreadElement" || ctx.values.stringOf(valueArg) !== "") continue;
        const field = fieldArg && fieldArg.type !== "SpreadElement" ? ctx.values.stringOf(fieldArg) : undefined;
        const shown = field === undefined ? "the field" : field;
        out.push({
          rule: "CORR-UM-CLEAR",
          action: "warn",
          message: `${name}.setValue(${field === undefined ? "…" : `'${field}'`}, '') before ${bulkCall} does not clear ${shown}: an empty string leaves it as it is.`,
          position: positionOf(use.member.property),
          fix: `${name}.setValue(${field === undefined ? "…" : `'${field}'`}, 'NULL');`,
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// CORR-UPDATE-UNLOADED (B-037; OD-54 I4-U5, OD-34 Q6)
//
// update(), updateWithReferences() or deleteRecord() on a GlideRecord or GlideRecordSecure that
// nothing loaded on the path to the call: an update then inserts a new record (I4-SCR-04's p17),
// and deleteRecord() has no record to delete. A4S.mustUpdate(gr) is judged as gr.update(): it
// throws at run time, and the agent learns it before anything is sent. A variable is judged when
// it may hold such a record; its other values (null, a string, …) throw on update(). "Loaded on
// the path" is read from source order and structure, within the write's own function, not from a
// control-flow graph:
// - a guard around the write (if, ?:, &&, ||, the body or update clause of a while or for loop)
//   whose test holds only once a get(), next() or isValidRecord() returned true or an insert() or
//   update() ran; `!`, `&&`, `||`, a comparison with true or false, a result stored in a variable
//   and a flag (a declared variable set only where such a load holds) are followed;
// - an exit before the write in its block or an enclosing one: `if (!gr.get(id)) return;`
//   (return, throw, break or continue), or the same with an else;
// - an insert() or an earlier update() that always runs before the write in such a block;
// and no call that may unload the record between that load and the write: another get() or
// next(), query(), initialize(), newRecord(), deleteRecord(), a method called by a name the
// analyzer cannot read (a tagged template calls its tag), one called through `(0, gr)`, `gr || x`
// or `(x = gr)`, a new value of the variable, one in the write's own arguments, one of these in a
// loop around the write that the load is outside of (in a for loop's body, for a write in its
// update clause), or one in another function (except the function that declares the variable and
// encloses the write's). An unload in the other branch of an if or ?: than the write, or in an
// if's branch that always leaves before it (return, throw, or a break or continue out of a
// statement around the write, with no try between), cannot come between them on one run of the
// code around both. A variable written once with another record variable, or with an assignment
// to one (`var g = gr`, `var gr = g2 = new GlideRecord(t)`), is that record; another variable
// that may hold it (`var g = gr || null`, `x = gr` in an expression, one written more than once)
// counts with its calls, though its loads prove nothing. The finding is certain when no load call and no hand-over of the record (as an
// argument, a tagged template's value too, a property or array value, a returned, thrown or
// assigned value) can come before the write, and every value the variable can hold there is a
// record made in place (new GlideRecord(…), A4S.table(…), a ?: of them) or no record at all;
// otherwise it is uncertain, and --force lowers it.
//
// Since FIX-252 it follows a record further (own-calls.ts):
// - a parameter holds the records the script's calls give it: a write on it is judged in its
//   function and, where nothing there loads the record, at each of those calls, as if the call were
//   the write;
// - a function of the script that the record is given to unloads it at the call when its body may:
//   by one of the calls above, by giving it to another function that may, or by handing it to code
//   the analyzer does not see. Code outside the script that gets the record directly is not followed.
//   A function that keeps it in a variable of the code around it, unloaded somewhere, may unload it
//   at any later time;
// - what unloads a parameter's record by another name while its function runs unloads the parameter:
//   another parameter that a call gives the same record (`s(gr, gr)`), or the record's own variable;
// - where the write's function may run again before it returns, a call that leads there unloads a
//   record that the function unloads through a variable of the code around it;
// - an alias that outlives the turn of the loop or the call that makes the record (`first = gr`)
//   holds the same record only where it is written on this turn's path, after the record; elsewhere
//   only its own loads count for it;
// - a method called by a name the analyzer cannot read is a possible write too, a bound or stored
//   method unloads the record at each call that runs it and at each call it is given to, and one
//   bound into its own variable unloads each record it may be bound to.

/** The record methods CORR-UPDATE-UNLOADED judges; A4S.mustUpdate(gr) runs gr.update(). */
const UNLOADED_WRITES: ReadonlySet<string> = new Set(["update", "updateWithReferences", "deleteRecord"]);
/** Calls whose true result means the record is loaded. */
const TESTED_LOADS: ReadonlySet<string> = new Set(["get", "_get", "next", "_next", "isValidRecord"]);
/** Calls after which the record is loaded: an insert, and an update (it inserts a record nothing loaded). */
const RUN_LOADS: ReadonlySet<string> = new Set(["insert", "insertWithReferences", "update", "updateWithReferences"]);
/** Calls after which an earlier load may no longer hold: another row or none, or a new record. */
const UNLOADS: ReadonlySet<string> = new Set(["get", "_get", "next", "_next", "query", "_query", "initialize", "newRecord", "deleteRecord"]);
/** Assignments whose right side runs only sometimes. */
const LOGICAL_ASSIGNMENTS: ReadonlySet<string> = new Set(["||=", "&&=", "??="]);
/** How far a guard's test is followed (`!`, `&&`, `||`, a comparison, a stored result, a flag); deeper proves no load (fail closed). */
export const MAX_GUARD_DEPTH = 32;
/**
 * The variables one record may have, itself and its plain aliases; past it no load is proven and no
 * write is certain (fail closed). A variable past it whose value the values do not know is still a
 * record, and A4S past it still makes one with table().
 */
export const MAX_RECORD_ALIASES = 64;
/** The earlier statements searched for one write's load; past it no load is proven (fail closed). */
export const MAX_PATH_STATEMENTS = 1000;
/** The steps (tests read, statements searched) spent reading the variables of one write's guards; past it they prove no load (fail closed). */
export const MAX_GUARD_WORK = 10_000;
/** The resets skipped for one write as unable to run between a load and it (`apart`); past it the next one counts (fail closed). */
export const MAX_SKIPPED_RESETS = 64;

/** The calls of a method bound into its own variable that are read as running on each record it may be bound to; past it no load is proven (fail closed). */
export const MAX_UNBOUND_RUNS = 64;

/** The calls followed that are given a list or an object the record is kept in; past it no load is proven (fail closed). */
export const MAX_LIST_RUNS = 64;
/** The parameters of one function that calls may give the same record, whose unloads count for each other; past it no load on them is proven (fail closed). */
export const MAX_TWINS = 16;
/** The steps spent finding which parameters may hold a record that another function unloads by its own name; past it no load on a parameter is proven (fail closed). */
export const MAX_SHARED_WORK = 100_000;

/** What a call does to a record. */
interface RecordCall {
  /** The method that runs on the record: A4S.mustInsert(gr) runs insert(), A4S.mustUpdate(gr) update(). Undefined for a name the analyzer cannot read. */
  method: string | undefined;
  record: AnyNode;
  /** The method's name in the source, where a finding points. */
  at: AnyNode;
  /** `A4S.mustInsert` or `A4S.mustUpdate`, when the wrapper's helper makes the call. */
  helper?: string;
}

/** A write the walk saw. */
interface UnloadedWrite {
  /** The call, or the template whose tag is the method (`gr.update`x``). */
  call: CallNode;
  /** `update`, `updateWithReferences`, `deleteRecord` or `A4S.mustUpdate`; undefined for a name the analyzer cannot read. */
  method: string | undefined;
  record: AnyNode;
  /** The record's variable; undefined for a record the call makes in place. */
  binding: Binding | undefined;
  at: AnyNode;
  /** The call and the names of the methods it may run, wherever they are taken: no unload before the write. */
  own: ReadonlySet<AnyNode>;
  /** The call's enclosing nodes, outermost first. */
  ancestors: readonly AnyNode[];
  /** The function the call is in; the program for the script body. */
  fn: AnyNode;
}

/** Where a record is judged: a write, or a value given to a call. */
interface Site {
  /** The write, or the value given. */
  readonly at: AnyNode;
  /** Where the call around it ends: an argument before that runs first. */
  readonly end: number;
  readonly binding: Binding;
  /** What is no unload before it: the call itself. */
  readonly own: ReadonlySet<AnyNode>;
  readonly fn: AnyNode;
  /** Its enclosing nodes within its function, outermost first. */
  readonly path: readonly AnyNode[];
  /** The loops of them that repeat it. */
  readonly loops: readonly AnyNode[];
}

/** A call of a method on a value the analyzer cannot tell: one bound into its own variable. */
interface UnboundRun {
  readonly node: AnyNode;
  readonly fn: AnyNode;
  readonly method: string | undefined;
}

/** A use of a record variable other than as the object of its own member. */
interface RecordRef {
  binding: Binding;
  node: AnyNode;
  /** Where it acts, for its position: the call or member it is the record of, else the reference. */
  site: AnyNode;
  fn: AnyNode;
  /**
   * `alias`: only stored in the variables `holders`. `handed`: given to other code, as an argument
   * (a tagged template's value too), a property or array value, or a returned, thrown or assigned
   * value. `call`: the record a wrapper helper or `.call` runs `method` on. `member`: the object of
   * a member called through `(0, gr)`, `gr || x`, `c ? gr : x` or `(x = gr)`, or inside
   * `with (gr)`, or a value past MAX_GUARD_DEPTH; `method` undefined when unknown.
   */
  use: "alias" | "handed" | "call" | "member";
  method?: string;
  /** The methods one call may run on the record, when it may run several (FIX-106). */
  methods?: ReadonlyArray<string | undefined>;
  /** Where the method of a `member` is named; the write's own `at` for the write itself. */
  at?: AnyNode;
  /** For `handed`: what is handed on, the reference or what passes its value on. */
  value?: AnyNode;
  /** The variables the record is stored in on the way: `var g2 = gr || null`, `(x = gr).initialize()`. */
  holders: Binding[];
}

/** A place that may load or unload a record. */
interface Point {
  start: number;
  node: AnyNode;
  fn: AnyNode;
  /** The method's name where the record's member is read, the call that runs a method on the record another way, else the reference. */
  self: AnyNode;
  /** The function that declares the variable it acts on; the program for the script body's. */
  owner: AnyNode;
  /** The variable gets another value there: no call on the record it had. */
  given?: true;
}

/** A record variable with its plain aliases. */
interface RecordGroup {
  root: Binding;
  members: Set<Binding>;
  /** Past MAX_RECORD_ALIASES, or a cycle: no load is proven and no write is certain. */
  overflow: boolean;
  /** What may unload the record (UNLOADS calls, unknown methods, the root's writes), by function, each by position. */
  resets: Map<AnyNode, Point[]>;
  /** What may load it (loads of any kind, unknown methods, hand-overs to other code), by position. */
  loads: Point[];
  /** Where the record is given to a function of the script; `resets` gets the ones that may unload it when the group is first judged. */
  handed: Array<{ readonly places: readonly Place[]; readonly bound: boolean; readonly point: Point }>;
  /** How far `resets` is complete: with the calls in `handed`, and with what the record's other names do. */
  settled: "no" | "calls" | "all";
  /** It is handed to code the analyzer does not see. */
  unseen: boolean;
  /**
   * Where a function that may unload it later gets it: `.bind` keeps it as an argument, or the function
   * keeps it in a variable of the code around it. By function, each by position: from there on it may be unloaded anywhere.
   */
  adrift: Map<AnyNode, Point[]>;
  /** Its aliases that may hold the record of an earlier turn. */
  stale: ReadonlySet<Binding>;
}

/** What an expression's value is, for a record: `fresh` when it may be a record made in place, `unloaded` when every value is one or no record at all. */
interface Made {
  fresh: boolean;
  unloaded: boolean;
}

const methodName = memberNameOf;

/** The objects that hold a record's methods: `GlideRecord.prototype.update.call(gr)`. */
const RECORD_PROTOTYPES: ReadonlySet<string> = new Set(["GlideRecord.prototype", "GlideRecordSecure.prototype"]);

/** A value that may be a GlideRecord or GlideRecordSecure; a GlideAggregate's or GlideQuery's write is other rules'. */
const mayBeRecord = (values: ValueSet): boolean => values.some((v) => v.kind === "GR" && v.class !== "GlideAggregate");

/** The expression whose value `expr` is: `(0, gr)` and `(gr)` are `gr`. */
function valueNode(expr: AnyNode): AnyNode {
  let e = unwrap(expr);
  for (let i = 0; i < MAX_GUARD_DEPTH && e.type === "SequenceExpression"; i++) e = unwrap(e.expressions[e.expressions.length - 1]!);
  return e;
}

/**
 * What `globalThrough` gives when it stops at a bound while the chain goes on (more than
 * MAX_RECORD_ALIASES variables, or more than MAX_GUARD_DEPTH sequences): any global may lie past
 * it, so its callers read it as A4S where that fails closed.
 */
const PAST_BOUND = "(past the bound)";

/** The global `expr` names, through a chain of variables each written once with the next (`var api = A4S`); PAST_BOUND past the bounds. */
function globalThrough(expr: AnyNode, scopes: ScopeAnalysis): string | undefined {
  let e = valueNode(expr);
  for (let i = 0; i < MAX_RECORD_ALIASES; i++) {
    if (e.type === "SequenceExpression") return PAST_BOUND;
    const name = globalName(e, scopes) ?? aliasedGlobalName(e, scopes);
    if (name !== undefined || e.type !== "Identifier") return name;
    const d = scopes.resolve(e)?.definitions;
    if (d?.length !== 1 || (d[0]!.kind !== "init" && d[0]!.kind !== "assign") || !d[0]!.value) return undefined;
    e = valueNode(d[0]!.value);
  }
  return PAST_BOUND;
}

/**
 * The record call of `call`: `rec.m(…)`, `` rec.m`…` `` (a tag is called), `rec.m.call(r, …)` and `.apply(r, …)` on a record (they run
 * on `r`), and the wrapper's `A4S.mustInsert(r)` and `A4S.mustUpdate(r)`, through aliases of A4S
 * too; a `mustUpdate(r)` on a value the analyzer cannot type counts as A4S's, as for the write
 * rules (fail closed). Receivers and records are read through `(0, gr)`. Undefined for any other call.
 */
function recordCall(call: CallNode, scopes: ScopeAnalysis, values: Values): RecordCall | undefined {
  const callee = calledMember(call);
  if (!callee) return undefined;
  const name = methodName(callee, values);
  if (name === undefined) return undefined;
  // A tag's first argument is the list of the template's strings, never a record.
  const first = call.type === "CallExpression" ? call.arguments[0] : undefined;
  const arg = first && first.type !== "SpreadElement" ? valueNode(first) : undefined;
  const untyped = name === "mustUpdate" && values.valueOf(callee.object).some(isUntyped);
  const through = globalThrough(callee.object, scopes);
  // Past the bounds a mustUpdate is still judged (a write); a mustInsert is not taken for a load.
  if (untyped || through === "A4S" || (through === PAST_BOUND && name === "mustUpdate")) {
    const method = name === "mustInsert" ? "insert" : name === "mustUpdate" ? "update" : undefined;
    return method && arg ? { method, record: arg, at: callee.property, helper: `A4S.${name}` } : undefined;
  }
  let inner = valueNode(callee.object);
  if (name === "call" || name === "apply") {
    // The method taken into a variable first: `var f = gr.update; f.call(gr)`.
    const taken = inner.type === "Identifier" ? scopes.resolve(inner)?.definitions : undefined;
    if (taken?.length === 1 && (taken[0]!.kind === "init" || taken[0]!.kind === "assign") && taken[0]!.value) inner = valueNode(taken[0]!.value);
    if (inner.type !== "MemberExpression" || !arg || !mayBeRecord(values.valueOf(inner.object))) return undefined;
    const method = methodName(inner, values);
    return method === undefined ? undefined : { method, record: arg, at: inner.property };
  }
  return { method: name, record: inner, at: callee.property };
}

/** Whether a method taken from `member` may be a record's: of a record, of a parameter, which may hold one, or of the class. */
function ofRecord(member: MemberExpression, scopes: ScopeAnalysis, values: Values): boolean {
  if (mayBeRecord(values.valueOf(member.object))) return true;
  const object = valueNode(member.object);
  if (object.type === "Identifier" && scopes.resolve(object)?.kind === "param") return true;
  const owner = globalThrough(object, scopes);
  return owner !== undefined && RECORD_PROTOTYPES.has(stripGlobal(owner));
}

/** Whether a member by a name the analyzer cannot read may be a write: some name it may have is one, or is not known. */
const mayNameWrite = (member: MemberExpression, values: Values): boolean =>
  values.valueOf(member.property).some((v) => v.kind !== "Str" || UNLOADED_WRITES.has(v.value));

/** The record methods a call runs without calling them by their name: a bound one, one kept in variables, or through `Reflect.apply` (FIX-106). */
function recordRuns(call: CallNode, scopes: ScopeAnalysis, values: Values): RecordCall[] {
  const runs: RecordCall[] = [];
  for (const run of methodRuns(call, { scopes, values })) {
    if (!run.detached || !run.on || !ofRecord(run.member, scopes, values)) continue;
    runs.push({ method: methodName(run.member, values), record: valueNode(run.on), at: run.at });
  }
  return runs;
}

/** True for `x = v`, `x ||= v`, `x &&= v` and `x ??= v` on a variable: the expression's value is x's. */
const storesIn = (node: AnyNode): node is AssignmentExpression & { left: Identifier } =>
  node.type === "AssignmentExpression" && node.left.type === "Identifier" && (node.operator === "=" || LOGICAL_ASSIGNMENTS.has(node.operator));

/**
 * The variable `binding` is written with, when it is written once, with another variable
 * (`var g = gr`) or with an assignment to one (`var gr = g2 = new GlideRecord(…)`: both hold it).
 */
function plainAlias(binding: Binding, scopes: ScopeAnalysis): Binding | undefined {
  const d = binding.definitions.length === 1 ? binding.definitions[0]! : undefined;
  const value = d && (d.kind === "init" || d.kind === "assign") && d.value ? valueNode(d.value) : undefined;
  if (value && storesIn(value)) return scopes.resolve(value.left);
  return value?.type === "Identifier" ? scopes.resolve(value) : undefined;
}

/**
 * Calls `hold` with each variable that `expr`'s value is also stored in on the way
 * (`gr = g2 = new GlideRecord(…)`, through ?:, ||, && and sequences); false past MAX_GUARD_DEPTH.
 */
function storedAlong(expr: AnyNode, scopes: ScopeAnalysis, hold: (binding: Binding) => void, depth = 0): boolean {
  if (depth > MAX_GUARD_DEPTH) return false;
  const e = unwrap(expr);
  switch (e.type) {
    case "AssignmentExpression": {
      const held = storesIn(e) ? scopes.resolve(e.left) : undefined;
      if (held) hold(held);
      return storedAlong(e.right, scopes, hold, depth + 1);
    }
    case "ConditionalExpression":
      return storedAlong(e.consequent, scopes, hold, depth + 1) && storedAlong(e.alternate, scopes, hold, depth + 1);
    case "LogicalExpression":
      return storedAlong(e.left, scopes, hold, depth + 1) && storedAlong(e.right, scopes, hold, depth + 1);
    case "SequenceExpression":
      return storedAlong(e.expressions[e.expressions.length - 1]!, scopes, hold, depth + 1);
    default:
      return true;
  }
}

/**
 * A record made in place, which nothing loaded yet: new GlideRecord(…), new GlideRecordSecure(…), A4S.table(…), the helper in any form
 * too (FIX-142). PAST_BOUND: `table()` of a value past the bounds of `globalThrough`, which may be A4S or not, so it only may be one
 * (FIX-091).
 */
function freshRecord(expr: AnyNode, scopes: ScopeAnalysis, values: Values): boolean | typeof PAST_BOUND {
  const e = valueNode(expr);
  if (e.type === "NewExpression") return mayBeRecord(values.valueOf(e));
  const callee = e.type === "CallExpression" || e.type === "TaggedTemplateExpression" ? calledMember(e) : undefined;
  const through = callee && globalThrough(callee.object, scopes);
  if (callee && (through === "A4S" || through === PAST_BOUND) && methodName(callee, values) === "table") return through === PAST_BOUND ? PAST_BOUND : true;
  return ((values.helperRun(e)?.helpers ?? 0) & TABLE_HELPER) !== 0;
}

/**
 * Whether `expr` may be a record made in place, and whether every value it may have is one or is
 * no record at all (null, undefined, a literal, an object or array, an operator's result), for
 * `c ? new GlideRecord(t) : null` and the like.
 */
function made(expr: AnyNode, scopes: ScopeAnalysis, values: Values, depth = 0): Made {
  const none: Made = { fresh: false, unloaded: false };
  if (depth > MAX_GUARD_DEPTH) return none;
  const e = valueNode(expr);
  const inPlace = freshRecord(e, scopes, values);
  if (inPlace) return { fresh: true, unloaded: inPlace !== PAST_BOUND };
  const both = (a: AnyNode, b: AnyNode): Made => {
    const x = made(a, scopes, values, depth + 1);
    const y = made(b, scopes, values, depth + 1);
    return { fresh: x.fresh || y.fresh, unloaded: x.unloaded && y.unloaded };
  };
  switch (e.type) {
    case "ConditionalExpression":
      return both(e.consequent, e.alternate);
    case "LogicalExpression":
      return both(e.left, e.right);
    case "AssignmentExpression": {
      if (e.operator !== "=") return LOGICAL_ASSIGNMENTS.has(e.operator) ? none : { fresh: false, unloaded: true };
      const right = made(e.right, scopes, values, depth + 1);
      // A record also stored in an object or array may be loaded through it; a variable is followed (storedAlong).
      return e.left.type === "Identifier" ? right : { fresh: right.fresh, unloaded: right.unloaded && !right.fresh };
    }
    case "Literal":
    case "TemplateLiteral":
    case "ObjectExpression":
    case "ArrayExpression":
    case "UnaryExpression":
    case "BinaryExpression":
    case "UpdateExpression":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassExpression":
      return { fresh: false, unloaded: true };
    case "Identifier":
      return e.name === "undefined" && !scopes.resolve(e) ? { fresh: false, unloaded: true } : none;
    default:
      return none;
  }
}

/** A value that is always false: false, 0, '', null, undefined, void …. */
function falsy(expr: AnyNode, scopes: ScopeAnalysis): boolean {
  const e = unwrap(expr);
  if (e.type === "Literal") return !e.value && e.regex === undefined && e.bigint === undefined;
  if (e.type === "UnaryExpression") return e.operator === "void";
  return e.type === "Identifier" && e.name === "undefined" && !scopes.resolve(e);
}

/** True when `inner` lies within `outer`. */
const inside = (outer: AnyNode | null | undefined, inner: AnyNode): boolean =>
  outer !== null && outer !== undefined && outer.start <= inner.start && inner.end <= outer.end;

/** True when `node` is in the part of `loop` that runs again on every iteration (not a for loop's init, nor a for-in's object). */
function repeats(loop: AnyNode, node: AnyNode): boolean {
  switch (loop.type) {
    case "ForStatement":
      return inside(loop.test, node) || inside(loop.update, node) || inside(loop.body, node);
    case "ForInStatement":
    case "ForOfStatement":
      return inside(loop.body, node);
    default:
      return inside(loop, node);
  }
}

/** True when the statement always leaves its block: return, throw, break or continue, at its top level. */
function exits(node: AnyNode, depth = 0): boolean {
  if (depth > MAX_GUARD_DEPTH) return false;
  switch (node.type) {
    case "ReturnStatement":
    case "ThrowStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return true;
    case "BlockStatement":
      return node.body.some((statement) => exits(statement, depth + 1));
    case "IfStatement":
      return node.alternate !== null && node.alternate !== undefined && exits(node.consequent, depth + 1) && exits(node.alternate, depth + 1);
    default:
      return false;
  }
}

const byStart = (a: { readonly start: number }, b: { readonly start: number }): number => a.start - b.start;

/** The index of the first point at or after `position` in points sorted by start. */
function firstFrom(points: ReadonlyArray<{ readonly start: number }>, position: number): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (points[mid]!.start < position) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** True when a point of `points` (sorted by start) starts within `part`. */
const anyWithin = (points: ReadonlyArray<{ readonly start: number }>, part: AnyNode): boolean =>
  (points[firstFrom(points, part.start)]?.start ?? Infinity) < part.end;

/** CORR-UPDATE-UNLOADED as a part of the correctness walk: what it collects, and its findings after the walk. */
function unloadedWriteRule(tracker: RecordTracker, raw: boolean): { rule: WalkRule; findings(ctx: FinishContext): Reported[] } {
  const writes: UnloadedWrite[] = [];
  /** Possible writes on a variable that is no record by its own values: a parameter may get one. */
  const givenWrites: UnloadedWrite[] = [];
  const refs: RecordRef[] = [];
  /** The references of the variables that are no records by their own values, read when a record may reach one. */
  const others = new Map<Binding, Array<{ node: AnyNode; fn: AnyNode }>>();
  const unbound: UnboundRun[] = [];
  const functions: AnyNode[] = [];
  const tagged = new Set<AnyNode>();
  const noteFunction = (node: AnyNode): void => {
    functions.push(node);
  };
  const recordVariables = new Map<Binding, boolean>();
  /** For each variable, whether a write of it makes a record in place, read once however many variables hold it (FIX-329). */
  const madeInPlace = new Map<Binding, boolean>();
  /**
   * A value that may be a GlideRecord or GlideRecordSecure: typed so, or a variable whose record
   * (through its plain aliases) may be one made in place, A4S.table(…) through an alias of A4S too.
   * A chain of aliases longer than the walk (MAX_RECORD_ALIASES) whose value the values do not know
   * may still lead to one: a record, so its overflow makes the
   * finding uncertain (fail closed).
   */
  const isRecord = (expr: AnyNode, ctx: Pick<FinishContext, "scopes" | "values" | "valueOf">): boolean => {
    if (expr.type !== "Identifier") return mayBeRecord(ctx.valueOf(expr)) || made(expr, ctx.scopes, ctx.values).fresh;
    const binding = ctx.scopes.resolve(expr);
    if (!binding) return false;
    let known = recordVariables.get(binding);
    if (known === undefined) {
      let root = binding;
      let source = plainAlias(root, ctx.scopes);
      for (let i = 0; source && source !== root && i < MAX_RECORD_ALIASES; i++) {
        root = source;
        source = plainAlias(root, ctx.scopes);
      }
      const value = ctx.values.bindingValue(binding);
      const beyond = source !== undefined && source !== root && value.some((v) => v.kind === "Unknown");
      known = beyond || mayBeRecord(value) || madeInPlace.get(root);
      if (known === undefined) {
        known = root.definitions.some((d) => d.value !== undefined && made(d.value, ctx.scopes, ctx.values).fresh);
        madeInPlace.set(root, known);
      }
      recordVariables.set(binding, known);
    }
    return known;
  };

  /** True when `p` passes the value of its child `child` on: (a, gr), c ? gr : x, gr || x, x = gr. */
  const passes = (p: AnyNode, child: AnyNode): boolean =>
    p.type === "LogicalExpression" ||
    p.type === "ParenthesizedExpression" ||
    p.type === "ChainExpression" ||
    (p.type === "ConditionalExpression" && p.test !== child) ||
    (p.type === "SequenceExpression" && p.expressions[p.expressions.length - 1] === child) ||
    (storesIn(p) && p.right === child);

  /**
   * What a reference to a record variable in the function `fn` does with the record; undefined when it
   * only reads or tests it. `around(i)` is the i-th node around it, the innermost first.
   */
  const classify = (
    node: AnyNode,
    binding: Binding,
    fn: AnyNode,
    around: (i: number) => AnyNode | undefined,
    ctx: InvocationContext,
  ): RecordRef | undefined => {
    const holders: Binding[] = [];
    const ref = { binding, node, site: node, fn, holders };
    let child: AnyNode = node;
    let i = 0;
    // Up through what passes the value on, noting the variables it is stored in: x = gr, var y = (x = gr).
    for (let p = around(0); p && passes(p, child); p = around(++i)) {
      // Past the bound the value may still reach anything: as a call of a method the analyzer cannot read.
      if (i === MAX_GUARD_DEPTH) return { ...ref, use: "member", at: node };
      const held = storesIn(p) ? ctx.scopes.resolve(p.left) : undefined;
      if (held) holders.push(held);
      child = p;
    }
    const parent = around(i);
    const handed: RecordRef = { ...ref, use: "handed", value: child };
    // Only stored in variables (`g = gr;`, `if ((g = gr))`), or only read or tested.
    const stored: RecordRef | undefined = holders.length > 0 ? { ...ref, use: "alias" } : undefined;
    switch (parent?.type) {
      case undefined:
        return stored;
      case "MemberExpression": {
        // A member called through (0, gr), gr || x or (x = gr) (a tagged template calls its tag); reading or writing a field does not load.
        const outer = around(i + 1);
        const called = (outer?.type === "CallExpression" && outer.callee === parent) || (outer?.type === "TaggedTemplateExpression" && outer.tag === parent);
        if (parent.object !== child || !called) return stored;
        return { ...ref, site: parent, use: "member", method: methodName(parent, ctx.values), at: parent.property };
      }
      case "CallExpression":
      case "NewExpression": {
        if (parent.callee === child) return stored;
        const call = parent.type === "CallExpression" ? recordCall(parent, ctx.scopes, ctx.values) : undefined;
        if (call?.record === node) return { ...ref, site: parent, use: "call", method: call.method, at: parent };
        // `Reflect.apply(gr.update, gr, [])`, or a method kept in a variable that may hold more than one.
        const runs = parent.type === "CallExpression" ? recordRuns(parent, ctx.scopes, ctx.values).filter((run) => run.record === node) : [];
        if (parent.type !== "CallExpression" || runs.length === 0) return handed;
        const methods: Array<string | undefined> = runs.map((run) => run.method);
        if (runsOthers(parent, ctx)) methods.push(undefined);
        return { ...ref, site: parent, use: "call", methods, at: parent };
      }
      // `var g = gr`: an alias when g is written once (plainAlias), else another variable that may hold the record.
      case "VariableDeclarator": {
        const held = parent.id.type === "Identifier" ? ctx.scopes.resolve(parent.id) : undefined;
        return held ? { ...ref, holders: [...holders, held], use: "alias" } : handed;
      }
      // A default (`function s(p = gr)`): p may hold it.
      case "AssignmentPattern": {
        const held = parent.right === child && parent.left.type === "Identifier" ? ctx.scopes.resolve(parent.left) : undefined;
        return held ? { ...ref, holders: [...holders, held], use: "alias" } : handed;
      }
      // `obj.r = gr` stores it where the analyzer does not follow it; `s += gr` makes a string of it.
      case "AssignmentExpression":
        return parent.operator === "=" || LOGICAL_ASSIGNMENTS.has(parent.operator) ? handed : stored;
      // A tagged template hands its values to the tag function; a plain one makes a string of them.
      case "TemplateLiteral": {
        const outer = around(i + 1);
        return outer?.type === "TaggedTemplateExpression" && outer.quasi === parent ? handed : stored;
      }
      case "WithStatement":
        return { ...ref, use: "member", at: node };
      // A test, an operand, a key, a value left unused or a string reads the record or turns it into a value.
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement":
      case "ConditionalExpression":
      case "SwitchStatement":
      case "SwitchCase":
      case "UnaryExpression":
      case "BinaryExpression":
      case "UpdateExpression":
      case "SequenceExpression":
      case "ExpressionStatement":
        return stored;
      default:
        return handed;
    }
  };

  const noteWrite = (node: CallNode, ctx: WalkContext): void => {
    const own = recordCall(node, ctx.scopes, ctx.values);
    const runs = recordRuns(node, ctx.scopes, ctx.values);
    const isWrite = ({ method }: RecordCall): boolean => method === undefined || UNLOADED_WRITES.has(method);
    // `gr[m]()`: a method by a name the analyzer cannot read may be a write.
    const member = calledMember(node);
    const named = member && methodName(member, ctx.values) === undefined && mayNameWrite(member, ctx.values);
    const direct = named ? { method: undefined, record: valueNode(member.object), at: member.property } : own;
    const calls: readonly RecordCall[] = direct && isWrite(direct) ? [direct] : runs;
    // A bound or stored method unloads the record at each call that runs it, not only where it is taken.
    for (const run of methodRuns(node, ctx)) {
      const method = methodName(run.member, ctx.values);
      // Bound where the analyzer cannot tell on what: into its own variable, or past a bound.
      if (run.detached && !run.on && run.cut && (method === undefined || UNLOADS.has(method)) && ofRecord(run.member, ctx.scopes, ctx.values))
        unbound.push({ node, fn: ctx.fn.node, method });
    }
    for (const run of runs) {
      const binding = (run.method === undefined || UNLOADS.has(run.method)) && run.record.type === "Identifier" ? ctx.binding(run.record) : undefined;
      if (binding) refs.push({ binding, node: run.record, site: node, fn: ctx.fn.node, use: "call", method: run.method, at: node, holders: [] });
    }
    const seen = new Set<AnyNode | Binding>();
    for (const call of calls) {
      const binding = call.record.type === "Identifier" ? ctx.binding(call.record) : undefined;
      const record = isRecord(call.record, ctx);
      if (!isWrite(call) || (!record && !binding)) continue;
      if ((call.record.type === "Identifier" && !binding) || seen.has(binding ?? call.record)) continue;
      seen.add(binding ?? call.record);
      const own = new Set<AnyNode>([node, call.at, ...methodRuns(node, ctx).map((run) => run.member.property)]);
      const { method, helper, at } = call;
      const write = { call: node, method: helper ?? method, record: call.record, binding, at, own, ancestors: ctx.ancestors, fn: ctx.fn.node };
      (record ? writes : givenWrites).push(write);
    }
  };

  const rule: WalkRule = {
    name: "update-unloaded",
    enter: {
      CallExpression: noteWrite,
      Identifier(node, ctx) {
        const parent = ctx.parent;
        const key = ctx.key;
        if (!parent || !isVariableName(parent, key) || (parent.type === "MemberExpression" && key === "object")) return;
        if ((parent.type === "VariableDeclarator" && key === "id") || (parent.type === "AssignmentExpression" && key === "left")) return;
        const binding = ctx.binding(node);
        if (!binding) return;
        if (!isRecord(node, ctx)) {
          const list = others.get(binding);
          if (list) list.push({ node, fn: ctx.fn.node });
          else others.set(binding, [{ node, fn: ctx.fn.node }]);
          return;
        }
        // The walk copies its ancestors at each read.
        const { ancestors } = ctx;
        const ref = classify(node, binding, ctx.fn.node, (i) => ancestors[ancestors.length - 1 - i], ctx);
        if (ref) refs.push(ref);
      },
      FunctionDeclaration: noteFunction,
      FunctionExpression: noteFunction,
      ArrowFunctionExpression: noteFunction,
      // `gr[m]`…`` calls the member, as `gr[m]()` does, and `gr.update`…`` writes as `gr.update()` does (FIX-070).
      TaggedTemplateExpression(node, ctx) {
        const tag = calledMember(node);
        if (tag) tagged.add(tag);
        noteWrite(node, ctx);
      },
    },
  };

  const findings = (ctx: FinishContext): Reported[] => {
    if (writes.length === 0 && givenWrites.length === 0) return [];
    const { scopes, values, program } = ctx;

    /** The functions by position, each with the innermost one around it. */
    const nested: Array<{ fn: AnyNode; outer: number }> = [];
    for (const fn of [...functions].sort((a, b) => a.start - b.start || b.end - a.end)) {
      let outer = nested.length - 1;
      while (outer >= 0 && nested[outer]!.fn.end < fn.end) outer = nested[outer]!.outer;
      nested.push({ fn, outer });
    }
    /** The innermost function a node is in, or the function itself. */
    const functionOf = (node: AnyNode): AnyNode => {
      let low = 0;
      let high = nested.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (nested[mid]!.fn.start <= node.start) low = mid + 1;
        else high = mid;
      }
      let at = low - 1;
      while (at >= 0 && nested[at]!.fn.end < node.end) at = nested[at]!.outer;
      return at < 0 ? program : nested[at]!.fn;
    };
    /** The node `node` is a child of (the tree's parent map, built once when needed). */
    const parents = parentMap(program);
    const parentOf = (node: AnyNode): AnyNode | undefined => parents.get(node);
    /** The enclosing nodes of `node` within its function, outermost first. */
    const pathTo = (node: AnyNode): AnyNode[] => {
      const out: AnyNode[] = [];
      for (let p = parentOf(node); p && !isFunction(p); p = parentOf(p)) out.push(p);
      return out.reverse();
    };

    const aliasSource = (binding: Binding): Binding | undefined => plainAlias(binding, scopes);
    const aliases = new Map<Binding, Binding[]>();
    for (const binding of scopes.bindings) {
      const source = aliasSource(binding);
      if (!source || source === binding) continue;
      const list = aliases.get(source) ?? [];
      list.push(binding);
      aliases.set(source, list);
    }

    const refsOf = new Map<Binding, RecordRef[]>();
    const noteRef = (ref: RecordRef): void => {
      const list = refsOf.get(ref.binding);
      if (list) list.push(ref);
      else refsOf.set(ref.binding, [ref]);
    };
    for (const ref of refs) noteRef(ref);
    /** The references of a variable; one that is no record by its own values is read here, when a record may reach it. */
    const refsTo = (binding: Binding): readonly RecordRef[] => {
      for (const { node, fn } of others.get(binding) ?? []) {
        const around: AnyNode[] = [];
        const ref = classify(node, binding, fn, (i) => (around[i] ??= parentOf(i === 0 ? node : around[i - 1]!)!), ctx);
        if (ref) noteRef(ref);
      }
      others.delete(binding);
      return refsOf.get(binding) ?? [];
    };

    // -------------------------------------------------------------------------------------
    // Bound and stored methods given to other code (FIX-252)

    const runAt = (record: AnyNode | undefined, node: AnyNode, fn: AnyNode, method: string | undefined): void => {
      const on = record && valueNode(record);
      const binding = on?.type === "Identifier" ? scopes.resolve(on) : undefined;
      if (binding) noteRef({ binding, node, site: node, fn, use: "call", method, at: node, holders: [] });
    };
    /** The call a variable is given to as an argument, through what passes its value on and a `.bind` of it. */
    const givenTo = (node: AnyNode): CallNode | undefined => {
      let child = node;
      for (let p = parentOf(child); p; p = parentOf(child)) {
        if (p.type === "MemberExpression" && p.object === child && methodName(p, values) === "bind") {
          const call = parentOf(p);
          if (call?.type !== "CallExpression" || call.callee !== p) return undefined;
          child = call;
        } else if (passes(p, child) || p.type === "SpreadElement") child = p;
        else if (p.type === "CallExpression") return p.callee === child ? undefined : p;
        else if (p.type === "TemplateLiteral") {
          const tag = parentOf(p);
          return tag?.type === "TaggedTemplateExpression" ? tag : undefined;
        } else return undefined;
      }
      return undefined;
    };
    for (const [binding, uses] of [...others]) {
      const methods = heldMethods(binding, ctx).filter(({ member }) => {
        const method = methodName(member, values);
        return (method === undefined || UNLOADS.has(method)) && ofRecord(member, scopes, values);
      });
      if (methods.length === 0) continue;
      const seen = new Set<AnyNode>();
      for (const { node, fn } of uses) {
        const call = givenTo(node);
        if (!call || seen.has(call)) continue;
        seen.add(call);
        const args = call.type === "CallExpression" ? call.arguments : [];
        for (const { member, on } of methods) {
          const method = methodName(member, values);
          runAt(on ?? member.object, call, fn, method);
          // `list.forEach(f, gr)` runs f on gr.
          if (!on) for (const arg of args) runAt(arg, call, fn, method);
        }
      }
    }
    /** The records given to the `.bind` of a variable: what a method bound into its own variable may run on. */
    const bound = new Set<Binding>();
    if (unbound.length > 0) {
      for (const { binding, use, value } of refs) {
        const call = use === "handed" && value ? parentOf(value) : undefined;
        const callee = call?.type === "CallExpression" && call.arguments[0] === value ? unwrap(call.callee) : undefined;
        if (callee?.type === "MemberExpression" && methodName(callee, values) === "bind") bound.add(binding);
      }
    }

    // -------------------------------------------------------------------------------------
    // The script's own functions a record is given to (FIX-252)

    let ownCallsRead: OwnCalls | undefined;
    const ownRuns = (): OwnCalls => (ownCallsRead ??= ownCalls({ program, scopes, values, unloads: UNLOADS }));
    /** The call a handed value is given to, as an argument or in a list or an object written there; or, in a list, the call of the list's method (`[gr].forEach(f)`). */
    const callAround = (value: AnyNode): { call: AnyNode; direct: boolean } | undefined => {
      let direct = true;
      for (let p = parentOf(value); p; p = parentOf(p)) {
        if (p.type === "CallExpression" || p.type === "NewExpression" || p.type === "TaggedTemplateExpression") return { call: p, direct };
        if (p.type === "MemberExpression" && !direct) {
          const call = parentOf(p);
          return call?.type === "CallExpression" && call.callee === p ? { call, direct } : undefined;
        }
        if (p.type === "ArrayExpression" || p.type === "ObjectExpression" || p.type === "Property" || p.type === "SpreadElement") direct = false;
        else if (p.type !== "TemplateLiteral") return undefined;
      }
      return undefined;
    };
    const keptRuns = new Map<Binding, readonly AnyNode[]>();
    /** The calls that are given the list or the object a value is written in, when a variable is written with it (`var a = [gr]; save.apply(null, a)`). */
    const runsOfList = (value: AnyNode): readonly AnyNode[] => {
      let child = value;
      let p = parentOf(child);
      for (; p?.type === "ArrayExpression" || p?.type === "ObjectExpression" || p?.type === "Property"; p = parentOf(p)) child = p;
      if (child === value) return [];
      const target = p?.type === "VariableDeclarator" && p.init === child ? p.id : p?.type === "AssignmentExpression" && p.right === child ? p.left : undefined;
      const binding = target?.type === "Identifier" ? scopes.resolve(target) : undefined;
      if (!binding) return [];
      let calls = keptRuns.get(binding);
      if (!calls) {
        const found = new Set<AnyNode>();
        for (const use of binding.references) {
          const call = found.size > MAX_LIST_RUNS ? undefined : callAround(use)?.call;
          if (call && ownRuns().placesOf(call, value)) found.add(call);
        }
        keptRuns.set(binding, (calls = [...found]));
      }
      return calls;
    };
    let ownRead: ReturnType<typeof ownValues> | undefined;
    const isOwnValue = (expr: AnyNode, method: string): boolean => (ownRead ??= ownValues({ ...ctx, program }, raw))(expr, method);
    /** Code the analyzer sees nothing of, as far as a record given to `call` goes: not the platform's `gs` or a function that only reads, nor a method of a value it types. */
    const isUnseen = (call: AnyNode): boolean => {
      const callee = unwrap(call.type === "TaggedTemplateExpression" ? call.tag : (call as CallExpression).callee);
      const name = globalThrough(callee, scopes);
      if (name !== undefined && name !== PAST_BOUND) {
        const plain = stripGlobal(name);
        const root = plain.split(".")[0]!;
        if (root === "A4S" || ((root === "gs" || READ_ONLY_SINKS.has(plain)) && !mayRebind(root, ctx))) return false;
      }
      if (callee.type !== "MemberExpression") return true;
      const method = methodName(callee, values);
      if (method === undefined) return true;
      if (values.valueOf(callee.object).every((v) => v.kind !== "Unknown" && v.kind !== "Class")) return false;
      // A built-in's name is no built-in on another's object (FIX-315).
      return !OWN_BUILT_INS.has(method) || !isOwnValue(callee.object, method);
    };

    /** The function whose scope declares `binding`; the program for the script body and an undeclared name. */
    const declaredIn = (binding: Binding): AnyNode => {
      let scope: Scope | null = binding.scope;
      while (scope && scope.kind !== "function" && scope.kind !== "program") scope = scope.parent;
      return scope?.node ?? program;
    };
    /** The aliases of a group that outlive the turn of the loop, or the call, that makes its record. */
    const staleOf = (root: Binding, members: ReadonlySet<Binding>): ReadonlySet<Binding> => {
      const stale = new Set<Binding>();
      if (members.size < 2) return stale;
      for (const d of root.definitions) {
        const fn = functionOf(d.node);
        let turn: AnyNode | undefined = fn === program ? undefined : fn;
        for (let p = parentOf(d.node), child = d.node; p && !isFunction(p); child = p, p = parentOf(p)) {
          if (isLoop(p) && repeats(p, child)) {
            turn = p;
            break;
          }
        }
        if (!turn) continue;
        for (const member of members) {
          if (member === root) continue;
          const scope = member.kind === "let" || member.kind === "const" ? member.scope.node : declaredIn(member);
          if (!scope || !inside(turn, scope) || (turn === scope && isLoop(turn))) stale.add(member);
        }
      }
      return stale;
    };
    const point = (node: AnyNode, fn: AnyNode, self: AnyNode, on: Binding): Point => ({ start: node.start, node, fn, self, owner: declaredIn(on) });
    const build = (root: Binding, members: Set<Binding>, overflowing: boolean): RecordGroup => {
      let overflow = overflowing;
      const resets = new Map<AnyNode, Point[]>();
      const loads: Point[] = [];
      const handed: RecordGroup["handed"] = [];
      let unseen = false;
      let runsUnbound = false;
      const reset = (p: Point): void => {
        const list = resets.get(p.fn) ?? [];
        list.push(p);
        resets.set(p.fn, list);
      };
      const called = (p: Point, method: string | undefined): void => {
        if (method === undefined || UNLOADS.has(method)) reset(p);
        if (method === undefined || TESTED_LOADS.has(method) || RUN_LOADS.has(method)) loads.push(p);
      };
      // Other variables that may hold the record: written with it through ||, ?: or an assignment in
      // an expression, or more than once (`g = gr` where g is also written with something else). Their
      // calls count as the record's; their loads prove nothing (they are not `evidence`).
      const holders = new Set<Binding>();
      const queue: Binding[] = [];
      const hold = (binding: Binding): void => {
        if (members.has(binding) || holders.has(binding)) return;
        if (members.size + holders.size >= MAX_RECORD_ALIASES) {
          overflow = true;
          return;
        }
        holders.add(binding);
        queue.push(binding);
      };
      const visit = (binding: Binding): void => {
        runsUnbound ||= bound.has(binding);
        for (const use of tracker.membersOf(binding)) {
          // A computed member only read or written is a field (`gr[f] = v`); called, it may be any method.
          if (use.name === undefined && !use.call && !tagged.has(use.member)) continue;
          called(point(use.member, use.fn, use.member.property, binding), use.name);
        }
        for (const ref of refsTo(binding)) {
          for (const held of ref.holders) hold(held);
          const p = point(ref.site, ref.fn, ref.at ?? ref.node, binding);
          // Handed to other code, or stored in a variable that is not one of the record's: it may be loaded there.
          if (ref.use === "handed") {
            const given = callAround(ref.value!);
            const target = given && ownRuns().placesOf(given.call, ref.value!);
            if (target) handed.push({ places: target.places, bound: target.bound, point: { ...p, self: given.call } });
            if (!given) {
              const calls = runsOfList(ref.value!);
              if (calls.length > MAX_LIST_RUNS) overflow = true;
              else
                for (const call of calls)
                  handed.push({ places: ownRuns().placesOf(call, ref.value!)!.places, bound: false, point: point(call, functionOf(call), call, binding) });
            }
            if (!target?.seen && given?.direct && isUnseen(given.call)) unseen = true;
          }
          if (ref.use === "handed" || (ref.use === "alias" && !ref.holders.every((held) => members.has(held)))) loads.push(p);
          else if (ref.methods) for (const method of ref.methods) called(p, method);
          else if (ref.use === "member" || ref.use === "call") called(p, ref.method);
        }
      };
      for (const member of members) visit(member);
      for (const d of root.definitions) {
        reset({ ...point(d.node, functionOf(d.node), d.node, root), given: true });
        // `gr = g2 = new GlideRecord(…)`: g2 holds the record too.
        if (d.value && !storedAlong(d.value, scopes, hold)) overflow = true;
      }
      for (let binding = queue.shift(); binding; binding = queue.shift()) {
        visit(binding);
        for (const alias of aliases.get(binding) ?? []) hold(alias);
      }
      if (runsUnbound) {
        // Past the bound each may run anywhere (fail closed).
        if (unbound.length > MAX_UNBOUND_RUNS) overflow = true;
        else for (const run of unbound) called(point(run.node, run.fn, run.node, root), run.method);
      }
      for (const list of resets.values()) list.sort(byStart);
      const stale = staleOf(root, members);
      return { root, members, overflow, resets, loads: loads.sort(byStart), handed, settled: "no", unseen, adrift: new Map(), stale };
    };

    const groups = new Map<Binding, RecordGroup>();
    const groupOf = (binding: Binding): RecordGroup => {
      let root = binding;
      const chain = new Set<Binding>([binding]);
      for (let source = aliasSource(root); source; source = aliasSource(root)) {
        // A cycle or a chain too long to follow: fail closed.
        if (chain.has(source) || chain.size >= MAX_RECORD_ALIASES) return build(root, chain, true);
        chain.add(source);
        root = source;
      }
      const known = groups.get(root);
      if (known) return known;
      const members = new Set<Binding>([root]);
      const queue = [root];
      let overflow = false;
      while (queue.length && !overflow) {
        for (const alias of aliases.get(queue.shift()!) ?? []) {
          if (members.has(alias)) continue;
          if (members.size >= MAX_RECORD_ALIASES) {
            overflow = true;
            break;
          }
          members.add(alias);
          queue.push(alias);
        }
      }
      const group = build(root, members, overflow);
      groups.set(root, group);
      return group;
    };

    // What the writes of a variable come to, read once a variable: each write of its record asks (FIX-329).
    const parameters = new Map<Binding, boolean>();
    const isParameter = (binding: Binding): boolean => {
      let known = parameters.get(binding);
      if (known === undefined) parameters.set(binding, (known = binding.definitions.some((d) => d.kind === "param")));
      return known;
    };
    /** `single`: at most one write of the variable may give a record object at all; `others`: the writes that may give more than a record made in place or no record. */
    const valuesOfRoot = new Map<Binding, { single: boolean; others: readonly Definition[] }>();
    const rootValues = (root: Binding): { single: boolean; others: readonly Definition[] } => {
      let known = valuesOfRoot.get(root);
      if (!known) {
        const written = root.definitions.map((d) => ({ d, made: d.value === undefined ? undefined : made(d.value, scopes, values) }));
        known = {
          single: written.filter(({ made: m }) => m === undefined || m.fresh || !m.unloaded).length <= 1,
          others: written.filter(({ made: m }) => !m?.unloaded).map(({ d }) => d),
        };
        valuesOfRoot.set(root, known);
      }
      return known;
    };
    let unloading: { readonly unloads: ReadonlySet<Binding | Place>; readonly keeps: ReadonlySet<Binding | Place> } | undefined;
    /**
     * The parameters, and the places the calls give a record to, whose function may unload the record it
     * gets: by a call on it, by handing it to code the analyzer does not see, or by giving it to such a
     * place. A record a function gets in no parameter counts where the function, or one it may run, calls
     * an unloading method on a value the analyzer cannot type. `keeps`: the function keeps it in a
     * variable that outlives the call and is unloaded somewhere: that may happen at any later time.
     */
    const unloadingPlaces = (): NonNullable<typeof unloading> => {
      if (unloading) return unloading;
      const from = new Map<Binding | Place, Array<Binding | Place>>();
      const edge = (to: Binding | Place, by: Binding | Place): void => {
        const list = from.get(to);
        if (list) list.push(by);
        else from.set(to, [by]);
      };
      const spread = (found: Set<Binding | Place>): Set<Binding | Place> => {
        const queue = [...found];
        for (let at = queue.pop(); at; at = queue.pop()) {
          for (const by of from.get(at) ?? []) {
            if (found.has(by)) continue;
            found.add(by);
            queue.push(by);
          }
        }
        return found;
      };
      const parameters = scopes.bindings.filter(isParameter).map((binding) => ({ binding, group: groupOf(binding) }));
      const seeds = new Set<Binding | Place>();
      for (const { binding, group } of parameters) {
        if (group.overflow || group.unseen || [...group.resets.values()].some((points) => points.some((p) => !p.given))) seeds.add(binding);
        for (const { places } of group.handed) for (const place of places) edge(place, binding);
      }
      for (const place of ownRuns().places) {
        if (place.lost.some((fn) => ownRuns().unloadsUntyped(fn))) seeds.add(place);
        for (const to of [...place.params, ...place.also]) edge(to, place);
      }
      const unloads = spread(seeds);
      const keeping = new Set<Binding | Place>();
      for (const { binding, group } of parameters) {
        const fn = declaredIn(binding);
        const outlives = (p: Point): boolean => !p.given && !inside(fn, p.owner);
        if (
          [...group.resets.values()].some((points) => points.some(outlives)) ||
          group.handed.some(({ places, point: p }) => outlives(p) && places.some((place) => unloads.has(place)))
        )
          keeping.add(binding);
      }
      return (unloading = { unloads, keeps: spread(keeping) });
    };
    const addPoint = (to: Map<AnyNode, Point[]>, p: Point): Point[] => {
      const list = to.get(p.fn);
      if (list) list.push(p);
      else to.set(p.fn, [p]);
      return to.get(p.fn)!;
    };
    const addPoints = (to: Map<AnyNode, Point[]>, points: Iterable<Point>): void => {
      const touched = new Set<Point[]>();
      for (const p of points) touched.add(addPoint(to, p));
      for (const list of touched) list.sort(byStart);
    };
    /** Adds to a group's resets the calls of the script's functions that may unload its record. */
    const settleCalls = (group: RecordGroup): void => {
      if (group.settled !== "no") return;
      group.settled = "calls";
      if (group.handed.length === 0) return;
      const { unloads, keeps } = unloadingPlaces();
      addPoints(
        group.resets,
        group.handed.filter(({ places }) => places.some((place) => unloads.has(place))).map(({ point: p }) => p),
      );
      addPoints(
        group.adrift,
        group.handed.filter(({ places, bound: kept }) => places.some((place) => (kept ? unloads : keeps).has(place))).map(({ point: p }) => p),
      );
    };

    // -------------------------------------------------------------------------------------
    // One record under two names in a function (FIX-252)

    /** The parameters that one call may give the same record (`s(gr, gr)`), by their function. */
    let doubledIn: Map<AnyNode, Binding[]> | undefined;
    const doubled = (): Map<AnyNode, Binding[]> => {
      if (doubledIn) return doubledIn;
      const found = (doubledIn = new Map<AnyNode, Binding[]>());
      const calls = new Map<AnyNode, Array<{ place: Place; roots: readonly Binding[] }>>();
      for (const place of ownRuns().places) {
        for (const { call, value } of place.given) {
          const roots: Binding[] = [];
          for (const leaf of leavesOf(value)) {
            const binding = leaf.type === "Identifier" ? scopes.resolve(leaf) : undefined;
            const root = binding && groupOf(binding).root;
            if (root && (isRecord(leaf, ctx) || isParameter(root))) roots.push(root);
          }
          if (roots.length === 0) continue;
          const list = calls.get(call);
          if (list) list.push({ place, roots });
          else calls.set(call, [{ place, roots }]);
        }
      }
      const queue: Array<Binding | Place> = [];
      /** What gets one record twice when a function does: the places its call gives two of its parameters to. */
      const then = new Map<AnyNode, Place[]>();
      for (const given of calls.values()) {
        if (given.length < 2) continue;
        const byRoot = new Map<Binding | AnyNode, Set<{ place: Place }>>();
        const note = (key: Binding | AnyNode, arg: { place: Place }): void => {
          const args = byRoot.get(key);
          if (args) args.add(arg);
          else byRoot.set(key, new Set([arg]));
        };
        for (const arg of given) {
          for (const root of arg.roots) {
            note(root, arg);
            if (isParameter(root)) note(declaredIn(root), arg);
          }
        }
        for (const [key, args] of byRoot) {
          if (args.size < 2) continue;
          const places = [...args].map(({ place }) => place);
          if ("references" in key) queue.push(...places);
          else then.set(key, [...(then.get(key) ?? []), ...places]);
        }
      }
      const seen = new Set<Binding | Place>();
      for (let at = queue.pop(); at; at = queue.pop()) {
        if (seen.has(at)) continue;
        seen.add(at);
        if ("given" in at) queue.push(...at.params, ...at.also);
        else {
          const fn = declaredIn(at);
          const list = found.get(fn);
          if (list) list.push(at);
          else found.set(fn, [at]);
          queue.push(...(then.get(fn) ?? []));
          then.delete(fn);
        }
      }
      return found;
    };
    /** The records that a function other than the one that declares them unloads, each with where. */
    let sharedRecords: Array<{ readonly group: RecordGroup; readonly points: readonly Point[] }> | undefined;
    const recordsUnloadedOutside = (): NonNullable<typeof sharedRecords> => {
      if (sharedRecords) return sharedRecords;
      const roots = new Set<Binding>();
      for (const binding of scopes.bindings) if (isParameter(binding) || refsOf.has(binding)) roots.add(groupOf(binding).root);
      sharedRecords = [];
      for (const root of roots) {
        const group = groupOf(root);
        if (group.handed.length === 0) continue;
        settleCalls(group);
        const points = [...group.resets].flatMap(([fn, list]) => list.filter((p) => !p.given && p.owner !== fn));
        if (points.length > 0) sharedRecords.push({ group, points });
      }
      return sharedRecords;
    };
    let sharedWork = 0;
    const reached = new Map<RecordGroup, ReadonlySet<Binding | Place>>();
    /** Every place and parameter a record may go to by the script's calls. */
    const reachOf = (group: RecordGroup): ReadonlySet<Binding | Place> => {
      const known = reached.get(group);
      if (known) return known;
      const found = new Set<Binding | Place>();
      const queue: Array<Binding | Place> = group.handed.flatMap(({ places }) => places);
      for (let at = queue.pop(); at && sharedWork <= MAX_SHARED_WORK; at = queue.pop()) {
        if (found.has(at)) continue;
        found.add(at);
        const next = "given" in at ? [...at.params, ...at.also] : groupOf(at).handed.flatMap(({ places }) => places);
        sharedWork += 1 + next.length;
        queue.push(...next);
      }
      reached.set(group, found);
      return found;
    };
    const runsOf = new Map<AnyNode, ReadonlySet<AnyNode> | undefined>();
    /** Adds to a parameter's resets what unloads its record under another name while its function runs. */
    const settle = (group: RecordGroup): void => {
      settleCalls(group);
      if (group.settled === "all") return;
      group.settled = "all";
      const { root } = group;
      if (!isParameter(root)) return;
      unloadingPlaces();
      const fn = declaredIn(root);
      const added = new Set<Point>();
      const twins = doubled().get(fn) ?? [];
      if (twins.includes(root)) {
        if (twins.length > MAX_TWINS) group.overflow = true;
        else
          for (const twin of twins) {
            const other = groupOf(twin);
            if (other === group) continue;
            settleCalls(other);
            for (const list of other.resets.values()) for (const p of list) if (!p.given) added.add(p);
            if (other.overflow || other.adrift.size > 0) group.overflow = true;
          }
      }
      for (const { group: other, points } of recordsUnloadedOutside()) {
        if (other === group || !reachOf(other).has(root)) {
          if (++sharedWork > MAX_SHARED_WORK) break;
          continue;
        }
        if (!runsOf.has(fn)) runsOf.set(fn, ownRuns().runs(fn, MAX_SHARED_WORK - sharedWork));
        const runs = runsOf.get(fn);
        sharedWork += points.length + (runs?.size ?? 0);
        for (const p of points) if (!runs || runs.has(p.fn)) added.add(p);
      }
      // Past the bound any record may be this one too.
      if (sharedWork > MAX_SHARED_WORK) group.overflow = true;
      addPoints(group.resets, added);
    };
    /** Whether a function that may unload the record later may have got it before `site`. */
    const isAdrift = (site: Site, group: RecordGroup): boolean => {
      for (const [fn, points] of group.adrift) {
        if (fn !== site.fn || points[0]!.start < site.end) return true;
        if (site.loops.some((loop) => anyWithin(points, loop))) return true;
      }
      return false;
    };

    const jumps = new Map<AnyNode, { exits: boolean; targets: AnyNode[] }>();
    /** Whether `branch` always leaves its if statement, and the statements outside it that its break and continue statements leave. */
    const jumpsOf = (branch: AnyNode): { exits: boolean; targets: AnyNode[] } => {
      let known = jumps.get(branch);
      if (known) return known;
      const targets: AnyNode[] = [];
      const stack: AnyNode[] = [branch];
      while (stack.length) {
        const n = stack.pop()!;
        if (n.type === "BreakStatement" || n.type === "ContinueStatement") {
          // The labelled statement, else the innermost loop (or switch, for a break).
          let target: AnyNode | undefined;
          for (let p = parentOf(n); p && !isFunction(p) && !target; p = parentOf(p)) {
            if (
              n.label
                ? p.type === "LabeledStatement" && p.label.name === n.label.name
                : isLoop(p) || (n.type === "BreakStatement" && p.type === "SwitchStatement")
            )
              target = p;
          }
          if (!target || !inside(branch, target)) targets.push(target ?? n);
          continue;
        }
        for (const { node: c } of childrenOf(n)) if (!isFunction(c)) stack.push(c);
      }
      known = { exits: exits(branch), targets };
      jumps.set(branch, known);
      return known;
    };
    /**
     * The part of the code around `node` (a reset before the write `call`, in its function) that cannot
     * run between a load and the write on one run of the code around both: the other branch of an if
     * or ?: than the write's, or an if's branch that always leaves before the write (by return, throw,
     * or a break or continue out of a statement around the write) with no try between it and the
     * write. Undefined when there is none. A loop around both is resetLoops' to judge.
     */
    const apart = (node: AnyNode, call: AnyNode): AnyNode | undefined => {
      let part: AnyNode | undefined;
      let child = node;
      for (let p = parentOf(node); p && !isFunction(p); child = p, p = parentOf(p)) {
        if (inside(p, call)) {
          if ((p.type === "IfStatement" || p.type === "ConditionalExpression") && (child === p.consequent || child === p.alternate)) {
            const other = child === p.consequent ? p.alternate : p.consequent;
            if (other && inside(other, call)) return child;
          }
          return p.type === "TryStatement" ? undefined : part;
        }
        // An exception caught by a try between the branch and the write runs on towards the write.
        if (p.type === "TryStatement") part = undefined;
        else if (p.type === "IfStatement" && (child === p.consequent || child === p.alternate)) {
          const leaves = jumpsOf(child);
          if (leaves.exits && leaves.targets.every((target) => inside(target, call))) part = child;
        }
      }
      return undefined;
    };

    type Proven = readonly [Map<Binding, AnyNode | null>, Map<Binding, AnyNode | null>];
    const newProven = (): Proven => [new Map(), new Map()];
    const sharedProven = new Map<RecordGroup, Map<string, Proven>>();
    const provenFor = (group: RecordGroup, key: string): Proven => {
      let byKey = sharedProven.get(group);
      if (!byKey) sharedProven.set(group, (byKey = new Map()));
      let found = byKey.get(key);
      if (!found) byKey.set(key, (found = newProven()));
      return found;
    };

    /** Whether the function unloads the record through a variable of the code around it: run again, it unloads the same record. */
    const sharedIn = new Map<RecordGroup, Map<AnyNode, boolean>>();
    const isShared = (group: RecordGroup, fn: AnyNode): boolean => {
      let byFunction = sharedIn.get(group);
      if (!byFunction) sharedIn.set(group, (byFunction = new Map()));
      let shared = byFunction.get(fn);
      if (shared === undefined) byFunction.set(fn, (shared = (group.resets.get(fn) ?? []).some((p) => p.owner !== fn)));
      return shared;
    };
    /** What may unload the record in the function of `site`: its resets there, and the calls that may run the function again. */
    const unloadsIn = (site: Site, group: RecordGroup): ReadonlyArray<ReadonlyArray<{ start: number; node: AnyNode; self?: AnyNode; given?: true }>> => {
      const points = group.resets.get(site.fn) ?? [];
      return isShared(group, site.fn) ? [points, reentriesOf(site.fn)] : [points];
    };
    const reentered = new Map<AnyNode, ReadonlyArray<{ start: number; node: AnyNode }>>();
    const reentriesOf = (fn: AnyNode): ReadonlyArray<{ start: number; node: AnyNode }> => {
      let points = reentered.get(fn);
      if (!points)
        reentered.set(
          fn,
          (points = ownRuns()
            .reentries(fn)
            .map((node) => ({ start: node.start, node }))),
        );
      return points;
    };
    /**
     * The last reset that may run between a load and the site: before it or within its call (the
     * arguments run first), not the site's own, and not one in a part of the code that cannot run
     * between them (apart; loops are resetLoops'). -1 for none. `called`: only calls on the record count,
     * not a value given to its variable.
     */
    const lastReset = (site: Site, group: RecordGroup, called = false): number => {
      let last = -1;
      for (const points of unloadsIn(site, group)) {
        for (let k = firstFrom(points, site.end) - 1, seen = 0; k >= 0;) {
          const r = points[k]!;
          if ((r.self && site.own.has(r.self)) || (called && r.given)) {
            k--;
            continue;
          }
          const part = ++seen <= MAX_SKIPPED_RESETS ? apart(r.node, site.at) : undefined;
          if (!part) {
            last = Math.max(last, r.start);
            break;
          }
          k = firstFrom(points, part.start) - 1;
        }
      }
      return last;
    };
    /** The loops around the site that a reset is repeated by. */
    const resetLoopsOf = (site: Site, group: RecordGroup, called = false): AnyNode[] => {
      const lists = unloadsIn(site, group);
      return site.loops.filter((loop) =>
        lists.some((points) => {
          for (let i = firstFrom(points, loop.start); i < points.length && points[i]!.start < loop.end; i++)
            if (!(called && points[i]!.given) && repeats(loop, points[i]!.node)) return true;
          return false;
        }),
      );
    };
    /**
     * Whether the record a parameter gets reaches `site` as it was given: nothing in the function may
     * unload it before.
     */
    const keptFromEntry = (site: Site, group: RecordGroup): boolean => {
      settle(group);
      if (group.overflow || isAdrift(site, group)) return false;
      for (const [fn, points] of group.resets) if (fn !== site.fn && points.some((p) => !p.given)) return false;
      return lastReset(site, group, true) < 0 && resetLoopsOf(site, group, true).length === 0;
    };

    /** The single write of an alias, when it always runs before `at` on a run of the code around it: a statement of a block around `at`, or a for loop's start. */
    const writtenBefore = (alias: Binding, at: AnyNode): AnyNode | undefined => {
      const d = alias.definitions[0]!.node;
      let statement = parentOf(d);
      if (statement?.type !== "VariableDeclaration" && statement?.type !== "ExpressionStatement") return undefined;
      const node = statement;
      if (node.end > at.start) return undefined;
      statement = parentOf(node);
      if (!statement || !inside(statement, at) || functionOf(d) !== functionOf(at)) return undefined;
      const block =
        statement.type === "BlockStatement" ||
        statement.type === "Program" ||
        statement.type === "SwitchCase" ||
        statement.type === "StaticBlock" ||
        (statement.type === "ForStatement" && (statement.init as AnyNode | null) === node);
      return block ? d : undefined;
    };
    /** Whether an alias holds, at `at`, the record its group's root holds there: written before it on this turn, with no new record since. */
    const isCurrent = (alias: Binding, at: AnyNode, group: RecordGroup): boolean => {
      let to = at;
      for (let variable: Binding | undefined = alias; variable && variable !== group.root; variable = aliasSource(variable)) {
        const d = writtenBefore(variable, to);
        if (!d) return false;
        const between = (p: Point): boolean => p.given === true && p.start > d.start && p.start < to.start;
        const points = group.resets.get(functionOf(d)) ?? [];
        for (let i = firstFrom(points, d.start); i < points.length && points[i]!.start < to.start; i++) if (between(points[i]!)) return false;
        // A loop around `at` that makes the record again must write the alias again too.
        for (let p = parentOf(to); p && !isFunction(p); p = parentOf(p)) {
          if (inside(p, d)) break;
          if (!isLoop(p)) continue;
          for (let i = firstFrom(points, p.start); i < points.length && points[i]!.start < p.end; i++) if (points[i]!.given) return false;
        }
        to = d;
      }
      return true;
    };

    /** Whether something may unload the record at any time: then no load before the site is proven, wherever it is. */
    const unloadedAnywhere = (site: Site, group: RecordGroup): boolean => {
      settle(group);
      if (group.overflow || isAdrift(site, group)) return true;
      // A call that may unload the record in another function may run between any load and the
      // write, unless that function declares the record's variables and encloses the write's: it
      // waits while the write's function runs, so its own calls come before or after the whole call.
      for (const [fn, points] of group.resets) {
        const suspended = (fn === program || inside(fn, site.fn)) && points.every((p) => p.owner === fn);
        if (fn !== site.fn && !suspended) return true;
      }
      return false;
    };
    /** Whether the record comes from a call or an earlier turn, so that a test at the write is what shows it loaded there. */
    const needsTest = (site: Site, group: RecordGroup, given: boolean): boolean =>
      (given || group.handed.length > 0 || group.stale.size > 0) && !unloadedAnywhere(site, group);

    /** True when a load on the site's path holds at the site (see the section's comment). */
    const loaded = (site: Site, group: RecordGroup): boolean => {
      const { at: call, path, loops } = site;
      if (unloadedAnywhere(site, group) || group.loads.length === 0 || group.loads[0]!.start >= call.start) return false;
      const unloads = unloadsIn(site, group);
      const last = lastReset(site, group);
      const resetLoops = resetLoopsOf(site, group);
      // Compared from the method, which is where the load is noted as an unload: the call `(gr.get)(id)` starts before it (FIX-109).
      const startOf = (load: AnyNode): number => ((load.type === "CallExpression" && calledMember(load)) || load).start;
      const holds = (load: AnyNode): boolean => startOf(load) >= last && resetLoops.every((loop) => repeats(loop, load));
      // Shared only when the root holds one record: one of its values may be a record object at all.
      const evidence = rootValues(group.root).single ? group.members : new Set<Binding>([site.binding]);
      // An alias that may hold the record of an earlier turn is this record only where it was just written;
      // its own loads count while it is not written again.
      const sameRecord = (binding: Binding, load: AnyNode): boolean => {
        if (group.stale.size === 0) return true;
        if (binding !== site.binding) return isCurrent(binding, load, group) && isCurrent(site.binding, call, group);
        if (!group.stale.has(binding)) return true;
        const d = binding.definitions[0]!.node;
        return functionOf(d) === site.fn && !(d.start >= load.start && d.start < call.start) && loops.every((loop) => !repeats(loop, d) || repeats(loop, load));
      };
      const loadCall = (node: AnyNode, names: ReadonlySet<string>): boolean => {
        if (node.type !== "CallExpression") return false;
        const c = recordCall(node, scopes, values);
        const binding = c?.method !== undefined && names.has(c.method) && c.record.type === "Identifier" ? scopes.resolve(c.record) : undefined;
        return binding !== undefined && evidence.has(binding) && sameRecord(binding, node);
      };
      // A variable's value is evidence only when it was written on this run of the path: never in a
      // loop the write is not in, and, while a loop around the write unloads the record, by a
      // statement of a block on the write's path.
      const onPath = (definition: AnyNode): boolean => {
        const at = pathTo(definition);
        if (at.some((n) => isLoop(n) && !path.includes(n))) return false;
        if (resetLoops.length === 0) return true;
        const statement = at[at.length - 1];
        const block = at[at.length - 2];
        const list = block?.type === "BlockStatement" || block?.type === "Program" || block?.type === "SwitchCase" || block?.type === "StaticBlock";
        return (statement?.type === "VariableDeclaration" || statement?.type === "ExpressionStatement") && list && path.includes(block);
      };

      let work = 0;
      // Per truth value, what testing a variable proves (null: nothing, or still being read). Writes
      // that see the same code before them share it: the same record and function, the same last
      // reset and loops around them, the record's variables as evidence, and no loop around them
      // that unloads it (then a variable's reading depends on nothing else of the write).
      const proven =
        evidence === group.members && resetLoops.length === 0 && group.stale.size === 0
          ? provenFor(group, `${site.fn.type}:${site.fn.start}:${site.fn.end}:${last}:${path.filter((n) => isLoop(n)).map((n) => n.start)}`)
          : newProven();
      /**
       * What testing a variable proves: its stored result (`var found = gr.get(id);`), or, as a flag
       * that starts undefined (a declared variable, not a parameter or a global), a load holding
       * wherever a value that can make it true is set (`var ok; if (gr.get(id)) ok = true;`).
       */
      const variable = (binding: Binding, defs: readonly Definition[], truth: boolean, depth: number): AnyNode | undefined => {
        const stored = defs.length === 1 && defs[0]!.value ? implies(defs[0]!.value, truth, depth + 1) : undefined;
        if (stored || !truth || resetLoops.length > 0 || (binding.kind !== "var" && binding.kind !== "let" && binding.kind !== "const")) return stored;
        let earliest: AnyNode | undefined;
        for (const d of defs) {
          if (!d.value || (d.kind !== "init" && d.kind !== "assign")) return undefined;
          if (falsy(d.value, scopes)) continue;
          const load = implies(d.value, true, depth + 1) ?? search(pathTo(d.node), d.node, depth + 1);
          if (!load) return undefined;
          if (!earliest || load.start < earliest.start) earliest = load;
        }
        return earliest;
      };

      /** The load call that `test` evaluating to `truth` proves ran on a loaded record, if any. */
      const implies = (test: AnyNode, truth: boolean, depth: number): AnyNode | undefined => {
        if (depth > MAX_GUARD_DEPTH || (depth > 0 && ++work > MAX_GUARD_WORK)) return undefined;
        const t = unwrap(test);
        switch (t.type) {
          case "UnaryExpression":
            return t.operator === "!" ? implies(t.argument, !truth, depth + 1) : undefined;
          case "LogicalExpression": {
            if (t.operator === "??") return undefined;
            const left = implies(t.left, truth, depth + 1);
            const right = implies(t.right, truth, depth + 1);
            // `a && b` is true only when both are and false when either is; `a || b` the other way round.
            if ((t.operator === "&&") === truth) return left && right ? (left.start > right.start ? left : right) : (left ?? right);
            return left && right ? (left.start < right.start ? left : right) : undefined;
          }
          case "BinaryExpression": {
            const flag = (n: AnyNode): boolean | undefined => (n.type === "Literal" && typeof n.value === "boolean" ? n.value : undefined);
            if (!["==", "===", "!=", "!=="].includes(t.operator)) return undefined;
            const value = flag(t.right) ?? flag(t.left);
            if (value === undefined) return undefined;
            const other = flag(t.right) === undefined ? t.right : t.left;
            // `x === true` holds when x does, `x !== false` too.
            return implies(other, (t.operator === "==" || t.operator === "===") === truth ? value : !value, depth + 1);
          }
          case "SequenceExpression":
            return implies(t.expressions[t.expressions.length - 1]!, truth, depth + 1);
          case "AssignmentExpression":
            return t.operator === "=" ? implies(t.right, truth, depth + 1) : undefined;
          case "CallExpression":
            return truth && (loadCall(t, TESTED_LOADS) || loadCall(t, RUN_LOADS)) ? t : undefined;
          case "Identifier": {
            // A variable written only in this function before the test, on this run of the path.
            const binding = scopes.resolve(t);
            const defs = binding?.definitions ?? [];
            if (!binding || defs.length === 0 || defs.some((d) => d.node.end > t.start || functionOf(d.node) !== site.fn || !onPath(d.node))) return undefined;
            // Read once per write and truth value; a variable whose proof needs itself proves nothing.
            const cache = proven[truth ? 1 : 0];
            const known = cache.get(binding);
            if (known !== undefined) return known ?? undefined;
            cache.set(binding, null);
            const load = variable(binding, defs, truth, depth);
            cache.set(binding, load ?? null);
            return load;
          }
          default:
            return undefined;
        }
      };
      /** `if (!gr.get(id)) return;`, or an else that exits: the load the code after it may rely on. */
      const exitGuard = (statement: AnyNode, depth: number): AnyNode | undefined => {
        if (statement.type !== "IfStatement") return undefined;
        const viaThen = exits(statement.consequent) ? implies(statement.test, false, depth) : undefined;
        return viaThen ?? (statement.alternate && exits(statement.alternate) ? implies(statement.test, true, depth) : undefined);
      };
      /** The last insert() or update() of the record that always runs in `statement`. */
      const ranLoad = (statement: AnyNode): AnyNode | undefined => {
        let found: AnyNode | undefined;
        const stack: AnyNode[] = [statement];
        const push = (...nodes: Array<AnyNode | null | undefined>): void => {
          for (const n of nodes) if (n && n.type !== "SpreadElement") stack.push(n);
        };
        while (stack.length) {
          const n = stack.pop()!;
          switch (n.type) {
            case "ExpressionStatement":
              push(n.expression);
              break;
            case "VariableDeclaration":
              push(...n.declarations.map((d) => d.init));
              break;
            case "IfStatement":
              push(n.test);
              break;
            case "SwitchStatement":
              push(n.discriminant);
              break;
            case "CallExpression":
              if (loadCall(n, RUN_LOADS) && (!found || n.start > found.start)) found = n;
              push(n.callee, ...n.arguments);
              break;
            case "NewExpression":
              push(...n.arguments);
              break;
            case "MemberExpression":
              push(n.object, n.computed ? n.property : undefined);
              break;
            case "AssignmentExpression":
              // `x ||= gr.insert()` runs the insert only sometimes.
              push(LOGICAL_ASSIGNMENTS.has(n.operator) ? undefined : n.right, n.left.type === "MemberExpression" ? n.left : undefined);
              break;
            case "LogicalExpression":
              push(n.left);
              break;
            case "ConditionalExpression":
              push(n.test);
              break;
            case "BinaryExpression":
              push(n.left, n.right);
              break;
            case "UnaryExpression":
              push(n.argument);
              break;
            case "SequenceExpression":
              push(...n.expressions);
              break;
            case "ArrayExpression":
              push(...n.elements);
              break;
            case "ObjectExpression":
              for (const p of n.properties) if (p.type === "Property") push(p.value);
              break;
            case "TemplateLiteral":
              push(...n.expressions);
              break;
          }
        }
        return found;
      };

      // No load before this point can hold: the first load of the record, or the last reset.
      const floor = Math.max(last, group.loads[0]!.start);
      /** A load on the path to `target` (`nodes`: its enclosing nodes in the write's function) that holds at the write. */
      const search = (nodes: readonly AnyNode[], target: AnyNode, depth: number): AnyNode | undefined => {
        let scanned = 0;
        for (let i = nodes.length - 1; i >= 0; i--) {
          const node = nodes[i]!;
          const child = i === nodes.length - 1 ? target : nodes[i + 1]!;
          let found: AnyNode | undefined;
          switch (node.type) {
            case "IfStatement":
            case "ConditionalExpression":
              if (child === node.consequent) found = implies(node.test, true, depth);
              else if (child === node.alternate) found = implies(node.test, false, depth);
              break;
            case "LogicalExpression":
              if (child === node.right && node.operator !== "??") found = implies(node.left, node.operator === "&&", depth);
              break;
            case "WhileStatement":
              if (child === node.body) found = implies(node.test, true, depth);
              break;
            case "ForStatement":
              if (node.test && (child === node.body || child === node.update)) found = implies(node.test, true, depth);
              // In the update clause the body has run since the test: an unload there comes between them.
              if (child === node.update && unloads.some((points) => anyWithin(points, node.body))) found = undefined;
              break;
            case "Program":
            case "BlockStatement":
            case "StaticBlock":
            case "SwitchCase": {
              const list: readonly AnyNode[] = node.type === "SwitchCase" ? node.consequent : node.body;
              for (let k = list.indexOf(child) - 1; k >= 0 && !found; k--) {
                const statement = list[k]!;
                if (statement.end <= floor) break;
                if (++scanned > MAX_PATH_STATEMENTS || (depth > 0 && ++work > MAX_GUARD_WORK)) return undefined;
                found = exitGuard(statement, depth) ?? ranLoad(statement);
                if (found && !holds(found)) found = undefined;
              }
              break;
            }
          }
          if (found && holds(found)) return found;
          if (node.start <= floor) break;
        }
        return undefined;
      };
      return search(path, call, 0) !== undefined;
    };

    interface RecordsGiven {
      readonly gets: ReadonlySet<Binding | Place>;
      readonly unloaded: ReadonlySet<Binding | Place>;
      readonly later: ReadonlySet<Binding | Place>;
    }
    /** Whether the site's variable may hold the record of an earlier call or turn. */
    const isOld = (site: Site, group: RecordGroup): boolean => group.stale.has(site.binding) && !isCurrent(site.binding, site.at, group);
    const lastCalled = new WeakMap<readonly Point[], number>();
    const again = new WeakMap<readonly Point[], Map<AnyNode, boolean>>();
    /** Whether a loop unloads the record and makes no new one. */
    const sameRecordAgain = (points: readonly Point[], loop: AnyNode): boolean => {
      let byLoop = again.get(points);
      if (!byLoop) again.set(points, (byLoop = new Map()));
      let known = byLoop.get(loop);
      if (known === undefined) {
        const within = points.slice(firstFrom(points, loop.start), firstFrom(points, loop.end));
        byLoop.set(loop, (known = within.length > 0 && within.every((p) => !p.given)));
      }
      return known;
    };
    /** Whether something may unload the record after `site`: later in its function, in another one, or in a later turn of a loop that makes no new record. */
    const unloadedAfter = (site: Site, group: RecordGroup): boolean => {
      for (const [fn, points] of group.resets) {
        let last = lastCalled.get(points);
        if (last === undefined) lastCalled.set(points, (last = points.reduce((at, p) => (p.given ? at : p.start), -1)));
        if (last < 0) continue;
        if (fn !== site.fn || last >= site.end) return true;
        if (site.loops.some((loop) => sameRecordAgain(points, loop))) return true;
      }
      return false;
    };
    /**
     * The parameters that a call gives a record (`gets`), the ones it may give a record nothing
     * loaded (`unloaded`), and the ones whose record may be unloaded after the call (`later`), through the parameters of the functions between: of `wanted` and all they
     * get theirs from.
     */
    const recordsGiven = (wanted: readonly Binding[]): RecordsGiven => {
      const gets = new Set<Binding | Place>();
      const unloaded = new Set<Binding | Place>();
      const later = new Set<Binding | Place>();
      /** How a record goes on: as it is (`kept`), loaded on the way, or after something may have unloaded it. */
      type Way = "kept" | "loaded" | "unloaded";
      /** `old`: it may be the record of an earlier call. */
      const flows = new Map<Binding | Place, Array<{ to: Binding | Place; way: Way; old: boolean }>>();
      const into = new Map<Binding | Place, Place[]>();
      for (const place of ownRuns().places)
        for (const to of [...place.params, ...place.also]) {
          const list = into.get(to);
          if (list) list.push(place);
          else into.set(to, [place]);
        }
      const facts: Array<{ at: Binding | Place; way: Way | "later" }> = [];
      const flow = (from: Binding | Place, to: Binding | Place, way: Way, old = false): void => {
        const list = flows.get(from);
        if (list) list.push({ to, way, old });
        else flows.set(from, [{ to, way, old }]);
      };
      /** What a call gives the place: a record, or what a parameter of its own function holds. */
      const give = (place: Place, call: AnyNode, leaf: AnyNode): void => {
        const binding = leaf.type === "Identifier" ? scopes.resolve(leaf) : undefined;
        const group = binding && groupOf(binding);
        const record = isRecord(leaf, ctx);
        if (!record && !(group && isParameter(group.root))) return;
        const site = binding && siteOf(leaf, call.end, binding, new Set([call]), functionOf(leaf), pathTo(leaf));
        const isLoaded = site !== undefined && loaded(site, group!);
        if (site && unloadedAfter(site, group!)) facts.push({ at: place, way: "later" });
        if (record) facts.push({ at: place, way: isLoaded ? "loaded" : "unloaded" });
        else {
          flow(group!.root, place, isLoaded ? "loaded" : keptFromEntry(site!, group!) ? "kept" : "unloaded", isOld(site!, group!));
          reach(group!.root);
        }
      };
      const reached = new Set<Binding | Place>();
      const queue: Array<Binding | Place> = [];
      const reach = (at: Binding | Place): void => {
        if (reached.has(at)) return;
        reached.add(at);
        queue.push(at);
      };
      for (const binding of wanted) reach(binding);
      for (let at = queue.pop(); at; at = queue.pop()) {
        for (const place of into.get(at) ?? []) {
          flow(place, at, "kept");
          reach(place);
        }
        if ("given" in at) for (const { call, value } of at.given) for (const leaf of leavesOf(value)) give(at, call, leaf);
      }
      for (let fact = facts.pop(); fact; fact = facts.pop()) {
        const { at, way } = fact;
        if (way === "later") {
          if (later.has(at)) continue;
          later.add(at);
          for (const next of flows.get(at) ?? []) facts.push({ at: next.to, way }, ...(next.old ? [{ at: next.to, way: "unloaded" as const }] : []));
          continue;
        }
        if (way === "unloaded" ? unloaded.has(at) : gets.has(at)) continue;
        gets.add(at);
        if (way === "unloaded") unloaded.add(at);
        for (const next of flows.get(at) ?? []) facts.push({ at: next.to, way: next.way === "kept" ? way : next.way });
      }
      return { gets, unloaded, later };
    };
    const siteOf = (at: AnyNode, end: number, binding: Binding, own: ReadonlySet<AnyNode>, fn: AnyNode, path: readonly AnyNode[]): Site => ({
      at,
      end,
      binding,
      own,
      fn,
      path,
      loops: path.filter((n) => isLoop(n) && repeats(n, at)),
    });
    const siteOfWrite = ({ call, binding, own, fn, ancestors }: UnloadedWrite): Site => {
      // The write's own function: its enclosing nodes from the innermost function on.
      let first = 0;
      for (let i = ancestors.length - 1; i >= 0; i--) {
        if (isFunction(ancestors[i]!)) {
          first = i + 1;
          break;
        }
      }
      return siteOf(call, call.end, binding!, own, fn, ancestors.slice(first));
    };

    const out: Reported[] = [];
    // A write on a parameter runs on the record the script's calls give it: where nothing in its
    // function loads the record, the calls are judged as the write.
    const open: Array<{ write: UnloadedWrite; parameter: Binding; kept: boolean; old: boolean; test: boolean }> = [];
    for (const write of givenWrites) {
      const group = groupOf(write.binding!);
      if (!isParameter(group.root)) continue;
      const site = siteOfWrite(write);
      if (!loaded(site, group))
        open.push({ write, parameter: group.root, kept: keptFromEntry(site, group), old: isOld(site, group), test: needsTest(site, group, true) });
    }
    if (open.length > 0) {
      const { gets, unloaded, later } = recordsGiven(open.map(({ parameter }) => parameter));
      for (const { write, parameter, kept, old, test } of open) {
        const isUnloaded = kept ? unloaded.has(parameter) || (old && later.has(parameter)) : gets.has(parameter);
        if (isUnloaded) out.push(unloadedFinding(write, false, true, test));
      }
    }

    for (const write of writes) {
      let certain: boolean;
      let test = false;
      if (write.binding) {
        const group = groupOf(write.binding);
        const site = siteOfWrite(write);
        const { loops } = site;
        if (loaded(site, group)) continue;
        // Certain when nothing may load the record before the write (earlier in its function, in a
        // loop around it, in another function, or in code it is handed to), and every value the
        // variable may hold there is a record made in place or no record at all.
        const precedes = (node: AnyNode, fn: AnyNode): boolean => fn !== write.fn || node.start < write.call.end || loops.some((loop) => repeats(loop, node));
        const mayLoad = group.loads.some((p) => !write.own.has(p.self) && precedes(p.node, p.fn));
        const madeHere = !rootValues(group.root).others.some((d) => precedes(d.node, functionOf(d.node)));
        certain = !group.overflow && !mayLoad && madeHere;
        test = !certain && needsTest(site, group, false);
      } else {
        certain = made(write.record, scopes, values).unloaded;
      }
      out.push(unloadedFinding(write, certain, false, test));
    }
    return out;
  };

  return { rule, findings };
}

/**
 * The CORR-UPDATE-UNLOADED finding of a write in a script only the text scan judges (FIX-088): a
 * certain block, as nothing in the text loads the record and `--force` is what sends such a script.
 */
export function unloadedScanFinding(
  write: { variable?: string; method: string; untested?: { variable: string; method: string } },
  at: { line: number; column: number },
  snippet: string,
): PolicyFinding {
  const { variable, method, untested } = write;
  const effect = method === "deleteRecord" ? "deleteRecord() has no record to delete" : `${method}() inserts a new record instead of changing one`;
  const scanned = "The script does not parse, so a text scan found this, and no flag lowers it";
  const message =
    variable === undefined
      ? `${method}() runs on a record made in place, which nothing loaded, so ${effect}. ${scanned}: keep the record in a variable and test its get() first.`
      : `${variable}.${method}() ` +
        (untested !== undefined
          ? `may run on a record nothing loaded: nothing uses the result of ${untested.variable}'s ${untested.method}(). If it found no record, ${effect}.`
          : `runs on a record nothing loaded: no get(), next(), insert() or isValidRecord() in the script is called on ${variable}. ` +
            `If other code did not load it, ${effect}.`) +
        ` ${scanned}; a tested ${variable}.isValidRecord() counts as a load.`;
  return {
    rule: "CORR-UPDATE-UNLOADED",
    action: "block",
    resolve: "fix",
    ...at,
    snippet,
    message,
    fix: `if (!${variable ?? "gr"}.get(id)) { return 'not found'; }`,
    confidence: "medium",
    certain: true,
  };
}

/** The CORR-UPDATE-UNLOADED finding of one write, never certain for a method by an unreadable name; `test`: a test of the record right before the write lifts it. */
function unloadedFinding(write: UnloadedWrite, certain: boolean, given: boolean, test: boolean): Reported {
  const name = write.binding?.name;
  const lift = test ? ` If the script loads it elsewhere, test ${name ?? "gr"}.isValidRecord() right before the call: that counts as a load.` : "";
  if (write.method === undefined) return unreadFinding(write, given, lift);
  const effect =
    write.method === "deleteRecord"
      ? "deleteRecord() has no record to delete"
      : write.method === "A4S.mustUpdate"
        ? "A4S.mustUpdate() throws at run time instead of updating"
        : `${write.method}() inserts a new record instead of changing one`;
  // A certain update may be meant to create the record.
  const insert = write.method === "A4S.mustUpdate" ? "A4S.mustInsert()" : write.method === "updateWithReferences" ? "insertWithReferences()" : "insert()";
  const create = certain && write.method !== "deleteRecord" ? ` To create a record, call ${insert} instead.` : "";
  let message: string;
  if (name === undefined) {
    const call = `${write.method}()`;
    message = certain
      ? `${call} runs on a record made in place, which nothing loaded, so ${effect}.${create}`
      : `${call} may run on a record nothing loaded: nothing on the path to it tests the record it is called on. If it is not loaded, ${effect}.`;
  } else {
    const call = write.method === "A4S.mustUpdate" ? `A4S.mustUpdate(${name})` : `${name}.${write.method}()`;
    message = certain
      ? `${call} runs on a record nothing loaded: no get(), next(), insert() or isValidRecord() call can come before it, so ${effect}.${create}`
      : `${call} may run on a record nothing loaded: on the path to it no get() whose result is tested, no next() in a loop or an if, ` +
        `no insert() and no isValidRecord() test guards it${given ? ", and a call of its function may give it such a record" : ""}. If ${name} is not loaded, ${effect}.${lift}`;
  }
  return {
    rule: "CORR-UPDATE-UNLOADED",
    action: "warn",
    message,
    position: positionOf(write.at),
    fix: `if (!${name ?? "gr"}.get(id)) { return 'not found'; }`,
    ...(certain ? { certain: true } : {}),
  };
}

/** The finding of a call by a name the analyzer cannot read, which may be a write (FIX-252). */
function unreadFinding(write: UnloadedWrite, given: boolean, lift: string): Reported {
  const name = write.binding?.name;
  return {
    rule: "CORR-UPDATE-UNLOADED",
    action: "warn",
    message:
      `The method called here${name === undefined ? "" : ` on ${name}`} has a name the analyzer cannot read, so it may be update() or deleteRecord(), and it may run on a record ` +
      `nothing loaded: no tested get(), no next() in a loop or an if, no insert() and no isValidRecord() test guards it${given ? ", and a call of its function may give it such a record" : ""}. ` +
      `An update() then inserts a new record, and a deleteRecord() has no record to delete.${lift}`,
    position: positionOf(write.at),
    fix: `Call the method by its name, or load the record first: if (!${name ?? "gr"}.get(id)) { return 'not found'; }`,
  };
}

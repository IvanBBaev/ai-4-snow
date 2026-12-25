// WRITE-UNRESOLVED-TABLE (B-036; OD-53 I4-Q13): a record write whose table the analyzer cannot
// resolve to a literal. Pure: no I/O.
//
// Tier X, never suppressible: inside a story frame it is a row of the never list (scope `frame`).
// Outside one (FIX-159; OD-75 E15-Q6) only a write on a table the run's parameters name waits for the
// user's `--allow WRITE-UNRESOLVED-TABLE` (and `next`'s read-only count first): a table
// `A4S.params.<name>` of a `--file`, which the never list reads (FIX-064), directly or through a
// plain variable whose every assignment is that, optionally with `.trim()`, on a record created on it
// and followed as below to the write, in a script that cannot change what `A4S.params` or `.trim()`
// gives (params-trust.ts). Every other write is refused whatever the flags, on every profile
// (`resolve: "none"`, no `unlock`), and `next` names its fixes: a table named as a literal, or the
// table passed as a `--file`. Fail closed: a record of the script's own function's parameter, one a
// function returns, one in a branch or a container, a script with `with`, `--raw` and a tag's value
// are not followed.
// The finding comes beside the tier-W one of the same write (WRITE-DML, WRITE-BULK, write.ts),
// one per write. A write is:
//   - a call of a record-write method (`gr.update()`, `gr['update']()`, as the tag of a template,
//     after `new`, by its bare name inside `with (record)`), `A4S.mustInsert(gr)` and
//     `mustUpdate`, and a GlideMultipleUpdate or GlideMultipleDelete on its table argument;
//   - a method named at run time (`gr[m]()`) on a record whose table is not known, and a function run
//     with a record as its receiver (`f.call(gr)`, `f.apply`, `f.bind`, `Reflect.apply(f, gr, a)`, an
//     array method's `thisArg`, any argument of a function method another runs), followed as where the
//     function is called on the record (FIX-285). On a value the analyzer cannot type a method named at
//     run time stays EXEC-DYNAMIC-MEMBER's, as callback idioms look the same; a function run on one is
//     a write on a table the analyzer cannot resolve where the script hands a record on where the walk
//     does not follow it (`escaped`), and keeps its verdict elsewhere;
//   - a TableUtils drop (FIX-154 review round 3), which deletes every record of its table: called,
//     as a tag, through `.call`, `.apply` or `Reflect.apply` with its arguments given there, or taken
//     as a value, whose table is not known; its table is the drop's table argument, else the one
//     its TableUtils is made with. A word only the `drop*` row matches, on a value the analyzer
//     cannot type in a script that never names TableUtils (`menu.dropdown()`), is no drop (B-035);
//   - a write method taken as a value (`var f = gr.deleteRecord`, a destructured one, one passed
//     on): it may run on any record, so its table is not known even where `gr`'s is. With
//     `.call`, `.apply`, `.bind` or `Reflect.apply` in place, the record is the one given there. On
//     a value the analyzer cannot type, `update` and `insert` are common names: one stored, by
//     itself or through `||`, `&&`, `?:`, a comma or a chained assignment, counts only when a variable it is
//     stored in is called, and one passed on or kept in an object does not count.
// The table is resolved when the value model (values.ts) types the record on literal tables only.
// A table NAME that is anything else (a parameter, `arguments[0]`, `A4S.params.t`, a member, an
// element, a looked-up or computed name) never is, even where the script's own call passes a
// literal: no other table rule sees through it either. A RECORD handed to a local function
// (`function close(r) { r.update(); } close(inc);`) is followed to the arguments of the calls the
// analyzer sees enter the function (runs.ts): each that gives a record on literal tables at that
// position gives those tables. No other rule does that, so the tier-X effects of those tables
// (WRITE-SECURITY-TABLE, WRITE-SCHEMA, …) are reported here, at the write, under their own rule,
// but for the tables the table rules already see written there (by a call or a tag of the member,
// or by a run of it through `.call`, `.apply` or `Reflect.apply`); so is WRITE-LOG-INSERT, for an
// insert on a table of the system log (B-947). Where another call gives
// anything else, the function may be entered in a way the analyzer does not see, or the record may
// be another one (below), the write is WRITE-UNRESOLVED-TABLE beside them. Everything else (a
// record a function returned, getRefRecord(), an array's element, `current`, a caught value, a
// parameter that is written again or has a default, one on more than MAX_RECORD_TABLES tables) is
// not resolved: fail closed. A tier-X rule is reported once per write, however many of its tables
// have it, so neither the cost nor the findings are writes times tables.
//
// Three things leave the record a write is on in doubt, so then the write is WRITE-UNRESOLVED-TABLE,
// and the literal tables the analyzer follows the record to keep their own rules beside it, as on a
// record written where it is made (FIX-140):
//   - a `with` anywhere in the script: inside it any name may be a member of its object. A write
//     by its bare name in `with (record)` keeps the record's literal tables, unless it is inside a
//     second `with` or the record was created inside one;
//   - a name the record, its class or its table is read from that the script may also write as a
//     member of the global object (`this.gr = …`), or that is an undeclared alias of `A4S` in doubt
//     (global-names.ts);
//   - a record beside another value: one the analyzer cannot type beside it (a helper that may be
//     replaced, FIX-089), and for a parameter a call that gives it anything else, `arguments` read
//     in the function, a call of it nobody sees through the global object, a way into it the
//     analyzer does not see.

import type {
  AnyNode,
  CallExpression,
  Identifier,
  MemberExpression,
  NewExpression,
  ObjectPattern,
  TaggedTemplateExpression,
} from "../../../vendor/acorn/acorn.mjs";
import {
  dropWord,
  effectsAt,
  lookupBareMethod,
  memberEffects,
  namesClass,
  serverGlobal,
  stripGlobal,
  tableEffects,
  type EffectMatch,
  type TableEntry,
} from "../api.js";
import { isFunction, staticPropertyName, valueFlow } from "../ast.js";
import {
  argumentAt,
  bindsRecordClass,
  isOwnBuiltIn,
  isReflectApply,
  mayBeReflectApply,
  mayRebind,
  memberWriterTargets,
  recordStores,
  receiverHeld,
  mayBeRecordItself,
  receiversIn,
  recordMethodsHeld,
  runsAnother,
  storedFunctionTargets,
  thisArgRuns,
} from "../invocations.js";
import { CODE_FROM_STRING, holdsQueryScript, paramsTrust } from "../params-trust.js";
import { escapeCounts, recordEscapes } from "../record-escapes.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { isScriptFunction, type Binding } from "../scope.js";
import type { Finding, Position } from "../types.js";
import { aliasedGlobalName, globalName, isDoubted, isTaken, isUntyped, mayBeOther, UNKNOWN, type AbstractValue } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { NEVER_OPS, type NeverOp } from "../../never/index.js";
import { CALLED_FACT, TIER_X, tableMessage } from "./dangerous.js";
import { isTableDrop, NEVER_DML_METHODS, NEVER_FIX, neverGlobalOps, neverMethodOps, opsOfNames, opsOfThisCall, unlistedDropTables, verbOf } from "./never.js";
import { globalNames, valueParts } from "./global-names.js";
import { unwrap } from "./records.js";
import { runs } from "./runs.js";
import { unlistedMethodOf } from "./unmodeled.js";
import { isInsert, logInsert, logTable } from "./write.js";

export const UNRESOLVED_TABLE_RULE = "WRITE-UNRESOLVED-TABLE";

/** The rule this module adds, for the policy's rule catalogue. */
export const UNRESOLVED_TABLE_RULES: readonly RuleDef[] = [{ id: UNRESOLVED_TABLE_RULE, tier: "X", suppressible: false, qualifier: "table" }];

/** Variables and parameters followed from one record to where it is created, at most: past it the table is not resolved. */
export const MAX_RECORD_STEPS = 16;

/** Tables one record is followed to, at most: past it the table is not resolved. A helper's tables beside the unknown value count apart (FIX-142, FIX-197). */
export const MAX_RECORD_TABLES = 64;

/** Findings of a write's further tables under one rule, at most: past it such a rule and table is reported only where it is new (B-260). A write's first finding of each rule is always reported. */
export const MAX_TABLE_REPORTS = 1024;

/**
 * How only a record of the helper beside the unknown value gives a table, by which goes first past
 * MAX_RECORD_TABLES: a taken form's (FIX-142), then an alias's or a tag's in doubt (FIX-197).
 */
const DOUBTED_TABLE = 1;
const TAKEN_TABLE = 2;
type Beside = typeof DOUBTED_TABLE | typeof TAKEN_TABLE;

const FIX = "Name the table as a literal where the record is created, such as new GlideRecord('x_acme_request'), so the analyzer can check the write.";

/** How the run's parameters name a table (FIX-159): not at all, plainly, or through `.trim()`. */
type Naming = false | "plain" | "trim";

/** Two namings of one value: "trim" where either needs `.trim()`, false where either names nothing. */
const joined = (a: Naming, b: Naming): Naming => (a === false || b === false ? false : a === "trim" || b === "trim" ? "trim" : "plain");

/** The findings of writes the run's parameters name only through `.trim()`: {@link holdTrimmed} holds them where code from a string runs. */
const TRIMMED = new WeakSet<object>();

/**
 * After the walk (FIX-159 review round 3): a write the run's parameters name only through `.trim()`
 * is refused whatever the flags where EXEC-DYNAMIC, EXEC-JAVA or EXEC-QUERY-SCRIPT reports in the
 * script, as code from a string the analyzer does not read may have replaced `trim`. The trust's
 * own name and text tests (params-trust.ts) decline earlier; this makes it exactly as wide as the
 * analyzer's own detection of such code. Returns the findings.
 */
export function holdTrimmed<T extends Finding>(findings: T[]): T[] {
  if (!findings.some((f) => CODE_FROM_STRING.has(f.rule))) return findings;
  for (const f of findings) {
    if (!TRIMMED.has(f)) continue;
    f.resolve = "none";
    delete f.unlock;
  }
  return findings;
}

/** The fix of a write method taken as a value, whose record no name can tell. */
const CALL_FIX = "Call the method on the record itself, created on a table named as a literal, such as new GlideRecord('x_acme_request').";

/**
 * The fix of a write on a record the script's own function is given as a parameter, which the analyzer
 * follows only through a plain call of the function by its own name (FIX-159 review round 2).
 */
const HANDED_FIX =
  "Create the record on a table named as a literal, such as new GlideRecord('x_acme_request'), and write it where it is created, or hand it to the function by a plain call of its own name, such as save(gr), where the script enters the function no other way: the analyzer does not follow a record through .call, .apply, a spread, an array's callback, a parameter with a default, a pattern or a rest element, a copy of the function's name or a name that holds other functions too, into a function that reads arguments, is also handed out or kept in an array, or is called through the global object.";

/** The fix of a write in a script with a `with`, where any name may be a member of its object. */
const WITH_FIX =
  "Write the script without `with`: inside it any name may be a member of the object, so the analyzer cannot tell which record or table a name is.";

/** The fix of a write on a name the script also writes as a member, which may be the global object's. */
const GLOBAL_FIX =
  "Declare the variable with var and do not write it, or the platform's global, as a member of another object (this.gr = …, global.gr = …), so the analyzer can tell the table.";

/**
 * The fix of a function run on a value the analyzer cannot type, in a script that lets a record go where
 * the walk does not follow it (FIX-285): a read-only helper run so (`fn.call(this, row)`, `fn.apply(this,
 * arguments)`) passes as a plain call, or run on null.
 */
const ESCAPED_FIX =
  "Call the function plainly (fn(row)), or run it on null, a literal, or the record itself in the variable it is created in on a table named as a literal: the analyzer cannot tell which record an element, a member, a parameter, this, a list or object that may hold one, or a function's result is, and the script hands a record on where the analyzer does not follow it.";

/** The fix of a record code the analyzer does not see may write (FIX-285 review round 3, record-escapes.ts). */
const ESCAPE_FIX =
  "Keep the record to the script's own code: create it on a table named as a literal (or one a --file names) and write it where it is created; do not hand it to code the analyzer does not see, put it in a list, a Map, a Set or an object, put a function on it, or run a member its class does not list on it.";

/** The same, where `this` is a variable of the global object: one the script does not declare, or with `--raw` one of its top level. */
const GLOBAL_ESCAPED_FIX =
  "Declare the variable with var inside a function, or run the script with the wrapper (without --raw), where a variable of its top level is its own: a name the script does not declare, and sent raw one of its top level, is a member of the global object, which code the analyzer does not see may give a record the script hands on.";

/** Write methods whose name is an ordinary word too: taken from a value the analyzer cannot type, they count only when called. */
const COMMON_NAMES: ReadonlySet<string> = new Set(["insert", "update"]);

/** Function methods that run (or bind) a function with their first argument as `this`. */
const THIS_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);

/** What the finding says, in the analyzer's words or the text scan's (`what` is the write, `x.update()`). */
export function unresolvedTableMessage(what: string, ops: readonly NeverOp[]): string {
  return `${what} ${unresolvedTableEffect(ops)}.`;
}

/** The text scan's effect phrase (fallback.ts). */
export function unresolvedTableEffect(ops: readonly NeverOp[]): string {
  return `${verbOf(ops)} a table the analyzer cannot resolve to a literal name, so no rule can tell which table it changes`;
}

export interface UnresolvedTableOptions {
  raw?: boolean;
  /** The text of each `--file` by its parameter's name: `A4S.params.<name>` of one is a table the run's parameters name (FIX-159). */
  files?: Readonly<Record<string, string>>;
  /** The script runs in a story frame: the write is refused there, so the fix is the never list's. */
  frame?: boolean;
  /**
   * The never list's trust of the script, which a `javascript:` value's script that writes trusted
   * code drops, the parameters' too (FIX-156): read after the walk, beside params-trust.ts.
   */
  trust?: () => { readonly params: boolean };
}

interface Site {
  position: Position;
  what: string;
  ops: readonly NeverOp[];
  fix?: string;
  /** The record written, when the write names one: followed to its table after the walk. */
  record?: AnyNode;
  /**
   * The literal tables the table rules see written here: those of a call or tag of the member, and
   * of the record a run of it through `.call`, `.apply` or `Reflect.apply` is on. Their findings come from there.
   */
  seen?: ReadonlySet<string>;
  /** What an insert does, in the catalogue's words: on a table of the system log it is WRITE-LOG-INSERT too (B-947). */
  inserts?: string;
  /** The receiver's type is not known, so the value may be no record at all. */
  untyped: boolean;
  /** Counts only when one of these variables, which hold the method, is called. */
  heldIn?: readonly Binding[];
  /** A GlideMultiple* global stored in this variable: counts unless every use of it is a call with its own table. */
  aliasOf?: Binding;
  /**
   * The value model tells what this write is on: it counts only where the names that value was read
   * from may stand for another one (`isMisread`). What is read: the record, the class, the table.
   */
  reads?: readonly AnyNode[];
  /** A name called inside `with (object)`, on a record the value model types. */
  inWith?: { readonly object: AnyNode; readonly nested: boolean };
  /**
   * What tells whether the run's parameters name the table (FIX-159), where `record` does not: the
   * record a write runs on (`gr[m]()`, `f.call(gr)`), or a GlideMultiple* global's table argument.
   */
  origin?: { readonly node: AnyNode; readonly kind: "record" | "table" | "tableutils" };
  /**
   * A function run on a value the analyzer cannot type (FIX-285): it may be any record the script lets
   * go where the walk does not follow it, so it counts only where the script lets one go there.
   */
  escaped?: true;
  /** A record given to code the analyzer does not see (FIX-285): written by any method, so the write tier applies to its literal tables too. */
  escape?: true;
}

/** The tier-X rules of some tables: one for each rule and table, as each needs its own approval (B-260). */
type TableRules = ReadonlyArray<{ rule: string; table: string; entry: TableEntry }>;

/** Where a followed record comes from: the literal tables it is on, and whether it may be another value too. */
interface RecordTables {
  readonly tables: ReadonlySet<string>;
  /**
   * The tables among `tables` that only a record of the helper beside the unknown value gives, and how
   * (values.ts `isDoubted`, `isTaken`): that value stands for them, so past MAX_RECORD_TABLES they go,
   * as in a union, a taken form's before an alias's or a tag's in doubt (FIX-142, FIX-197).
   */
  readonly beside?: ReadonlyMap<string, Beside>;
  /** The record may be another value as well (the module comment's three things): the write is WRITE-UNRESOLVED-TABLE beside the tables' rules. */
  readonly open: boolean;
  /** Why, in part: a name on the way may change through the global object or code the analyzer does not see, so the fix is to declare it. */
  readonly global: boolean;
}

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

/** The rule, as the walk rules it needs: how the script's functions are entered, and the writes. */
export function unresolvedTableRules(options: UnresolvedTableOptions = {}): WalkRule[] {
  const entered = runs({ raw: options.raw === true });
  const globals = globalNames({ raw: options.raw === true });
  /**
   * Each write once, by the offset of what names it (the member, the callee, the property). A run on a value the
   * analyzer cannot type (`escaped`), which counts only where the script lets a record go, is kept beside the other
   * write at its offset, not in its place (FIX-285).
   */
  const sites = new Map<number, { site?: Site; escaped?: Site }>();
  /** The functions that read `arguments`, through which a parameter can be written. */
  const readsArguments = new Set<AnyNode>();
  /** The identifiers that are a callee. */
  const callees = new Set<AnyNode>();
  const withObjects: AnyNode[] = [];
  let hasWith = false;
  /** The writes of a variable inside a `with`. */
  const writtenInWith = new Set<AnyNode>();
  /**
   * The values the script puts where the walk does not follow them (FIX-285): a call's, `new`'s or a
   * tag's argument, an element, an object's value, a value stored in a member, returned, thrown or
   * yielded, a parameter's default. A record among them may come back as a value the analyzer cannot type.
   */
  const escaped: AnyNode[] = [];
  const letGo = (node: AnyNode | null | undefined): void => {
    if (node) escaped.push(node.type === "SpreadElement" ? node.argument : node);
  };

  const add = (node: AnyNode, site: Site): void => {
    if (site.ops.length === 0) return;
    // A chain's members (`q.where(…).update(…)`) all start where the chain does.
    const at = node.type === "MemberExpression" ? node.property.start : node.start;
    let here = sites.get(at);
    if (!here) sites.set(at, (here = {}));
    const kind = site.escaped ? "escaped" : "site";
    const earlier = here[kind];
    if (!earlier || (earlier.reads && !site.reads)) here[kind] = site;
  };

  const memberName = (node: MemberExpression, ctx: WalkContext): string | undefined =>
    staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);

  const ownerOf = (node: AnyNode, ctx: WalkContext): string | undefined => globalName(node, ctx.scopes) ?? aliasedGlobalName(node, ctx.scopes);

  /** The record-write effects among `matches` whose table is not known. */
  const unresolved = (matches: readonly EffectMatch[]): EffectMatch[] =>
    matches.filter((match) => match.entry.kind === "method" && match.entry.dml && match.tables.includes(null));

  const opsOf = (matches: readonly EffectMatch[]): readonly NeverOp[] => {
    const ops = new Set(matches.flatMap((match) => (match.entry.kind === "method" ? neverMethodOps(match.entry.method) : [])));
    return NEVER_OPS.filter((op) => ops.has(op));
  };

  /** `inserts` of a site for the insert among `matches`, if one is. */
  const insertsOf = (matches: readonly EffectMatch[]): Pick<Site, "inserts"> => {
    const insert = matches.find(isInsert);
    return insert ? { inserts: insert.entry.effect } : {};
  };

  /** True when an expression may be a record on a table that is not known. */
  const mayBeUnresolvedRecord = (node: AnyNode, ctx: WalkContext): boolean =>
    ctx.valueOf(node).some((v) => (v.kind === "GR" || v.kind === "GQ") && v.table === null);

  const isRecord = (node: AnyNode, ctx: WalkContext): boolean => ctx.valueOf(node).some((v) => v.kind === "GR" || v.kind === "GQ");

  /** The literal tables the record-write effects among `matches` write. */
  const writtenTables = (matches: readonly EffectMatch[]): ReadonlySet<string> =>
    new Set(
      matches.flatMap((match) => (match.entry.kind === "method" && match.entry.dml ? match.tables.filter((table): table is string => table !== null) : [])),
    );

  /** A call of a member (or its use as a tag, `called`, or after `new`): the writes of `matches` on `record`. */
  const memberWrite = (member: MemberExpression, matches: readonly EffectMatch[], record: AnyNode | undefined, ctx: WalkContext, called = false): void => {
    const open = unresolved(matches);
    const name = memberName(member, ctx) ?? "";
    if (open.length === 0) {
      const typedAs = matches.find((match) => match.via === "class")?.receiver;
      add(member, {
        position: positionOf(member.property),
        what: typedAs ? `${typedAs}.${name}()` : `${name}()`,
        ops: neverMethodOps(name),
        untyped: true,
        reads: record && record !== member.object ? [member.object, record] : [member.object],
      });
      return;
    }
    const typed = open.find((match) => match.via === "class");
    add(member, {
      position: positionOf(member.property),
      what: typed?.receiver ? `${typed.receiver}.${name}()` : `${name}()`,
      ops: opsOf(open),
      ...(record ? { record, ...insertsOf(open) } : {}),
      ...(called ? { seen: writtenTables(matches) } : {}),
      untyped: !typed,
    });
  };

  /**
   * `u[m](t)`: a method the analyzer cannot name, on a TableUtils, which may be one of its drops
   * (review round 4): of its table argument, else of the table the TableUtils is made with.
   */
  const computedDrop = (member: MemberExpression, args: readonly AnyNode[], ctx: WalkContext): void => {
    // Not a member an enumeration hands out (FIX-112's `o[…]()`), whose arguments no call shows.
    if ((member.property as AnyNode).type === "SpreadElement") return;
    const self = ctx.valueOf(member.object);
    if (!self.some((v) => v.kind === "Class" && stripGlobal(v.name) === "TableUtils")) return;
    const argValues = argumentValues(args, ctx);
    const tables =
      args.length > 0
        ? (argValues[0] ?? [UNKNOWN]).map((v) => (v.kind === "Str" ? v.value : null))
        : self.map((v) => (v.kind === "Class" && typeof v.table === "string" ? v.table : null));
    const first = args[0];
    const site = { position: positionOf(member.property), what: "A method named at run time on a TableUtils", ops: NEVER_OPS, untyped: false };
    if (!tables.includes(null)) {
      add(member, { ...site, reads: [member.object, ...(first && first.type !== "SpreadElement" ? [first] : [])] });
      return;
    }
    const origin =
      args.length === 0
        ? { node: member.object, kind: "tableutils" as const }
        : first && first.type !== "SpreadElement"
          ? { node: first, kind: "table" as const }
          : undefined;
    add(member, { ...site, ...(origin ? { origin } : {}) });
  };

  /** `gr[m]()`: a method the analyzer cannot name, on a record whose table it does not know. */
  const computedWrite = (member: MemberExpression, ctx: WalkContext): void => {
    const isOpen = mayBeUnresolvedRecord(member.object, ctx);
    if (!isOpen && !isRecord(member.object, ctx)) return;
    add(member, {
      position: positionOf(member.property),
      what: "A method named at run time",
      ops: opsOfNames(ctx.valueOf(member.property)),
      untyped: false,
      ...(isOpen ? { origin: { node: member.object, kind: "record" } } : { reads: [member.object] }),
    });
  };

  /**
   * The tables a drop run with `self` as its TableUtils and `args` (each argument's values, undefined
   * for one the analyzer does not see) may drop: a listed drop's table argument, else the table its
   * TableUtils is made with; a drop the API page does not list may drop either (never.ts). Null for
   * one the analyzer cannot resolve.
   */
  const runTables = (
    match: EffectMatch,
    self: readonly AbstractValue[] | undefined,
    args: ReadonlyArray<readonly AbstractValue[] | undefined> | undefined,
  ): Array<string | null> => {
    const entry = match.entry;
    if (entry.kind !== "method" || entry.tableArg === undefined) return unlistedDropTables(self, args);
    if (!args) return [null];
    if (args.length > entry.tableArg) return (args[entry.tableArg] ?? [UNKNOWN]).map((v) => (v.kind === "Str" ? v.value : null));
    return (self && self.length > 0 ? self : [UNKNOWN]).map((v) => (v.kind === "Class" && typeof v.table === "string" ? v.table : null));
  };

  const argumentValues = (args: ReadonlyArray<AnyNode | null | undefined>, ctx: WalkContext): Array<readonly AbstractValue[] | undefined> =>
    args.map((arg) => (arg && arg.type !== "SpreadElement" ? ctx.valueOf(arg) : undefined));

  /**
   * A TableUtils drop (FIX-154 review round 3): it deletes every record of its table, so where the
   * analyzer cannot resolve that table it is FIX-159's write on a table it cannot resolve, refused
   * whatever the flags unless the run's parameters name the table: the drop's table argument, or
   * the one its TableUtils is made with (`new TableUtils(A4S.params.t).drop()`). `args` undefined: a
   * tag's, which the analyzer does not read. A word only the `drop*` row matches, on a value the
   * analyzer cannot type in a script that never names TableUtils, is no drop (B-035, `dropWord`).
   */
  const dropWrite = (
    member: MemberExpression,
    matches: readonly EffectMatch[],
    self: AnyNode | undefined,
    args: readonly AnyNode[] | undefined,
    ctx: WalkContext,
    how?: string,
  ): void => {
    const drops = matches.filter((match) => isTableDrop(match.entry));
    if (drops.length === 0 || dropWord(drops, ctx)) return;
    const selfValues = self ? ctx.valueOf(self) : undefined;
    const argValues = args ? argumentValues(args, ctx) : undefined;
    const open = drops.filter((match) => {
      // A call in place: the effect's own tables, which the table rules judge too.
      const tables = how === undefined && match.tables.length > 0 ? match.tables : runTables(match, selfValues, argValues);
      return tables.includes(null);
    });
    const name = memberName(member, ctx) ?? "drop";
    if (open.length === 0) {
      // Its table is the one the value model gives the TableUtils or the argument: where a name that
      // value was read from may stand for another (the global object, a `with`), the drop is in
      // doubt, as a write on such a record is (B-036; review round 4).
      const typed = drops.find((match) => match.via === "class");
      const first = args?.[0];
      add(member, {
        position: positionOf(member.property),
        what: how ?? (typed?.receiver ? `${typed.receiver}.${name}()` : `${name}()`),
        ops: NEVER_OPS,
        untyped: !typed,
        reads: [...(self ? [self] : []), ...(first && first.type !== "SpreadElement" ? [first] : [])],
      });
      return;
    }
    const typed = open.find((match) => match.via === "class");
    const listed = open.every((match) => match.entry.kind === "method" && match.entry.tableArg !== undefined);
    const first = args?.[0];
    const origin =
      args === undefined
        ? undefined
        : args.length === 0 && self
          ? { node: self, kind: "tableutils" as const }
          : listed && first && first.type !== "SpreadElement"
            ? { node: first, kind: "table" as const }
            : undefined;
    add(member, {
      position: positionOf(member.property),
      what: how ?? (typed?.receiver ? `${typed.receiver}.${name}()` : `${name}()`),
      ops: NEVER_OPS,
      untyped: !typed,
      ...(origin ? { origin } : {}),
    });
  };

  /**
   * A drop read without a call (FIX-154 review round 3): run in place through `.call`, `.apply` or
   * `Reflect.apply`, on the TableUtils and with the arguments given there; taken as a value
   * otherwise (stored, handed on, bound), when it may run on any table, as a taken write method may
   * on any record.
   */
  const dropTaken = (node: MemberExpression, ctx: WalkContext): void => {
    const matches = memberEffects(node, undefined, ctx).filter((match) => isTableDrop(match.entry));
    if (matches.length === 0 || dropWord(matches, ctx)) return;
    const name = memberName(node, ctx) ?? "drop";
    const parent = ctx.parent;
    const call = ctx.ancestors[ctx.ancestors.length - 2];
    const through = parent?.type === "MemberExpression" && parent.object === node ? staticPropertyName(parent) : undefined;
    const isThrough = (through === "call" || through === "apply") && call?.type === "CallExpression" && call.callee === parent;
    const isApplied = parent?.type === "CallExpression" && parent.arguments[0] === node && isReflectApply(unwrap(parent.callee), ctx);
    if (isThrough || isApplied) {
      const host = (isApplied ? parent : call) as CallExpression;
      const self = isApplied ? host.arguments[1] : host.arguments[0];
      const list = isApplied ? host.arguments[2] : through === "apply" ? host.arguments[1] : undefined;
      const array = list && list.type !== "SpreadElement" ? unwrap(list) : undefined;
      const args =
        !isApplied && through === "call"
          ? host.arguments.slice(1)
          : array?.type === "ArrayExpression" && !array.elements.some((e) => !e || e.type === "SpreadElement")
            ? (array.elements as AnyNode[])
            : list === undefined
              ? []
              : undefined;
      dropWrite(
        node,
        matches,
        self && self.type !== "SpreadElement" ? self : undefined,
        args,
        ctx,
        `${name}, run through ${isApplied ? "Reflect.apply" : `.${through}`},`,
      );
      return;
    }
    if (parent?.type === "NewExpression" && parent.callee === node) return;
    const typed = matches.some((match) => match.via === "class");
    add(node, { position: positionOf(node.property), what: `${name}, taken without a call,`, ops: NEVER_OPS, fix: CALL_FIX, untyped: !typed });
  };

  /**
   * A drop's name called or taken inside `with (object) { … }` (review round 4): a drop of the
   * object's, where one may be a TableUtils or a value the analyzer cannot type. Its table is the
   * call's argument, else the object's; a `with` around the one whose object it is may give another,
   * as for a record (`inWith`), and a drop taken there may run on any table.
   */
  const withDrop = (id: Extract<AnyNode, { type: "Identifier" }>, ctx: WalkContext, how: string, args: readonly AnyNode[] | undefined): void => {
    const entries = lookupBareMethod(id.name, (cls) => namesClass(ctx, cls)).filter(isTableDrop);
    if (entries.length === 0) return;
    // A word only the `drop*` row matches, in a script that never names TableUtils, is no drop (B-035).
    if (entries.every((entry) => entry.kind === "method" && entry.method.endsWith("*")) && !namesClass(ctx, "TableUtils")) return;
    const objects = withObjects.filter((object) =>
      ctx.valueOf(object).some((v) => (v.kind === "Class" && stripGlobal(v.name) === "TableUtils") || isUntyped(v)),
    );
    if (objects.length === 0) return;
    const site = { position: positionOf(id), what: how, ops: NEVER_OPS };
    const argValues = args ? argumentValues(args, ctx) : undefined;
    const open =
      !args ||
      objects.some((object) =>
        entries.some((entry) => runTables({ entry, via: "class", tables: [] } as EffectMatch, ctx.valueOf(object), argValues).includes(null)),
      );
    if (open) add(id, { ...site, untyped: true });
    else add(id, { ...site, untyped: false, reads: [], inWith: { object: objects[0]!, nested: withObjects.length > 1 } });
  };

  /** A name called inside `with (object) { … }`: a write method of the object. */
  const withWrite = (id: Extract<AnyNode, { type: "Identifier" }>, ctx: WalkContext, how = `${id.name}() inside with`, args?: readonly AnyNode[]): void => {
    if (id.name.startsWith("drop")) withDrop(id, ctx, how, args);
    if (!NEVER_DML_METHODS.has(id.name)) return;
    const typed = withObjects.some((object) => mayBeUnresolvedRecord(object, ctx));
    const untyped = withObjects.some((object) => ctx.valueOf(object).some((v) => v.kind === "Unknown"));
    const site = { position: positionOf(id), what: how, ops: neverMethodOps(id.name) };
    if (typed || untyped) add(id, { ...site, untyped: !typed });
    // On a record on a literal table, a `with` around the one whose object it is may give another.
    else if (withObjects.length > 0) add(id, { ...site, untyped: false, reads: [], inWith: { object: withObjects[0]!, nested: withObjects.length > 1 } });
  };

  /**
   * True when a call of `name` on `object` may run a function the script stored on a record (FIX-285): `object` may be a
   * record, and the script writes a member of that name, or one by a name the analyzer cannot read, of a value that may
   * be a record (invocations.ts `recordStores`), or the record's class does not list such a method (EXEC-UNMODELED's
   * `unlistedMethodOf`), which only such a function, or a method of unknown effect, can be.
   */
  const storedOn = (object: AnyNode, name: string, ctx: WalkContext): "stored" | "unlisted" | undefined => {
    const values = ctx.valueOf(object);
    if (!values.some((v) => v.kind === "GR" || v.kind === "GQ")) return undefined;
    const stores = recordStores(ctx);
    if (stores.any || stores.names.has(name)) return "stored";
    const unlisted = values.some(
      (v) =>
        (v.kind === "GR" && unlistedMethodOf(v.class, name)) ||
        (v.kind === "GQ" && ["GlideQuery", "Stream", "Optional"].every((cls) => unlistedMethodOf(cls, name))),
    );
    return unlisted ? "unlisted" : undefined;
  };

  /** A name called by itself inside `with` on a record, which may be a function the script stored on it (FIX-285). */
  const storedRunInWith = (id: Extract<AnyNode, { type: "Identifier" }>, ctx: WalkContext): void => {
    if (withObjects.length === 0 || NEVER_DML_METHODS.has(id.name) || ctx.scopes.resolve(id) || serverGlobal(id.name) !== undefined) return;
    for (const object of withObjects) {
      const how = storedOn(object, id.name, ctx);
      // A method its class does not list is of unknown effect: `EXEC-UNMODELED`'s, which no write tier adds to (review round 2).
      if (how) thisWrite(undefined, object, id, ctx, false, how === "stored");
    }
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    for (const argument of node.arguments) letGo(argument);
    const callee = unwrap(node.callee);
    // `Reflect.apply(f, gr, a)` runs `f` with `gr` as its receiver, as `f.call(gr, …a)` does (FIX-285).
    const reflected = mayBeReflectApply(callee, ctx);
    const applied = reflected ? argumentAt(node.arguments, 0) : undefined;
    if (applied && applied.type !== "SpreadElement" && runsAnother(unwrap(applied), ctx)) anotherRun(node.arguments.slice(1), callee, ctx);
    else if (reflected) runOn(applied, argumentAt(node.arguments, 1), callee, ctx);
    // An array method's callback runs with the `this` given after it, however the method is run (FIX-285).
    for (const run of thisArgRuns(node, ctx)) thisWrite(run.fn && unwrap(run.fn), run.on ?? "any", callee, ctx);
    // A getter or a function a writer of members puts on a value runs on it where its member is read or called (FIX-285).
    for (const target of memberWriterTargets(node, ctx)) thisWrite(undefined, target ?? "any", callee, ctx);
    if (callee.type === "Identifier") {
      callees.add(callee);
      withWrite(callee, ctx, undefined, node.arguments);
      storedRunInWith(callee, ctx);
      return;
    }
    if (callee.type !== "MemberExpression") return;
    const name = memberName(callee, ctx);
    // A function the script may have stored on a record under the name, or a method its class does not list, runs on it (FIX-285).
    const how = name !== undefined && !NEVER_DML_METHODS.has(name) ? storedOn(callee.object, name, ctx) : undefined;
    if (how) thisWrite(undefined, unwrap(callee.object), callee, ctx, false, how === "stored");
    if (name === undefined) {
      computedWrite(callee, ctx);
      computedDrop(callee, node.arguments, ctx);
      // A member by a name the analyzer cannot tell may be a function's `call`, `apply` or `bind` (FIX-285).
      if (ctx.valueOf(callee.object).some(isUntyped)) thisWrite(unwrap(callee.object), argumentAt(node.arguments, 0), callee, ctx);
      return;
    }
    if (THIS_METHODS.has(name) && !reflected) {
      const target = unwrap(callee.object);
      if (runsAnother(target, ctx)) anotherRun(node.arguments, callee, ctx);
      else thisWrite(target, argumentAt(node.arguments, 0), callee, ctx);
    }
    // A TableUtils drop: a write of every record of its table (FIX-154 review round 3).
    if (name.startsWith("drop")) dropWrite(callee, effectsAt(node, ctx), callee.object, node.arguments, ctx);
    if (!NEVER_DML_METHODS.has(name)) return;
    const matches = effectsAt(node, ctx);
    // The wrapper's helpers get the record as an argument. On another receiver which may be
    // `A4S` (`api.mustUpdate(gr)`), nothing says that the argument is what is written.
    const helper = matches.some((match) => match.entry.kind === "method" && match.entry.class === "A4S");
    const argument = node.arguments[0]?.type === "SpreadElement" ? undefined : node.arguments[0];
    memberWrite(callee, matches, helper ? undefined : ownerOf(callee.object, ctx) === "A4S" ? argument : callee.object, ctx, true);
  };

  /** A function, the argument `fn`, run with `receiver` as `this` (`Reflect.apply`). */
  const runOn = (fn: AnyNode | undefined, receiver: AnyNode | undefined, at: AnyNode, ctx: WalkContext): void => {
    if (fn) thisWrite(fn.type === "SpreadElement" ? undefined : unwrap(fn), receiver, at, ctx);
  };

  /**
   * A function method run by another (`Function.prototype.call.call(f, gr)`, `Reflect.apply(f.call, f, [gr])`,
   * `Reflect.apply.call(null, f, gr, a)`): any of its arguments, or an element of one written as an array,
   * may be the receiver of the function it runs in turn (FIX-285). A record among them is followed; else
   * one that may be any value counts as one.
   */
  const anotherRun = (args: readonly AnyNode[], at: AnyNode, ctx: WalkContext): void => {
    const values = receiversIn(args);
    // A record first, which the site where the function runs is tied to; then what each value holds.
    const records = values.filter((value) => value.type !== "SpreadElement" && isRecord(value, ctx));
    for (const value of [...records, ...values.filter((value) => !records.includes(value))]) thisWrite(undefined, value, at, ctx);
  };

  /** The fix of a function run on `node`, a value the analyzer cannot type: a variable of the global object's names its cause. */
  const escapedFix = (node: AnyNode, ctx: WalkContext): string => {
    const value = unwrap(node);
    if (value.type !== "Identifier") return ESCAPED_FIX;
    const binding = ctx.scopes.resolve(value);
    const global = !binding || binding.kind === "implicit" || (options.raw === true && binding.scope === ctx.scopes.program);
    return global && value.name !== "undefined" ? GLOBAL_ESCAPED_FIX : ESCAPED_FIX;
  };

  /**
   * True where `target` is a variable that only holds methods a record's class lists (`var read = gr.getValue`,
   * `var save = gr.insert`; invocations.ts `recordMethodsHeld`), none of which the script may have replaced
   * (`opsOfThisCall`), and that nothing the analyzer does not see may rebind: run on a record it is one of those
   * methods, a read (FIX-107's reading) or a write `taken` holds where the method is taken and FIX-106 reports
   * where it runs, so the write tier adds nothing there. Anything else may write the record.
   */
  const ownMethodsOnly = (target: AnyNode, ctx: WalkContext): boolean => {
    const members = recordMethodsHeld(target, ctx);
    if (!members || target.type !== "Identifier" || mayRebind(target.name, ctx)) return false;
    const binding = ctx.scopes.resolve(target);
    if (!binding || (options.raw === true && binding.scope === ctx.scopes.program)) return false;
    return members.every((member) => {
      const name = memberName(member, ctx);
      if (name === undefined) return false;
      const own = NEVER_DML_METHODS.has(name) ? neverMethodOps(name) : [];
      const ops = opsOfThisCall(member, ctx);
      return (
        ops.length === own.length &&
        ops.every((op) => own.includes(op)) &&
        ctx
          .valueOf(member.object)
          .every(
            (v) =>
              (v.kind === "GR" && !unlistedMethodOf(v.class, name)) ||
              (v.kind === "GQ" && !["GlideQuery", "Stream", "Optional"].every((cls) => unlistedMethodOf(cls, name))),
          )
      );
    });
  };

  /**
   * `f.call(gr)`, `f.apply(gr, a)`, `f.bind(gr)`, `Reflect.apply(f, gr, a)` and an array method's
   * `thisArg`: a function the analyzer does not see (`target`, undefined where it cannot tell), run with
   * a record as its receiver, may call any method of it. The record is followed as where the function
   * is called on it (FIX-285): to its literal tables, whose own rules are reported here with the write
   * tier, and WRITE-UNRESOLVED-TABLE where it may be on another table too; so is a record the receiver may
   * hold (invocations.ts `receiverHeld`, which fails closed). A receiver that may be any value may be any
   * record the script lets go where the walk does not follow it: a function's `call` run through another
   * (`Function.prototype.call.call(f, gr)`), an element, a member, a parameter, `this`, a function, what a
   * call or `new` makes. `target` undefined is a function the analyzer does not see; `record` "any" a value
   * it does not see. The script's own list's built-in (`rows.push.apply(rows, more)`) runs no other code:
   * only a record given itself counts there. `stored`: a function that may be such code is put on `record`
   * (review round 2, invocations.ts `storedFunctionTargets`), and runs with it as `this`; what a list or an
   * object of the script's holds besides it counts there as far as the script put it in, the rest being the
   * script-include limit's.
   */
  const thisWrite = (target: AnyNode | undefined, record: AnyNode | "any" | undefined, at: AnyNode, ctx: WalkContext, stored = false, tier = true): void => {
    if (!record) return;
    if (target) {
      // The walk sees the body of the script's own function, and `taken` a write method named here (one of a choice too).
      if (isScriptFunction(target, ctx.scopes)) return;
      const writeMethod = (fn: AnyNode): boolean => {
        const value = unwrap(fn);
        if (value.type === "ConditionalExpression") return writeMethod(value.consequent) && writeMethod(value.alternate);
        if (value.type === "LogicalExpression") return writeMethod(value.left) && writeMethod(value.right);
        return value.type === "MemberExpression" && NEVER_DML_METHODS.has(memberName(value, ctx) ?? "");
      };
      if (writeMethod(target)) return;
      // An ECMAScript built-in calls no method of the record, unless it runs another function.
      const owner = ownerOf(target, ctx);
      if (owner !== undefined && serverGlobal(stripGlobal(owner).split(".")[0]!)?.id === "ecmascript" && !runsAnother(target, ctx)) return;
    }
    const site = {
      position: positionOf(at.type === "MemberExpression" ? at.property : at),
      what: stored ? "A function put on the record" : "A function run with the record as this",
      ops: target ? opsOfThisCall(target, ctx) : NEVER_OPS,
      // A variable that only holds a record's own methods its class lists runs those methods (`ownMethodsOnly`).
      ...(tier && !(target && ownMethodsOnly(target, ctx)) ? { escape: true as const } : {}),
    };
    const raw = options.raw === true;
    const known = record !== "any" && record.type !== "SpreadElement" ? record : undefined;
    const spared = target !== undefined && isOwnBuiltIn(target, ctx.ancestors, ctx, raw, known);
    const untyped = (node: AnyNode): void =>
      add(node, {
        ...site,
        what: stored ? "A function put on a value the analyzer cannot type" : "A function run with a value the analyzer cannot type as this",
        untyped: true,
        escaped: true,
        fix: known ? escapedFix(known, ctx) : ESCAPED_FIX,
      });
    if (!known) {
      if (!spared) untyped(at);
      return;
    }
    if (isRecord(known, ctx)) add(at, { ...site, untyped: false, record: known });
    if (spared) return;
    const held = receiverHeld(known, ctx.ancestors, ctx, raw);
    const self = unwrap(known);
    for (const inside of held.records) if (inside !== self) add(inside, { ...site, untyped: false, record: inside });
    if (held.any && (!stored || mayBeRecordItself(known, ctx.ancestors, ctx, raw))) untyped(known);
  };

  /** A write method read without a call (see the module comment). */
  const taken = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (parent?.type === "CallExpression" && parent.callee === node) return;
    if (parent?.type === "TaggedTemplateExpression" && parent.tag === node) return;
    const name = memberName(node, ctx);
    if (name !== undefined && name.startsWith("drop")) {
      if (valueFlow(node, ctx.ancestors) !== undefined) dropTaken(node, ctx);
    }
    if (name === undefined || !NEVER_DML_METHODS.has(name)) return;
    const matches = memberEffects(node, undefined, ctx).filter((match) => match.entry.kind === "method" && match.entry.dml);
    if (matches.length === 0) {
      if (COMMON_NAMES.has(name) || valueFlow(node, ctx.ancestors) === undefined) return;
      add(node, {
        position: positionOf(node.property),
        what: `${name}, taken without a call,`,
        ops: neverMethodOps(name),
        untyped: true,
        reads: [node.object],
      });
      return;
    }
    if (parent?.type === "NewExpression" && parent.callee === node) {
      memberWrite(node, matches, node.object, ctx);
      return;
    }
    const flow = valueFlow(node, ctx.ancestors);
    if (flow === undefined) return;
    const site = { position: positionOf(node.property), what: `${name}, taken without a call,`, ops: opsOf(matches), fix: CALL_FIX };
    const isHelper = matches.some((match) => match.entry.kind === "method" && match.entry.class === "A4S");
    // `gr.update.call(other)`, `Reflect.apply(gr.update, other, [])`: the record is the one given there.
    const call = ctx.ancestors[ctx.ancestors.length - 2];
    const through = parent?.type === "MemberExpression" && parent.object === node ? staticPropertyName(parent) : undefined;
    const isThrough = through !== undefined && THIS_METHODS.has(through) && call?.type === "CallExpression" && call.callee === parent;
    const isApplied = parent?.type === "CallExpression" && parent.arguments[0] === node && isReflectApply(unwrap(parent.callee), ctx);
    if (!isHelper && (isThrough || isApplied)) {
      const record = isApplied ? parent.arguments[1] : (call as CallExpression).arguments[0];
      const known = record && record.type !== "SpreadElement" ? record : undefined;
      // `.call`, `.apply` and `Reflect.apply` run it here, on that record; a bound one runs elsewhere.
      const seen = known && (isApplied || through !== "bind") ? { seen: tablesHere(known, ctx) } : {};
      // A method bound to a record has no `seen`: the write rules report its insert into the system log where it is
      // taken from a record of that log, and where the bound function is called in place (B-947).
      const outer = ctx.ancestors[ctx.ancestors.length - 3];
      const inPlace = through === "bind" && outer?.type === "CallExpression" && outer.callee === call;
      const direct = through === "bind" && logTable([...tablesHere(node.object, ctx), ...(known && inPlace ? tablesHere(known, ctx) : [])]) !== undefined;
      const inserts = known && !direct ? insertsOf(matches) : {};
      add(node, { ...site, ...(known ? { record: known } : {}), ...inserts, ...seen, untyped: !known || !mayBeUnresolvedRecord(known, ctx) });
      return;
    }
    const typed = isHelper || matches.some((match) => match.via === "class");
    if (typed || flow === "function" || !COMMON_NAMES.has(name)) {
      add(node, { ...site, untyped: !typed });
      return;
    }
    const heldIn = heldBy(node, ctx);
    if (heldIn === "called") add(node, { ...site, untyped: true });
    else if (heldIn.length > 0) add(node, { ...site, untyped: true, heldIn });
  };

  /** The variables a value is written to, through what passes it on (`f = u = c || x.update`); "called" when the whole is called in place. */
  const heldBy = (node: AnyNode, ctx: WalkContext): readonly Binding[] | "called" => {
    const out: Binding[] = [];
    let child = node;
    for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
      const parent = ctx.ancestors[i]!;
      let into: AnyNode | undefined;
      if (parent.type === "VariableDeclarator" && parent.init === child) into = parent.id;
      else if ((parent.type === "AssignmentExpression" || parent.type === "AssignmentPattern") && parent.right === child) into = parent.left;
      else if ((parent.type === "CallExpression" && parent.callee === child) || (parent.type === "TaggedTemplateExpression" && parent.tag === child))
        return "called";
      else if (parent.type === "SequenceExpression" && parent.expressions[parent.expressions.length - 1] !== child) break;
      else if (parent.type === "ConditionalExpression" && parent.test === child) break;
      else if (!["LogicalExpression", "ChainExpression", "ConditionalExpression", "SequenceExpression"].includes(parent.type)) break;
      const binding = into?.type === "Identifier" ? ctx.binding(into) : undefined;
      if (binding) out.push(binding);
      if (into && parent.type !== "AssignmentExpression") break;
      child = parent;
    }
    return out;
  };

  /** The variable a value itself is written to (`var f = …`, `f = …`), if any. */
  const storedInto = (node: AnyNode, ctx: WalkContext): Binding | undefined => {
    const parent = ctx.parent;
    if (parent?.type === "VariableDeclarator" && parent.init === node && parent.id.type === "Identifier") return ctx.binding(parent.id);
    if (parent?.type === "AssignmentExpression" && parent.right === node && parent.left.type === "Identifier") return ctx.binding(parent.left);
    return undefined;
  };

  /** `var { deleteRecord: d } = gr`: a write method taken by destructuring. */
  const destructured = (node: ObjectPattern, ctx: WalkContext): void => {
    const parent = ctx.parent;
    const source =
      parent?.type === "VariableDeclarator" && parent.id === node
        ? parent.init
        : parent?.type === "AssignmentExpression" && parent.left === node
          ? parent.right
          : undefined;
    const values = source ? ctx.valueOf(source) : undefined;
    if (values?.every((v) => v.kind === "Plain" || v.kind === "Str" || v.kind === "Element")) return;
    const typed = values?.some((v) => v.kind === "GR" || v.kind === "GQ") === true;
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      const key = property.computed
        ? ctx.values.stringOf(property.key)
        : property.key.type === "Identifier"
          ? property.key.name
          : property.key.type === "Literal"
            ? String(property.key.value)
            : undefined;
      if (key === undefined && typed && property.computed) {
        add(property, {
          position: positionOf(property),
          what: "A method named at run time, taken by destructuring,",
          ops: opsOfNames(ctx.valueOf(property.key)),
          fix: CALL_FIX,
          untyped: false,
        });
      }
      // A drop taken by destructuring may run on any table, as one taken without a call (review round 4);
      // a word only the `drop*` row matches, in a script that never names TableUtils, is no drop (B-035).
      if (key !== undefined && key.startsWith("drop")) {
        const entries = lookupBareMethod(key, (cls) => namesClass(ctx, cls)).filter(isTableDrop);
        const utils = values?.some((v) => v.kind === "Class" && stripGlobal(v.name) === "TableUtils") === true;
        const exempt = entries.every((entry) => entry.kind === "method" && entry.method.endsWith("*")) && !namesClass(ctx, "TableUtils");
        if (entries.length > 0 && (utils || !exempt))
          add(property, { position: positionOf(property), what: `${key}, taken by destructuring,`, ops: NEVER_OPS, fix: CALL_FIX, untyped: !utils });
      }
      if (key === undefined || !NEVER_DML_METHODS.has(key)) continue;
      const site = { position: positionOf(property), what: `${key}, taken by destructuring,`, ops: neverMethodOps(key), fix: CALL_FIX, untyped: !typed };
      const target = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
      const heldIn = target.type === "Identifier" ? ctx.binding(target) : undefined;
      if (typed || !COMMON_NAMES.has(key)) add(property, site);
      else if (heldIn) add(property, { ...site, heldIn: [heldIn] });
    }
  };

  /** `new GlideMultipleDelete(t)`; a GlideMultiple* global used in another way has no table at all. */
  const globalWrite = (node: AnyNode, ctx: WalkContext): void => {
    const called = ctx.key === "callee" || ctx.key === "tag";
    if (node.type === "Identifier" && called) callees.add(node);
    for (const match of effectsAt(node, ctx)) {
      if (match.via !== "global" || match.entry.kind !== "global" || match.entry.tableArg === undefined) continue;
      const site = { position: positionOf(node), what: match.entry.name, ops: neverGlobalOps(match.entry.name), untyped: false };
      if (!match.tables.includes(null)) {
        const table = ctx.parent?.type === "NewExpression" || ctx.parent?.type === "CallExpression" ? ctx.parent.arguments[match.entry.tableArg] : undefined;
        add(node, { ...site, reads: table ? [node, table] : [node] });
        continue;
      }
      if (called) {
        const table = ctx.parent?.type === "NewExpression" || ctx.parent?.type === "CallExpression" ? ctx.parent.arguments[match.entry.tableArg] : undefined;
        add(node, { ...site, ...(table && table.type !== "SpreadElement" ? { origin: { node: table, kind: "table" } } : {}) });
      } else if (valueFlow(node, ctx.ancestors) !== undefined) {
        const aliasOf = storedInto(node, ctx);
        add(node, { ...site, ...(aliasOf ? { aliasOf } : {}) });
      }
    }
  };

  /** A tag is called with the template's parts, so it counts as a call. */
  const visitTagged = (node: TaggedTemplateExpression, ctx: WalkContext): void => {
    for (const expression of node.quasi.expressions) letGo(expression);
    const tag = unwrap(node.tag);
    if (tag.type === "MemberExpression") {
      if (memberName(tag, ctx) === undefined) computedWrite(tag, ctx);
      else {
        const matches = memberEffects(tag, undefined, ctx);
        // A drop as a tag gets the template's strings as its table, which the analyzer does not read (FIX-154 review round 3).
        if (memberName(tag, ctx)!.startsWith("drop")) dropWrite(tag, matches, tag.object, undefined, ctx);
        const helper = matches.some((match) => match.entry.kind === "method" && match.entry.class === "A4S");
        memberWrite(tag, matches, helper ? undefined : tag.object, ctx, true);
      }
    }
    if (tag.type === "Identifier") withWrite(tag, ctx);
  };

  const visitIdentifier = (node: Extract<AnyNode, { type: "Identifier" }>, ctx: WalkContext): void => {
    globalWrite(node, ctx);
    if (node.name === "arguments" && !ctx.binding(node)) {
      // An arrow function has no `arguments` of its own: it is the enclosing function's.
      const owner = [...ctx.ancestors].reverse().find((a) => a.type === "FunctionDeclaration" || a.type === "FunctionExpression");
      if (owner) readsArguments.add(owner);
    }
    // `with (gr) { var f = deleteRecord; }`: the name of a write method, taken.
    if (
      withObjects.length > 0 &&
      ctx.key !== "callee" &&
      ctx.key !== "tag" &&
      (NEVER_DML_METHODS.has(node.name) || node.name.startsWith("drop")) &&
      ctx.parent?.type !== "MemberExpression"
    ) {
      if (valueFlow(node, ctx.ancestors) !== undefined) withWrite(node, ctx, `${node.name}, taken inside with,`);
    }
  };

  // -------------------------------------------------------------------------------------
  // After the walk: where a record comes from

  const known = new Map<Binding, RecordTables | undefined>();

  /** The literal tables of the records among an expression's values, which the table rules see where it is written. */
  const tablesHere = (node: AnyNode, ctx: Pick<FinishContext, "valueOf">): Set<string> =>
    new Set(ctx.valueOf(unwrap(node)).flatMap((value) => ((value.kind === "GR" || value.kind === "GQ") && value.table !== null ? [value.table] : [])));

  /** The tables among `tablesHere` that only a record of the helper beside the unknown value gives there, and how, the surer way where both do. */
  const besideHere = (node: AnyNode, ctx: Pick<FinishContext, "valueOf">): ReadonlyMap<string, Beside> | undefined => {
    const values = ctx.valueOf(unwrap(node));
    if (!values.some((value) => isTaken(value) || isDoubted(value))) return undefined;
    const beside = new Map<string, Beside>();
    const sure = new Set<string>();
    for (const value of values) {
      if ((value.kind !== "GR" && value.kind !== "GQ") || value.table === null) continue;
      const how = isTaken(value) ? TAKEN_TABLE : isDoubted(value) ? DOUBTED_TABLE : undefined;
      if (how === undefined) sure.add(value.table);
      else beside.set(value.table, Math.min(how, beside.get(value.table) ?? how) as Beside);
    }
    for (const table of sure) beside.delete(table);
    return beside.size > 0 ? beside : undefined;
  };

  /**
   * The literal tables a record may be on, and whether it may be another value too (`open`): a
   * record beside a value the analyzer cannot type, one read from a name that may stand for another
   * value, one a parameter gets beside such a value. Undefined when no table is known.
   */
  const recordTables = (expr: AnyNode, ctx: FinishContext, steps: number): RecordTables | undefined => {
    const node = unwrap(expr);
    // `this.gr = …` may write the variable the record is read from (B-036), and so may code the
    // analyzer does not see for an undeclared alias of A4S (FIX-140).
    const global = globals.mayChange(node, ctx);
    const tables = tablesHere(node, ctx);
    if (ctx.valueOf(node).every((value) => (value.kind === "GR" || value.kind === "GQ") && value.table !== null)) return { tables, open: global, global };
    const beside = besideHere(node, ctx);
    const followed = node.type === "Identifier" && steps < MAX_RECORD_STEPS ? bindingTables(node, ctx, steps) : undefined;
    // A record beside a value of no known type keeps its tables' rules; the write stays unresolved too.
    if (!followed) return tables.size > 0 ? { tables, ...(beside ? { beside } : {}), open: true, global } : undefined;
    const all = tables.size > 0 ? new Set([...followed.tables, ...tables]) : followed.tables;
    // Only beside the unknown value where neither side gives it otherwise, the surer way of the two.
    const merged = new Map<string, Beside>();
    if (beside || followed.beside)
      for (const table of all) {
        const here = tables.has(table) ? (beside?.get(table) ?? 0) : Infinity;
        const there = followed.tables.has(table) ? (followed.beside?.get(table) ?? 0) : Infinity;
        const how = Math.min(here, there);
        if (how > 0) merged.set(table, how as Beside);
      }
    return {
      tables: all,
      ...(merged.size > 0 ? { beside: merged } : {}),
      open: followed.open || global,
      global: followed.global || global,
    };
  };

  /** The tables of the one write of a variable, or of what the calls give a parameter. */
  const bindingTables = (node: Identifier, ctx: FinishContext, steps: number): RecordTables | undefined => {
    const binding = ctx.scopes.resolve(node);
    if (!binding || binding.definitions.length !== 1) return undefined;
    if (known.has(binding)) return known.get(binding);
    // A parameter that reaches itself (recursion) is not resolved.
    known.set(binding, undefined);
    const definition = binding.definitions[0]!;
    let answer: RecordTables | undefined;
    if (definition.kind === "param") answer = parameterTables(definition.node, definition.target, ctx, steps + 1);
    else if ((definition.kind === "init" || definition.kind === "assign") && definition.value) answer = recordTables(definition.value, ctx, steps + 1);
    known.set(binding, answer);
    return answer;
  };

  /**
   * The tables of the arguments the calls give a parameter. A call that gives anything else, one
   * whose arguments are not the parameters in place (`.call`, `.apply`, `forEach`, a spread), one
   * nobody sees through the global object, `arguments` read in the function, and a way into it the
   * analyzer does not see, leave it open; undefined when no call gives a table, or past MAX_RECORD_TABLES.
   * The tables only a record of the helper beside the unknown value gives count apart: they are kept
   * while they fit, an alias's or a tag's in doubt before a taken form's, the unknown value beside such
   * a record standing for the rest (values.ts `shed`, FIX-142, FIX-197).
   */
  const parameterTables = (fn: AnyNode, target: AnyNode, ctx: FinishContext, steps: number): RecordTables | undefined => {
    if (!isFunction(fn)) return undefined;
    // A default value, a pattern and a rest parameter are not plain parameters.
    const index = fn.params.findIndex((param) => param === target);
    if (index < 0) return undefined;
    const every = entered.entries(fn, ctx);
    const tables = new Set<string>();
    const pools: Record<Beside, Set<string>> = { [DOUBTED_TABLE]: new Set(), [TAKEN_TABLE]: new Set() };
    let open = every === undefined || readsArguments.has(fn);
    let global = false;
    for (const { call, iterated } of every ?? entered.seenEntries(fn, ctx)) {
      const callee = unwrap(call.callee);
      // `global.close(gr)`, where the function's name is never declared, is a call nobody sees.
      const name = callee.type === "Identifier" ? ctx.scopes.resolve(callee) : undefined;
      if (name && globals.mayBeReached(name, ctx)) open = true;
      const inPlace = !iterated && callee.type !== "MemberExpression" && firstSpread(call) > index;
      const argument = inPlace ? call.arguments[index] : undefined;
      const given = argument && recordTables(argument, ctx, steps);
      if (!given) {
        open = true;
        continue;
      }
      for (const table of given.tables) {
        const how = given.beside?.get(table);
        if (how === undefined) tables.add(table);
        else if (pools[how].size < MAX_RECORD_TABLES) pools[how].add(table);
        else open = true;
      }
      if (tables.size > MAX_RECORD_TABLES) return undefined;
      open ||= given.open;
      global ||= given.global;
    }
    const beside = new Map<string, Beside>();
    for (const how of [DOUBTED_TABLE, TAKEN_TABLE] as const)
      for (const table of pools[how]) {
        if (tables.has(table)) continue;
        if (tables.size < MAX_RECORD_TABLES) {
          tables.add(table);
          beside.set(table, how);
        } else open = true;
      }
    return open && tables.size === 0 ? undefined : { tables, ...(beside.size > 0 ? { beside } : {}), open, global };
  };

  const spreads = new Map<CallExpression, number>();
  /** The index of a call's first spread argument; past the arguments when it has none. */
  const firstSpread = (call: CallExpression): number => {
    let at = spreads.get(call);
    if (at === undefined) {
      const found = call.arguments.findIndex((argument) => argument.type === "SpreadElement");
      spreads.set(call, (at = found < 0 ? call.arguments.length : found));
    }
    return at;
  };

  /** True when a name a value was read from may stand for another one: in a script with a `with`, or written through the global object. */
  const isMisread = (site: Site, ctx: FinishContext): boolean => {
    if (site.inWith) return site.inWith.nested || globals.mayChange(site.inWith.object, ctx) || isFromWith(site.inWith.object, ctx);
    return hasWith || site.reads!.some((node) => globals.mayChange(node, ctx));
  };

  const fromWith = new Map<AnyNode | Binding, boolean>();
  /** True when a variable the value is read from is written inside a `with`. */
  const isFromWith = (node: AnyNode, ctx: FinishContext): boolean => {
    const known = fromWith.get(node);
    if (known !== undefined) return known;
    const binding = node.type === "Identifier" ? ctx.scopes.resolve(node) : undefined;
    let answer = valueParts(node).some((part) => isFromWith(part, ctx));
    if (binding && !fromWith.has(binding)) {
      fromWith.set(binding, false);
      answer = binding.definitions.some((d) => writtenInWith.has(d.node) || (d.value !== undefined && isFromWith(d.value, ctx)));
      fromWith.set(binding, answer);
    } else if (binding) answer = fromWith.get(binding)!;
    fromWith.set(node, answer);
    return answer;
  };

  // -------------------------------------------------------------------------------------
  // After the walk: a table the run's parameters name (FIX-159; OD-75 E15-Q6)

  /** The `--file` names; none with `--raw`, which posts no `A4S.params`. */
  const fileNames: ReadonlySet<string> = new Set(options.raw ? [] : Object.keys(options.files ?? {}));
  /** A `--file` whose text may be a query's script value: code the platform may run from it may replace `trim` (review round 2). */
  const filesHoldScript = Object.values(options.files ?? {}).some(holdsQueryScript);
  /**
   * `A4S.params.<name>` of a `--file`, optionally with `.trim()`; `plain`: or a plain variable whose
   * every assignment is that. "trim" where `.trim()` is on the way, which a rule of code from a string
   * in the script undoes after the walk ({@link holdTrimmed}); false for anything else.
   */
  const parameterTable = (expr: AnyNode, ctx: FinishContext, plain: boolean): Naming => {
    let node = unwrap(expr);
    let trimmed = false;
    if (node.type === "CallExpression") {
      const callee = unwrap(node.callee);
      // `.trim()` only where it is the platform's own (params-trust.ts).
      if (node.arguments.length > 0 || callee.type !== "MemberExpression" || staticPropertyName(callee) !== "trim" || !paramsTrust(ctx).trim || filesHoldScript)
        return false;
      node = unwrap(callee.object);
      trimmed = true;
    }
    if (globals.mayChange(node, ctx)) return false;
    if (node.type === "MemberExpression") {
      const name = staticPropertyName(node);
      return name !== undefined && fileNames.has(name) && globalName(unwrap(node.object), ctx.scopes) === "A4S.params" ? (trimmed ? "trim" : "plain") : false;
    }
    if (!plain || node.type !== "Identifier") return false;
    const binding = plainBinding(node, ctx);
    if (!binding) return false;
    let answer: Naming = trimmed ? "trim" : "plain";
    for (const d of binding.definitions) if (!(answer = joined(answer, parameterTable(d.value!, ctx, false)))) return false;
    return answer;
  };

  /** The binding of a declared variable written only by `=`, each time with a value: one the analyzer follows (FIX-159). */
  const plainBinding = (id: AnyNode, ctx: FinishContext): Binding | undefined => {
    const binding = id.type === "Identifier" ? ctx.scopes.resolve(id) : undefined;
    if (!binding || !["var", "let", "const"].includes(binding.kind) || binding.definitions.length === 0) return undefined;
    return binding.definitions.every((d) => (d.kind === "init" || (d.kind === "assign" && d.operator === "=")) && d.value !== undefined) ? binding : undefined;
  };

  const parameterRecords = new Map<Binding, Naming>();
  /**
   * True when a record is created on a table the run's parameters name (`new GlideRecord(t)`,
   * `GlideRecordSecure`, `GlideQuery`, `GlideQuery.parse(t, q)`, `A4S.table(t)`), directly, through a
   * GlideQuery's steps or through plain variables whose every assignment is one (at most
   * MAX_RECORD_STEPS). Nothing else: a parameter, a function's value, a branch, a container. "trim"
   * where a table on the way is named through `.trim()` ({@link parameterTable}).
   */
  const parameterRecord = (expr: AnyNode, ctx: FinishContext, steps: number): Naming => {
    const node = unwrap(expr);
    if (globals.mayChange(node, ctx)) return false;
    // The value model types it a record, none from a tag or an alias of the helper (values.ts `mayBeOther`).
    if (!ctx.valueOf(node).every((v) => (v.kind === "GR" || v.kind === "GQ") && v.table === null && !mayBeOther(v))) return false;
    if (node.type === "NewExpression") {
      const table = node.arguments[0];
      return table !== undefined && table.type !== "SpreadElement" ? parameterTable(table, ctx, true) : false;
    }
    if (node.type === "CallExpression") {
      const callee = unwrap(node.callee);
      if (callee.type !== "MemberExpression") return false;
      const method = staticPropertyName(callee);
      const owner = globalName(unwrap(callee.object), ctx.scopes) ?? aliasedGlobalName(unwrap(callee.object), ctx.scopes);
      const table = node.arguments[0];
      if ((owner === "A4S" && method === "table") || ((owner === "GlideQuery" || owner === "global.GlideQuery") && method === "parse")) {
        return table !== undefined && table.type !== "SpreadElement" ? parameterTable(table, ctx, true) : false;
      }
      // A query's step gives the query on.
      return steps < MAX_RECORD_STEPS && ctx.valueOf(callee.object).every((v) => v.kind === "GQ") ? parameterRecord(callee.object, ctx, steps + 1) : false;
    }
    if (node.type !== "Identifier" || steps >= MAX_RECORD_STEPS) return false;
    const binding = plainBinding(node, ctx);
    if (!binding) return false;
    const known = parameterRecords.get(binding);
    if (known !== undefined) return known;
    // A variable that reaches itself is not followed.
    parameterRecords.set(binding, false);
    let answer: Naming = "plain";
    for (const d of binding.definitions) if (!(answer = joined(answer, parameterRecord(d.value!, ctx, steps + 1)))) break;
    parameterRecords.set(binding, answer);
    return answer;
  };

  /** True when a write's record is a parameter of the script's own function (`r`, `rs[0]`), which the analyzer follows only through a plain call. */
  const handedRecord = (record: AnyNode, ctx: FinishContext): boolean => {
    let at = unwrap(record);
    while (at.type === "MemberExpression") at = unwrap(at.object);
    return at.type === "Identifier" && ctx.scopes.resolve(at)?.kind === "param";
  };

  /** How the run's parameters name the table of a write that is not resolved: only where they do does its allow send it. */
  const namedByParameters = (site: Site, ctx: FinishContext): Naming => {
    if (fileNames.size === 0 || hasWith || site.reads || site.inWith) return false;
    const origin = site.record ? { node: site.record, kind: "record" as const } : site.origin;
    // `A4S.params.<name>` must be the file's text wherever the script reads it (params-trust.ts), and
    // no `javascript:` value's script may have written trusted code before (FIX-156).
    if (!origin || !paramsTrust(ctx).params || options.trust?.().params === false) return false;
    return origin.kind === "record"
      ? parameterRecord(origin.node, ctx, 0)
      : origin.kind === "tableutils"
        ? parameterTableUtils(origin.node, ctx, 0)
        : parameterTable(origin.node, ctx, true);
  };

  const parameterUtils = new Map<Binding, Naming>();
  /**
   * True when a TableUtils is made on a table the run's parameters name (`new TableUtils(t)`),
   * directly or through plain variables whose every assignment is one (at most MAX_RECORD_STEPS):
   * the table a drop without a table argument drops (FIX-154 review round 3).
   */
  const parameterTableUtils = (expr: AnyNode, ctx: FinishContext, steps: number): Naming => {
    const node = unwrap(expr);
    if (globals.mayChange(node, ctx)) return false;
    if (!ctx.valueOf(node).every((v) => v.kind === "Class" && stripGlobal(v.name) === "TableUtils" && !mayBeOther(v))) return false;
    if (node.type === "NewExpression") {
      const table = node.arguments[0];
      return table !== undefined && table.type !== "SpreadElement" ? parameterTable(table, ctx, true) : false;
    }
    if (node.type !== "Identifier" || steps >= MAX_RECORD_STEPS) return false;
    const binding = plainBinding(node, ctx);
    if (!binding) return false;
    const known = parameterUtils.get(binding);
    if (known !== undefined) return known;
    parameterUtils.set(binding, false);
    let answer: Naming = "plain";
    for (const d of binding.definitions) if (!(answer = joined(answer, parameterTableUtils(d.value!, ctx, steps + 1)))) break;
    parameterUtils.set(binding, answer);
    return answer;
  };

  const rulesOfTable = new Map<string, ReadonlyMap<string, TableEntry>>();
  const rulesOfSet = new Map<ReadonlySet<string>, TableRules>();
  const firstOfSet = new Map<TableRules, TableRules>();
  /** The first entry of each rule. */
  const firstOfRules = (rules: TableRules): TableRules => {
    let first = firstOfSet.get(rules);
    if (!first) firstOfSet.set(rules, (first = [...new Map([...rules].reverse().map((r) => [r.rule, r])).values()].reverse()));
    return first;
  };
  /** The tier-X rules of a record's tables, one for each table that has it: at most MAX_RECORD_TABLES tables. */
  const rulesOf = (tables: ReadonlySet<string>): TableRules => {
    const known = rulesOfSet.get(tables);
    if (known) return known;
    const out: Array<{ rule: string; table: string; entry: TableEntry }> = [];
    for (const table of tables) {
      let rules = rulesOfTable.get(table);
      if (!rules) {
        const byRule = new Map<string, TableEntry>();
        for (const entry of tableEffects(table)) for (const rule of entry.rules) if (TIER_X.has(rule) && !byRule.has(rule)) byRule.set(rule, entry);
        rulesOfTable.set(table, (rules = byRule));
      }
      for (const [rule, entry] of rules) out.push({ rule, table, entry });
    }
    rulesOfSet.set(tables, out);
    return out;
  };

  /** `held`: no flag unlocks the finding (FIX-159); `trimmed`: unless the walk finds code from a string ({@link holdTrimmed}). */
  const report = (ctx: FinishContext, rule: string, site: Site, message: string, more: Partial<PolicyFinding> = {}, held = false, trimmed = false): void => {
    const { line, column } = site.position;
    const finding = {
      rule,
      action: "block",
      resolve: held ? "none" : "approve",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message,
      ...(held ? {} : { unlock: `--allow ${rule}${more.table === undefined ? "" : `:${more.table}`}` }),
      ...more,
    } as PolicyFinding;
    if (trimmed) TRIMMED.add(finding);
    ctx.report(finding);
  };

  const onlyCalledMemo = new Map<Binding, boolean>();
  /** True when each use of a variable that holds a GlideMultiple* global is a call, which has its own table. */
  const onlyCalled = (binding: Binding, ctx: FinishContext): boolean => {
    const known = onlyCalledMemo.get(binding);
    if (known !== undefined) return known;
    const written = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((definition) => definition.target)]);
    const answer = binding.references.every((id) => written.has(id) || (callees.has(id) && aliasedGlobalName(id, ctx.scopes) !== undefined));
    onlyCalledMemo.set(binding, answer);
    return answer;
  };

  const write: WalkRule = {
    name: "unresolved-table",
    enter: {
      CallExpression: visitCall,
      TaggedTemplateExpression: visitTagged,
      Identifier: visitIdentifier,
      MemberExpression(node, ctx) {
        globalWrite(node, ctx);
        taken(node, ctx);
      },
      ObjectPattern: destructured,
      NewExpression(node: NewExpression) {
        for (const argument of node.arguments) letGo(argument);
        const callee = unwrap(node.callee);
        if (callee.type === "Identifier") callees.add(callee);
      },
      VariableDeclarator(node) {
        if (withObjects.length > 0) writtenInWith.add(node);
      },
      AssignmentExpression(node, ctx) {
        if (withObjects.length > 0) writtenInWith.add(node);
        if (node.left.type === "MemberExpression") letGo(node.right);
        // A function that may be code the analyzer does not see, put on a value, runs with it as `this` (review round 2).
        for (const target of storedFunctionTargets(node, ctx, options.raw === true)) thisWrite(undefined, unwrap(target), node.left, ctx, true);
      },
      ForOfStatement(node, ctx) {
        for (const target of storedFunctionTargets(node, ctx, options.raw === true)) thisWrite(undefined, unwrap(target), node.left, ctx, true);
      },
      AssignmentPattern(node) {
        letGo(node.right);
      },
      ArrayExpression(node) {
        for (const element of node.elements) letGo(element);
      },
      ObjectExpression(node, ctx) {
        for (const property of node.properties) letGo(property.type === "SpreadElement" ? property.argument : property.value);
        for (const target of storedFunctionTargets(node, ctx, options.raw === true)) thisWrite(undefined, target, node, ctx, true);
      },
      ReturnStatement(node) {
        letGo(node.argument);
      },
      ArrowFunctionExpression(node) {
        if (node.expression) letGo(node.body);
      },
      ThrowStatement(node) {
        letGo(node.argument);
      },
      YieldExpression(node) {
        letGo(node.argument);
      },
      WithStatement(node) {
        hasWith = true;
        withObjects.push(node.object);
      },
    },
    leave: {
      WithStatement() {
        withObjects.pop();
      },
    },
    finish(ctx) {
      // FIX-285 review round 3: a record code the analyzer does not see may write (record-escapes.ts) is written by any method:
      // on a table the run's parameters do not name, held whatever the allow (FIX-159), and where that code may run with
      // it as `this`, on its literal tables the write tier; a plain hand-off counts as the lead's call of 09:55,
      // 2026-12-18 says.
      for (const escape of recordEscapes({ scopes: ctx.scopes, values: ctx.values, program: ctx.program }, options.raw === true)) {
        const tables = escape.values.map((v) => ("table" in v ? (v.table ?? null) : null));
        const unnamed = tables.includes(null) && escapeCounts(escape.kind, "unnamed");
        const literal = tables.some((t) => t !== null) && escapeCounts(escape.kind, "literal");
        if (!unnamed && !literal) continue;
        const name = escape.at.type === "Identifier" ? escape.at.name : escape.at.type === "ThisExpression" ? "this" : "A record";
        add(escape.site ?? escape.at, {
          position: positionOf(escape.at),
          what: `${name}, ${escape.how} (code the analyzer does not see may write it by any method),`,
          ops: NEVER_OPS,
          record: escape.record,
          untyped: false,
          fix: ESCAPE_FIX,
          ...(escape.kind === "run" ? { escape: true as const } : {}),
        });
      }
      // Does the script let a record go where the walk does not follow it, or bind a record class's name so that
      // no record it makes is typed? Asked once, where needed (FIX-285).
      let recordLetGo: boolean | undefined;
      const letsGo = (): boolean =>
        (recordLetGo ??= bindsRecordClass(ctx.scopes) || escaped.some((node) => ctx.valueOf(node).some((v) => v.kind === "GR" || v.kind === "GQ")));
      // Every rule and table is reported at least once; past the bound, not again at each further write (B-260).
      const reportedPairs = new Set<string>();
      const allReported = new Set<TableRules>();
      let tableReports = 0;
      /** Reports a write; true where it reports WRITE-UNRESOLVED-TABLE as a run on a value the analyzer cannot type would: held, or in a frame. */
      const judge = (site: Site): boolean => {
        if (site.escaped && !letsGo()) return false;
        if (site.heldIn?.every((binding) => ctx.facts(binding, CALLED_FACT).length === 0)) return false;
        if (site.aliasOf && onlyCalled(site.aliasOf, ctx)) return false;
        if (site.reads && !isMisread(site, ctx)) return false;
        let held = false;
        // Inside `with`, any name may be a member of the object: the tables the record is followed to stand beside any other.
        const found = site.record ? recordTables(site.record, ctx, 0) : undefined;
        if (!found || found.open || hasWith) {
          const fix =
            site.reads || (site.record && hasWith) || found?.global
              ? hasWith
                ? WITH_FIX
                : GLOBAL_FIX
              : (site.fix ?? (site.record && handedRecord(site.record, ctx) ? HANDED_FIX : FIX));
          // Outside a frame only a write on a table the run's parameters name waits for the allow (FIX-159):
          // any other holds, a record in doubt too (FIX-140), and `next` names its fixes (verdict.ts), its own fix unchanged.
          const naming = options.frame ? false : namedByParameters(site, ctx);
          report(
            ctx,
            UNRESOLVED_TABLE_RULE,
            site,
            unresolvedTableMessage(site.what, site.ops),
            {
              fix: options.frame ? NEVER_FIX : fix,
              ...(site.untyped ? { confidence: "medium" } : {}),
            },
            !options.frame && naming === false,
            naming === "trim",
          );
          held = options.frame === true || naming === false;
        }
        if (!found) return held;
        // A record given to code the analyzer does not see is written by any method: on its literal tables the write tier applies (review round 2).
        if (site.escape && site.ops.length > 0 && found.tables.size > 0) {
          report(ctx, "WRITE-DML", site, `${site.what} may write it by any method, as a call of each would.`, { unlock: "--write" });
        }
        // The table rules see the tables written here (`seen`), and no other: the others' findings come from here.
        const seen = site.seen;
        const tables = seen?.size ? new Set([...found.tables].filter((table) => !seen.has(table))) : found.tables;
        const named = new Set<string>();
        const rules = rulesOf(tables);
        // Past the bound, tables that are all reported give no more than each rule's first: the cost stays bounded too.
        const firstOnly = tableReports >= MAX_TABLE_REPORTS && allReported.has(rules);
        for (const { rule, table, entry } of firstOnly ? firstOfRules(rules) : rules) {
          const pair = `${rule}:${table}`;
          if (named.has(rule)) {
            if (tableReports >= MAX_TABLE_REPORTS && reportedPairs.has(pair)) continue;
            tableReports++;
          }
          named.add(rule);
          reportedPairs.add(pair);
          report(ctx, rule, site, tableMessage(site.what, table, entry), { table });
        }
        allReported.add(rules);
        // As the write rules report an insert into the system log where they see its table (write.ts, B-947).
        const log = site.inserts !== undefined && logTable(seen ?? []) === undefined ? logTable(found.tables) : undefined;
        if (log !== undefined) {
          const { rule, message, fix } = logInsert(`${site.what} ${site.inserts} in ${log}.`);
          report(ctx, rule, site, message, { fix, unlock: "--write" });
        }
        return held;
      };
      // A run on a value the analyzer cannot type counts where the other write at its offset holds no less.
      for (const { site, escaped: run } of sites.values()) {
        const held = site !== undefined && judge(site);
        if (run && !held) judge(run);
      }
    },
  };

  return [entered.rule, globals.rule, write];
}

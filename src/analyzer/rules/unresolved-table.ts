// WRITE-UNRESOLVED-TABLE (B-036; OD-53 I4-Q13): a record write whose table the analyzer cannot
// resolve to a literal. Pure: no I/O.
//
// Tier X, never suppressible: outside a story frame only the user's `--allow
// WRITE-UNRESOLVED-TABLE` unlocks it, inside one it is a row of the never list (scope `frame`).
// The finding comes beside the tier-W one of the same write (WRITE-DML, WRITE-BULK, write.ts),
// one per write. A write is:
//   - a call of a record-write method (`gr.update()`, `gr['update']()`, as the tag of a template,
//     after `new`, by its bare name inside `with (record)`), `A4S.mustInsert(gr)` and
//     `mustUpdate`, and a GlideMultipleUpdate or GlideMultipleDelete on its table argument;
//   - a method named at run time (`gr[m]()`) and a function run with the record as `this`
//     (`f.call(gr)`), on a record whose table is not known. On a value the analyzer cannot type
//     both stay EXEC-DYNAMIC-MEMBER's, as callback idioms look the same;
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
// or by a run of it through `.call`, `.apply` or `Reflect.apply`). Where another call gives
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
import { effectsAt, memberEffects, serverGlobal, stripGlobal, tableEffects, type EffectMatch, type TableEntry } from "../api.js";
import { isFunction, staticPropertyName, valueFlow } from "../ast.js";
import { isReflectApply } from "../invocations.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { isScriptFunction, type Binding } from "../scope.js";
import type { Position } from "../types.js";
import { aliasedGlobalName, globalName, isTaken } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { NEVER_OPS, type NeverOp } from "../../never/index.js";
import { CALLED_FACT, TIER_X, tableMessage } from "./dangerous.js";
import { NEVER_DML_METHODS, NEVER_FIX, neverGlobalOps, neverMethodOps, opsOfNames, opsOfThisCall, verbOf } from "./never.js";
import { globalNames, valueParts } from "./global-names.js";
import { unwrap } from "./records.js";
import { runs } from "./runs.js";

export const UNRESOLVED_TABLE_RULE = "WRITE-UNRESOLVED-TABLE";

/** The rule this module adds, for the policy's rule catalogue. */
export const UNRESOLVED_TABLE_RULES: readonly RuleDef[] = [{ id: UNRESOLVED_TABLE_RULE, tier: "X", suppressible: false }];

/** Variables and parameters followed from one record to where it is created, at most: past it the table is not resolved. */
export const MAX_RECORD_STEPS = 16;

/** Tables one record is followed to, at most: past it the table is not resolved. A taken helper's tables count apart (FIX-142). */
export const MAX_RECORD_TABLES = 64;

const FIX = "Name the table as a literal where the record is created, such as new GlideRecord('x_acme_request'), so the analyzer can check the write.";

/** The fix of a write method taken as a value, whose record no name can tell. */
const CALL_FIX = "Call the method on the record itself, created on a table named as a literal, such as new GlideRecord('x_acme_request').";

/** The fix of a write in a script with a `with`, where any name may be a member of its object. */
const WITH_FIX =
  "Write the script without `with`: inside it any name may be a member of the object, so the analyzer cannot tell which record or table a name is.";

/** The fix of a write on a name the script also writes as a member, which may be the global object's. */
const GLOBAL_FIX =
  "Declare the variable with var and do not write it, or the platform's global, as a member of another object (this.gr = …, global.gr = …), so the analyzer can tell the table.";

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
  /** The script runs in a story frame: the write is refused there, so the fix is the never list's. */
  frame?: boolean;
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
}

/** The tier-X rules of some tables: the first table each comes from, and how many more have it. */
type TableRules = ReadonlyMap<string, { table: string; entry: TableEntry; more: number }>;

/** Where a followed record comes from: the literal tables it is on, and whether it may be another value too. */
interface RecordTables {
  readonly tables: ReadonlySet<string>;
  /**
   * The tables among `tables` that only a taken helper's record gives (values.ts `isTaken`, FIX-142):
   * the unknown value beside it stands for them, so past MAX_RECORD_TABLES they go first, as in a union.
   */
  readonly taken?: ReadonlySet<string>;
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
  /** Each write once, by the offset of what names it (the member, the callee, the property). */
  const sites = new Map<number, Site>();
  /** The functions that read `arguments`, through which a parameter can be written. */
  const readsArguments = new Set<AnyNode>();
  /** The identifiers that are a callee. */
  const callees = new Set<AnyNode>();
  const withObjects: AnyNode[] = [];
  let hasWith = false;
  /** The writes of a variable inside a `with`. */
  const writtenInWith = new Set<AnyNode>();

  const add = (node: AnyNode, site: Site): void => {
    if (site.ops.length === 0) return;
    // A chain's members (`q.where(…).update(…)`) all start where the chain does.
    const at = node.type === "MemberExpression" ? node.property.start : node.start;
    const earlier = sites.get(at);
    if (!earlier || (earlier.reads && !site.reads)) sites.set(at, site);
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
      ...(record ? { record } : {}),
      ...(called ? { seen: writtenTables(matches) } : {}),
      untyped: !typed,
    });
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
      ...(isOpen ? {} : { reads: [member.object] }),
    });
  };

  /** A name called inside `with (object) { … }`: a write method of the object. */
  const withWrite = (id: Extract<AnyNode, { type: "Identifier" }>, ctx: WalkContext, how = `${id.name}() inside with`): void => {
    if (!NEVER_DML_METHODS.has(id.name)) return;
    const typed = withObjects.some((object) => mayBeUnresolvedRecord(object, ctx));
    const untyped = withObjects.some((object) => ctx.valueOf(object).some((v) => v.kind === "Unknown"));
    const site = { position: positionOf(id), what: how, ops: neverMethodOps(id.name) };
    if (typed || untyped) add(id, { ...site, untyped: !typed });
    // On a record on a literal table, a `with` around the one whose object it is may give another.
    else if (withObjects.length > 0) add(id, { ...site, untyped: false, reads: [], inWith: { object: withObjects[0]!, nested: withObjects.length > 1 } });
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type === "Identifier") {
      callees.add(callee);
      withWrite(callee, ctx);
      return;
    }
    if (callee.type !== "MemberExpression") return;
    const name = memberName(callee, ctx);
    if (name === undefined) {
      computedWrite(callee, ctx);
      return;
    }
    if (THIS_METHODS.has(name)) thisWrite(node, callee, ctx);
    if (!NEVER_DML_METHODS.has(name)) return;
    const matches = effectsAt(node, ctx);
    // The wrapper's helpers get the record as an argument. On another receiver which may be
    // `A4S` (`api.mustUpdate(gr)`), nothing says that the argument is what is written.
    const helper = matches.some((match) => match.entry.kind === "method" && match.entry.class === "A4S");
    const argument = node.arguments[0]?.type === "SpreadElement" ? undefined : node.arguments[0];
    memberWrite(callee, matches, helper ? undefined : ownerOf(callee.object, ctx) === "A4S" ? argument : callee.object, ctx, true);
  };

  /** `f.call(gr)`: a function the analyzer does not see, run with a record whose table it does not know. */
  const thisWrite = (node: CallExpression, callee: MemberExpression, ctx: WalkContext): void => {
    const target = unwrap(callee.object);
    const record = node.arguments[0];
    if (!record || record.type === "SpreadElement") return;
    const isOpen = mayBeUnresolvedRecord(record, ctx);
    if (!isOpen && !isRecord(record, ctx)) return;
    // The walk sees the body of the script's own function, and `taken` a write method named here.
    if (isScriptFunction(target, ctx.scopes)) return;
    if (target.type === "MemberExpression" && NEVER_DML_METHODS.has(memberName(target, ctx) ?? "")) return;
    const owner = ownerOf(target, ctx);
    if (owner !== undefined && serverGlobal(stripGlobal(owner).split(".")[0]!)?.id === "ecmascript") return;
    add(callee, {
      position: positionOf(callee.property),
      what: "A function run with the record as this",
      ops: opsOfThisCall(target, ctx),
      untyped: false,
      ...(isOpen ? {} : { reads: [record] }),
    });
  };

  /** A write method read without a call (see the module comment). */
  const taken = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (parent?.type === "CallExpression" && parent.callee === node) return;
    if (parent?.type === "TaggedTemplateExpression" && parent.tag === node) return;
    const name = memberName(node, ctx);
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
      add(node, { ...site, ...(known ? { record: known } : {}), ...seen, untyped: !known || !mayBeUnresolvedRecord(known, ctx) });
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
      if (called) add(node, site);
      else if (valueFlow(node, ctx.ancestors) !== undefined) {
        const aliasOf = storedInto(node, ctx);
        add(node, { ...site, ...(aliasOf ? { aliasOf } : {}) });
      }
    }
  };

  /** A tag is called with the template's parts, so it counts as a call. */
  const visitTagged = (node: TaggedTemplateExpression, ctx: WalkContext): void => {
    const tag = unwrap(node.tag);
    if (tag.type === "MemberExpression") {
      if (memberName(tag, ctx) === undefined) computedWrite(tag, ctx);
      else {
        const matches = memberEffects(tag, undefined, ctx);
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
    if (withObjects.length > 0 && ctx.key !== "callee" && ctx.key !== "tag" && NEVER_DML_METHODS.has(node.name) && ctx.parent?.type !== "MemberExpression") {
      if (valueFlow(node, ctx.ancestors) !== undefined) withWrite(node, ctx, `${node.name}, taken inside with,`);
    }
  };

  // -------------------------------------------------------------------------------------
  // After the walk: where a record comes from

  const known = new Map<Binding, RecordTables | undefined>();

  /** The literal tables of the records among an expression's values, which the table rules see where it is written. */
  const tablesHere = (node: AnyNode, ctx: Pick<FinishContext, "valueOf">): Set<string> =>
    new Set(ctx.valueOf(unwrap(node)).flatMap((value) => ((value.kind === "GR" || value.kind === "GQ") && value.table !== null ? [value.table] : [])));

  /** The tables among `tablesHere` that only a taken helper's record gives there (values.ts `isTaken`, FIX-142). */
  const takenHere = (node: AnyNode, ctx: Pick<FinishContext, "valueOf">): ReadonlySet<string> | undefined => {
    const values = ctx.valueOf(unwrap(node));
    if (!values.some(isTaken)) return undefined;
    const taken = new Set<string>();
    const sure = new Set<string>();
    for (const value of values) if ((value.kind === "GR" || value.kind === "GQ") && value.table !== null) (isTaken(value) ? taken : sure).add(value.table);
    for (const table of sure) taken.delete(table);
    return taken.size > 0 ? taken : undefined;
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
    const taken = takenHere(node, ctx);
    const followed = node.type === "Identifier" && steps < MAX_RECORD_STEPS ? bindingTables(node, ctx, steps) : undefined;
    // A record beside a value of no known type keeps its tables' rules; the write stays unresolved too.
    if (!followed) return tables.size > 0 ? { tables, ...(taken ? { taken } : {}), open: true, global } : undefined;
    const all = tables.size > 0 ? new Set([...followed.tables, ...tables]) : followed.tables;
    // Only a taken helper's where neither side gives it otherwise.
    const onlyTaken =
      taken || followed.taken
        ? [...all].filter((table) => (!followed.tables.has(table) || followed.taken?.has(table) === true) && (!tables.has(table) || taken?.has(table) === true))
        : [];
    return {
      tables: all,
      ...(onlyTaken.length > 0 ? { taken: new Set(onlyTaken) } : {}),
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
   * The tables only a taken helper's record gives count apart: they are kept while they fit, the
   * unknown value beside such a record standing for the rest (values.ts `shed`, FIX-142).
   */
  const parameterTables = (fn: AnyNode, target: AnyNode, ctx: FinishContext, steps: number): RecordTables | undefined => {
    if (!isFunction(fn)) return undefined;
    // A default value, a pattern and a rest parameter are not plain parameters.
    const index = fn.params.findIndex((param) => param === target);
    if (index < 0) return undefined;
    const every = entered.entries(fn, ctx);
    const tables = new Set<string>();
    const taken = new Set<string>();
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
        if (given.taken?.has(table) !== true) tables.add(table);
        else if (taken.size < MAX_RECORD_TABLES) taken.add(table);
        else open = true;
      }
      if (tables.size > MAX_RECORD_TABLES) return undefined;
      open ||= given.open;
      global ||= given.global;
    }
    const extra = [...taken].filter((table) => !tables.has(table));
    const kept = extra.slice(0, MAX_RECORD_TABLES - tables.size);
    for (const table of kept) tables.add(table);
    if (kept.length < extra.length) open = true;
    return open && tables.size === 0 ? undefined : { tables, ...(kept.length > 0 ? { taken: new Set(kept) } : {}), open, global };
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

  const rulesOfTable = new Map<string, ReadonlyMap<string, TableEntry>>();
  const rulesOfSet = new Map<ReadonlySet<string>, TableRules>();
  /** The tier-X rules of a record's tables, one finding each however many of the tables have it. */
  const rulesOf = (tables: ReadonlySet<string>): TableRules => {
    const known = rulesOfSet.get(tables);
    if (known) return known;
    const out = new Map<string, { table: string; entry: TableEntry; more: number }>();
    for (const table of tables) {
      let rules = rulesOfTable.get(table);
      if (!rules) {
        const byRule = new Map<string, TableEntry>();
        for (const entry of tableEffects(table)) for (const rule of entry.rules) if (TIER_X.has(rule) && !byRule.has(rule)) byRule.set(rule, entry);
        rulesOfTable.set(table, (rules = byRule));
      }
      for (const [rule, entry] of rules) {
        const first = out.get(rule);
        if (first) first.more++;
        else out.set(rule, { table, entry, more: 0 });
      }
    }
    rulesOfSet.set(tables, out);
    return out;
  };

  const report = (ctx: FinishContext, rule: string, site: Site, message: string, more: Partial<PolicyFinding> = {}): void => {
    const { line, column } = site.position;
    ctx.report({
      rule,
      action: "block",
      resolve: "approve",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message,
      unlock: `--allow ${rule}`,
      ...more,
    } as PolicyFinding);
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
        const callee = unwrap(node.callee);
        if (callee.type === "Identifier") callees.add(callee);
      },
      VariableDeclarator(node) {
        if (withObjects.length > 0) writtenInWith.add(node);
      },
      AssignmentExpression(node) {
        if (withObjects.length > 0) writtenInWith.add(node);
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
      for (const site of sites.values()) {
        if (site.heldIn?.every((binding) => ctx.facts(binding, CALLED_FACT).length === 0)) continue;
        if (site.aliasOf && onlyCalled(site.aliasOf, ctx)) continue;
        if (site.reads && !isMisread(site, ctx)) continue;
        // Inside `with`, any name may be a member of the object: the tables the record is followed to stand beside any other.
        const found = site.record ? recordTables(site.record, ctx, 0) : undefined;
        if (!found || found.open || hasWith) {
          const fix = site.reads || (site.record && hasWith) || found?.global ? (hasWith ? WITH_FIX : GLOBAL_FIX) : (site.fix ?? FIX);
          report(ctx, UNRESOLVED_TABLE_RULE, site, unresolvedTableMessage(site.what, site.ops), {
            fix: options.frame ? NEVER_FIX : fix,
            ...(site.untyped ? { confidence: "medium" } : {}),
          });
        }
        if (!found) continue;
        // The table rules see the tables written here (`seen`), and no other: the others' findings come from here.
        const seen = site.seen;
        const tables = seen?.size ? new Set([...found.tables].filter((table) => !seen.has(table))) : found.tables;
        for (const [rule, { table, entry, more }] of rulesOf(tables)) {
          report(ctx, rule, site, tableMessage(site.what, more > 0 ? `${table} and ${more} more such table${more > 1 ? "s" : ""}` : table, entry));
        }
      }
    },
  };

  return [entered.rule, globals.rule, write];
}

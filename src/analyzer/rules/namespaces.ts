// The members of a catalogued namespace, judged by their names (B-026). Pure: no I/O.
//
// A scoped namespace such as `sn_atf` holds classes and methods that the catalogue's rows do not
// list: a release adds them, or the API page leaves them out. For each namespace of the
// catalogue's `namespaces` (glide-api.json), the write rule asks this module where a script may
// reach one of its members whose name holds one of the entry's words (`start`, `run`, `exec`, …,
// in any letter case), or a member whose name it cannot read, and reports the entry's rule there
// (fail closed on the name):
//   - a member chain under the namespace: `sn_atf.ScheduledRunsExecutor`, `global.sn_atf.X.runAll`,
//     through an alias of the namespace or of a member, a key the analyzer reads (`sn_atf['X']`);
//     the namespace counts wherever a member chain names it (`this.sn_atf`, `o.sn_atf`);
//   - the namespace taken as a value (stored, passed, returned, destructured; any use but a member
//     chain, `typeof`, `!`, `void`, an equality test or the test of a branch): any of its members
//     may then run;
//   - a member, called or taken, of an object a class of the namespace makes (`new sn_atf.X()`),
//     unless a row of the catalogue names it (`setScheduleSysId` is a documented setter);
//   - in a script that names the namespace as code (an identifier, a member's or a key's name, a
//     whole string such as `global['sn_atf']`, or what a `+` or a template spells whole; not a word
//     of a longer string such as `'sn_atf.runner.enabled'`), a member called or taken of a value the
//     analyzer cannot type or whose type it does not rely on (values.ts `isUntyped`: what a tag gives,
//     a record of an alias of `A4S`; FIX-200), and a key destructured from one or from a value it
//     does not see; on such a value a word counts at the start or the end of a name's token
//     (`start_time`, `rerun`), not inside one (`truncated`), and ECMAScript's own `startsWith`,
//     `padStart`, `trimStart` and `exec` do not count;
//   - Object's and Reflect's functions that hand out such an object's members: `Object.values`,
//     `Object.entries`, `Object.getOwnPropertyDescriptors` and `JSON.stringify` with a replacer
//     function hand out all of them (as a rest element does), however they are run (`.call`,
//     `.apply`, `.bind`, `Reflect.apply`); `Reflect.get` and the two `getOwnPropertyDescriptor` read
//     one by its key, judged as a member read `o[key]`; Object also reached through any
//     `constructor` (`Math.constructor`, `({}).constructor`, `p.constructor`, one destructured under
//     `constructor`), as a member of a value that may be the global object (a parameter, a
//     function's `this`, a variable that holds one, a value the analyzer cannot type: `g.Object`,
//     `this.Object`; a caller may give it the global object), bound by a one-level pattern of one
//     (`function f({ Object: O })`), or destructured in a
//     pattern nested under the global object or a parameter; and in such a script any of them used
//     other than called at once (taken, `.call`, an alias, destructured, or a member of `Object` or
//     `Reflect` by a name the analyzer cannot read);
//   - a function the analyzer cannot resolve, run or bound with an object of the namespace as `this`
//     (`f.call(t)`, `Reflect.apply(f, t, …)`; as dangerous.ts's `functionMethod`): it may be any of
//     the object's members.
// All in the forms the analyzer sees: `Object`, `Reflect`, an enumerator or a function that the
// analyzer cannot type where it runs (what a script include returns, `Reflect.get(o, 'constructor')`),
// applied to or run with an object of the namespace that reaches that code only through a script
// function's parameters or `this`, or as a callback's `thisArg` (`forEach`, `Array.from`, a built-in
// run through `.call`), is not followed (SECURITY.md, Analyzer limits).
// Any other call under the namespace is an unknown effect: CALL-SCRIPT-INCLUDE (dangerous.ts). A copy
// (`Object.assign`, a spread, `Object.create`, `Object.setPrototypeOf`, `__proto__`) is a value the
// analyzer cannot type (values.ts), so the members called on it by name are judged as above.

import type { AnyNode, CallExpression, MemberExpression, NewExpression, ObjectPattern } from "../../../vendor/acorn/acorn.mjs";
import {
  NAMESPACES,
  lookupMethod,
  namesAsCode,
  namespaceEntry,
  namespaceTokenWordIn,
  namespaceWordIn,
  serverGlobal,
  stripGlobal,
  type NamespaceEntry,
} from "../api.js";
import { isCalled, isFunction, isVariableName, unwrap, valueFlow } from "../ast.js";
import dangerousData from "../data/dangerous.json" with { type: "json" };
import { globalAliases, type GlobalAliases } from "../global-object.js";
import { isReflectApply, memberNameOf } from "../invocations.js";
import type { Binding, ScopeAnalysis } from "../scope.js";
import type { Position } from "../types.js";
import { aliasedGlobalName, globalName, isUntyped, type ValueSet } from "../values.js";
import type { WalkContext } from "../walk.js";

/** Where a script may reach a member of a namespace, with the finding's wording. */
export interface NamespaceHit {
  readonly entry: NamespaceEntry;
  /** The node the finding is about: one finding per rule and node. */
  readonly node: AnyNode;
  readonly position: Position;
  /** The member or name, as the script spells it. */
  readonly what: string;
  readonly message: string;
}

/**
 * ECMAScript's own methods whose names hold a word (`'x'.startsWith(…)`, `/x/.exec(…)`): on a value the
 * analyzer cannot type they are most likely these, so they count only on an object of the namespace.
 */
const ECMASCRIPT_METHODS: ReadonlySet<string> = new Set(["startsWith", "padStart", "trimStart", "exec"]);

/** Operators that only test a value: the namespace in one of them is not taken. */
const TESTS: ReadonlySet<string> = new Set(["==", "!=", "===", "!=="]);

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

/** The namespaces each script names, once per script. */
const namedEntries = new WeakMap<AnyNode, readonly NamespaceEntry[]>();

/** The hits of an identifier, a member expression, a call or an object pattern the walk is at. */
export function namespaceHits(node: AnyNode, ctx: WalkContext): NamespaceHit[] {
  // A script that names no namespace as code reaches none of its members (an alias, a key, a joined
  // name all spell it): the one check that every other node of most scripts gets.
  let entries = namedEntries.get(ctx.program);
  if (!entries) namedEntries.set(ctx.program, (entries = NAMESPACES.filter((entry) => namesAsCode(ctx, entry.prefix))));
  if (entries.length === 0) return [];
  switch (node.type) {
    case "Identifier":
      if (!isVariableName(ctx.parent, ctx.key) || isBindingTarget(ctx)) return [];
      return [...(isMemberObject(node, ctx.ancestors) ? [] : chainHits(node, ctx)), ...enumeratorTaken(node, entries, ctx)];
    case "MemberExpression":
      return [
        ...(isMemberObject(node, ctx.ancestors) ? [] : chainHits(node, ctx)),
        ...memberHits(node, entries, ctx),
        ...enumeratorTaken(node, entries, ctx),
        ...graftHits(node, entries, ctx),
      ];
    case "CallExpression":
      return [...enumeratorCallHits(node, entries, ctx), ...thisHits(node, entries, ctx)];
    case "ObjectPattern":
      return patternHits(node, entries, ctx);
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------------------
// Member chains under the namespace

/**
 * The names an identifier or a member chain spells from its root (`global.sn_atf.X` → global, sn_atf,
 * X), in parentheses and an optional chain too; null for a member whose name the analyzer cannot read.
 * A root identifier gives the global it names or aliases, else its own name; `this` gives `this`; any
 * other root gives no name.
 */
function spelledNames(node: AnyNode, ctx: WalkContext): Array<string | null> {
  const names: Array<string | null> = [];
  let n: AnyNode = node;
  for (;;) {
    if (n.type === "ParenthesizedExpression" || n.type === "ChainExpression") n = n.expression;
    else if (n.type === "MemberExpression") {
      names.unshift(memberNameOf(n, ctx.values) ?? null);
      n = n.object;
    } else break;
  }
  if (n.type === "Identifier") names.unshift(...(globalName(n, ctx.scopes) ?? aliasedGlobalName(n, ctx.scopes) ?? n.name).split("."));
  else if (n.type === "ThisExpression") names.unshift("this");
  return names;
}

function chainHits(node: AnyNode, ctx: WalkContext): NamespaceHit[] {
  return namesHits(spelledNames(node, ctx), node, sourceText(node), ctx);
}

/**
 * The hit of what `names` spells at `node` (a member chain, or the member a reflective read takes):
 * the namespace itself where `node` takes it as a value, a member of it by a name the analyzer cannot
 * read, or one whose name holds a word. `text` is the chain as the script spells it, when it does.
 */
function namesHits(names: ReadonlyArray<string | null>, node: AnyNode, text: string, ctx: WalkContext): NamespaceHit[] {
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const entry = name === null || name === undefined ? undefined : namespaceEntry(name);
    if (!entry) continue;
    const after = names.slice(i + 1);
    if (after.length === 0) {
      const what = text || shown(names);
      const head = what === entry.prefix ? `The namespace ${entry.prefix} is taken as a value here` : `${what} takes the namespace ${entry.prefix} as a value`;
      const message = `${head}, so the analyzer cannot follow which of its members runs, and any of them ${entry.effect}.`;
      return taken(node, ctx) ? [hit(entry, node, positionOf(node), what, message)] : [];
    }
    const what = shown(names);
    if (after.includes(null)) {
      return [
        hit(
          entry,
          node,
          positionOf(node),
          what,
          `${what} reaches a member of ${entry.prefix} by a name the analyzer cannot read; that member ${entry.effect}.`,
        ),
      ];
    }
    const worded = (after as string[]).find((member) => namespaceWordIn(entry, member));
    if (worded === undefined) return [];
    return [
      hit(
        entry,
        node,
        positionOf(node),
        what,
        `${what} is a member of ${entry.prefix}, and its name (${worded}) says it ${entry.effect}, so it counts as that.`,
      ),
    ];
  }
  return [];
}

/** `global.sn_atf.X`; `[…]` for a member whose name the analyzer cannot read. */
function shown(names: ReadonlyArray<string | null>): string {
  return names.map((name, i) => (name === null ? "[…]" : i === 0 ? name : `.${name}`)).join("");
}

/**
 * True when the namespace, at `node`, is taken as a value: anything but the object of a member, the
 * operand of `typeof`, `!` or `void`, a side of an equality test, the test of a branch or a loop, or
 * a statement of its own. `x || sn_atf` is judged where its value goes (a test, or a variable that
 * takes it); `c ? sn_atf : x` gives it on, so it takes it.
 */
function taken(node: AnyNode, ctx: WalkContext): boolean {
  const ancestors = ctx.ancestors;
  let child: AnyNode = node;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const p = ancestors[i]!;
    switch (p.type) {
      case "ParenthesizedExpression":
      case "ChainExpression":
      case "LogicalExpression":
        child = p;
        continue;
      case "MemberExpression":
        return p.object !== child;
      case "UnaryExpression":
        return !(p.operator === "typeof" || p.operator === "!" || p.operator === "void");
      case "BinaryExpression":
        return !TESTS.has(p.operator);
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
      case "ConditionalExpression":
        return p.test !== child;
      case "ExpressionStatement":
        return false;
      default:
        return true;
    }
  }
  return true;
}

/** True when `node` is the object of a member expression, in parentheses or an optional chain too. */
function isMemberObject(node: AnyNode, ancestors: readonly AnyNode[]): boolean {
  let child = node;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const p = ancestors[i]!;
    if (p.type === "ParenthesizedExpression" || p.type === "ChainExpression") {
      child = p;
      continue;
    }
    return p.type === "MemberExpression" && p.object === child;
  }
  return false;
}

/** True when the identifier at the walk's place is declared or written there, not read. */
function isBindingTarget(ctx: WalkContext): boolean {
  const parent = ctx.parent;
  switch (parent?.type) {
    case "VariableDeclarator":
      return ctx.key === "id";
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassDeclaration":
    case "ClassExpression":
      return ctx.key === "params" || ctx.key === "id";
    case "CatchClause":
      return ctx.key === "param";
    case "AssignmentExpression":
    case "AssignmentPattern":
      return ctx.key === "left";
    case "RestElement":
    case "ArrayPattern":
      return true;
    case "Property":
      return ctx.key === "value" && ctx.ancestors[ctx.ancestors.length - 2]?.type === "ObjectPattern";
    case "ForInStatement":
    case "ForOfStatement":
      return ctx.key === "left";
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------------------
// Members of an object of the namespace, or of a value the analyzer cannot type

/** The member, called or taken: `e.start()`, `e.run.call(e)`, `var f = e.run`. Only read or tested, it runs nothing. */
function isUsed(member: MemberExpression, ctx: WalkContext): boolean {
  const parent = ctx.parent;
  if (parent?.type === "NewExpression" && parent.callee === member) return true;
  return isCalled(member, ctx.ancestors) || valueFlow(member, ctx.ancestors, (m) => memberNameOf(m, ctx.values)) !== undefined;
}

function memberHits(member: MemberExpression, entries: readonly NamespaceEntry[], ctx: WalkContext): NamespaceHit[] {
  // A member of a global (`gs.beginningOfToday`) or of the namespace's own chain is judged by its name above.
  const object = member.object;
  if (globalName(object, ctx.scopes) !== undefined || aliasedGlobalName(object, ctx.scopes) !== undefined) return [];
  if (!isUsed(member, ctx)) return [];
  const name = memberNameOf(member, ctx.values);
  const what = `${sourceText(object) || "a value"}${name === undefined ? "[…]" : `.${name}`}`;
  return objectMemberHits(ctx.values.valueOf(object), name, entries, member, positionOf(member.computed ? member : member.property), what, true);
}

/**
 * The hits of a member, by its name (undefined: a name the analyzer cannot read), of an object that
 * `values` are: an object of a class of the namespace, or, when `untypedCounts`, a value the analyzer
 * cannot type. On the first a word counts anywhere in the name; on the second only at a token's start
 * or end, and not in ECMAScript's own methods.
 */
function objectMemberHits(
  values: ValueSet,
  name: string | undefined,
  entries: readonly NamespaceEntry[],
  node: AnyNode,
  position: Position,
  what: string,
  untypedCounts: boolean,
): NamespaceHit[] {
  const hits: NamespaceHit[] = [];
  const untyped = untypedCounts && values.some(isUntyped);
  for (const entry of entries) {
    const classes = classesOf(values, entry);
    if (classes.length === 0 && !untyped) continue;
    // A member the catalogue names on each class of the value is the catalogue's (a rule or a read).
    if (name !== undefined && !untyped && classes.every((cls) => lookupMethod(cls, name).length > 0)) continue;
    const owner = untyped ? `a value the analyzer cannot type (the script names ${entry.prefix})` : `an object of ${classes.join(" or ")}`;
    if (name === undefined) {
      hits.push(hit(entry, node, position, what, `${what} reaches a member of ${owner} by a name the analyzer cannot read; that member ${entry.effect}.`));
    } else if (classes.length > 0 ? namespaceWordIn(entry, name) : namespaceTokenWordIn(entry, name) && !ECMASCRIPT_METHODS.has(name)) {
      hits.push(hit(entry, node, position, what, `${what} is a member of ${owner}, and its name says it ${entry.effect}, so it counts as that.`));
    }
  }
  return hits;
}

/** The classes of the namespace among the values (`sn_atf.ScheduledRunsExecutor` of `new sn_atf.ScheduledRunsExecutor()`). */
function classesOf(values: ValueSet, entry: NamespaceEntry): string[] {
  const classes: string[] = [];
  for (const value of values) if (value.kind === "Class" && stripGlobal(value.name).startsWith(`${entry.prefix}.`)) classes.push(stripGlobal(value.name));
  return classes;
}

// ---------------------------------------------------------------------------------------
// Members handed out by Object's, Reflect's and JSON's functions

/** How a function hands out an object's members: every one, one by the key after the object, or every one to a replacer. */
type Handout = "all" | "one" | "replacer";

const ENUMERATORS: ReadonlyMap<string, Handout> = new Map<string, Handout>([
  ["Object.values", "all"],
  ["Object.entries", "all"],
  ["Object.getOwnPropertyDescriptors", "all"],
  ["Object.getOwnPropertyDescriptor", "one"],
  ["Reflect.getOwnPropertyDescriptor", "one"],
  ["Reflect.get", "one"],
  ["JSON.stringify", "replacer"],
]);

/** The globals whose member, by a name the analyzer cannot read, may be one of the {@link ENUMERATORS}. */
const OWNERS: ReadonlySet<string> = new Set(["Object", "Reflect"]);

/** Their names on a value the analyzer cannot type, which may be Object or Reflect reached another way (`({}).constructor`, a parameter). */
const UNTYPED_ENUMERATORS: ReadonlyMap<string, Handout> = new Map<string, Handout>([
  ["values", "all"],
  ["entries", "all"],
  ["getOwnPropertyDescriptors", "all"],
  ["getOwnPropertyDescriptor", "one"],
  ["get", "one"],
]);

interface Enumerator {
  readonly name: string;
  readonly handout: Handout;
}

/** The names of the global object (`global`, `globalThis`), as dangerous.ts reads them. */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set((dangerousData as { globalObjects: string[] }).globalObjects);

/** Each script's expressions that may be the global object (global-object.ts), on first need. */
const scriptAliases = new WeakMap<AnyNode, GlobalAliases>();

function globalObjectAt(node: AnyNode, ctx: WalkContext): boolean {
  let aliases = scriptAliases.get(ctx.program);
  if (!aliases) scriptAliases.set(ctx.program, (aliases = globalAliases(ctx.program, ctx.scopes, GLOBAL_OBJECTS, (m) => memberNameOf(m, ctx.values))));
  return aliases.holds(node);
}

/**
 * The global a node names or aliases, without `global.` or `globalThis.`; `Object`, `Reflect` and
 * `JSON` also as a member of anything that may be the global object (`this.Object` at the top level,
 * an alias of `this`, `global['Object']`, a parameter, a function's `this`, a value the analyzer
 * cannot type), and `Object` or `Reflect` as a variable a one-level pattern binds from one.
 */
function globalOf(node: AnyNode, ctx: WalkContext): string | undefined {
  let name = globalName(node, ctx.scopes) ?? aliasedGlobalName(node, ctx.scopes);
  if (name === undefined) {
    const n = unwrap(node);
    if (n.type === "Identifier") return patternOwner(n, ctx);
    if (n.type !== "MemberExpression") return undefined;
    const member = memberNameOf(n, ctx.values);
    if (member === undefined || !(OWNERS.has(member) || member === "JSON")) return undefined;
    return mayBeGlobalObject(n.object, ctx) ? member : undefined;
  }
  while (name.startsWith("globalThis.") || name.startsWith("global.")) name = name.slice(name.indexOf(".") + 1);
  return stripGlobal(name);
}

/**
 * {@link globalOf}, where a `constructor` read is Object: a plain object's is, so any may be
 * (`Math.constructor.values`, an alias of it, `({}).constructor`, `p.constructor`). For where Object's
 * functions hand out members; a constructor's other names are judged on a value the analyzer cannot
 * type (enumeratorCallHits).
 */
function ownerOf(node: AnyNode, ctx: WalkContext): string | undefined {
  const name = globalOf(node, ctx);
  if (name !== undefined) {
    const parts = name.split(".");
    const at = parts.lastIndexOf("constructor");
    return at < 0 ? name : ["Object", ...parts.slice(at + 1)].join(".");
  }
  const n = unwrap(node);
  return n.type === "MemberExpression" && memberNameOf(n, ctx.values) === "constructor" ? "Object" : undefined;
}

/**
 * A value that may be the global object: one global-object.ts says may be, one a caller gives (a
 * function's parameter or `this`, a variable every write of which is one: `var g = p`,
 * `var self = this`), or one the analyzer cannot type (`arguments[1]`, `p.q`). Its `Object` and
 * `Reflect` count as theirs (review round 3, R3-4).
 */
function mayBeGlobalObject(node: AnyNode, ctx: WalkContext): boolean {
  return globalObjectAt(node, ctx) || callerGiven(node, ctx) || ctx.values.valueOf(node).some(isUntyped);
}

/** Each variable's {@link callerGiven}, once per variable. */
const givenByCaller = new WeakMap<Binding, boolean>();

function callerGiven(node: AnyNode, ctx: WalkContext): boolean {
  const n = unwrap(node);
  if (n.type === "ThisExpression") return true;
  const binding = n.type === "Identifier" ? ctx.scopes.resolve(n) : undefined;
  if (!binding) return false;
  let given = givenByCaller.get(binding);
  if (given === undefined) {
    given =
      binding.kind === "param" ||
      (binding.definitions.length > 0 &&
        binding.definitions.every((d) => {
          const value = (d.kind === "init" || d.kind === "assign") && d.value ? unwrap(d.value) : undefined;
          return value?.type === "ThisExpression" || (value?.type === "Identifier" && ctx.scopes.resolve(value)?.kind === "param");
        }));
    givenByCaller.set(binding, given);
  }
  return given;
}

/** Each variable's {@link patternOwner}, once per variable (null for none). */
const ownerByPattern = new WeakMap<Binding, string | null>();

/**
 * `Object` or `Reflect` for a variable a one-level pattern binds under that key (or under a key the
 * analyzer cannot read: `Object`) from a value that may be the global object (`function f({ Object: O })`,
 * `var { Reflect: R } = g`; review round 3, R3-4), and `Object` for one it binds under `constructor`
 * from any value.
 */
function patternOwner(id: AnyNode & { type: "Identifier" }, ctx: WalkContext): string | undefined {
  const binding = ctx.scopes.resolve(id);
  if (!binding) return undefined;
  let owner = ownerByPattern.get(binding);
  if (owner === undefined) ownerByPattern.set(binding, (owner = bindingOwner(binding, ctx) ?? null));
  return owner ?? undefined;
}

function bindingOwner(binding: Binding, ctx: WalkContext): string | undefined {
  for (const d of binding.definitions) {
    const node = d.node;
    let patterns: readonly AnyNode[];
    let source: AnyNode | undefined;
    if (d.kind === "pattern" && node.type === "VariableDeclarator") [patterns, source] = [[node.id], node.init ?? undefined];
    else if (d.kind === "pattern" && node.type === "AssignmentExpression") [patterns, source] = [[node.left], node.right];
    else if (d.kind === "param" && isFunction(node)) [patterns, source] = [node.params, undefined];
    else continue;
    const seen = source === undefined || mayBeGlobalObject(source, ctx);
    for (const pattern of patterns) {
      const key = keyOver(pattern, d.target, ctx);
      if (key === "constructor") return "Object";
      if (seen && (key === null || (key !== undefined && OWNERS.has(key)))) return key ?? "Object";
    }
  }
  return undefined;
}

/** The key a one-level property of an object pattern binds `target` under; null for one the analyzer cannot read, undefined when none binds it. */
function keyOver(pattern: AnyNode, target: AnyNode, ctx: WalkContext): string | null | undefined {
  const object = pattern.type === "AssignmentPattern" ? pattern.left : pattern;
  if (object.type !== "ObjectPattern") return undefined;
  for (const property of object.properties) {
    if (property.type !== "Property") continue;
    const value = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
    if (value === target) return property.computed ? (ctx.values.stringOf(property.key) ?? null) : keyName(property.key);
  }
  return undefined;
}

/** The enumerator a node is (`Object.values`, `O['values']` for an alias `O` of Object, `vals` for one of the function, `Math.constructor.values`); any of them for a member of Object or Reflect by a name the analyzer cannot read. */
function enumeratorAt(node: AnyNode, ctx: WalkContext): Enumerator | undefined {
  const n = unwrap(node);
  if (n.type === "MemberExpression") {
    const owner = ownerOf(n.object, ctx);
    if (owner !== undefined && (OWNERS.has(owner) || owner === "JSON")) {
      const member = memberNameOf(n, ctx.values);
      if (member === undefined) return OWNERS.has(owner) ? { name: `${owner}[…]`, handout: "all" } : undefined;
      const handout = ENUMERATORS.get(`${owner}.${member}`);
      return handout ? { name: `${owner}.${member}`, handout } : undefined;
    }
  }
  const name = ownerOf(n, ctx);
  const handout = name === undefined ? undefined : ENUMERATORS.get(name);
  return handout && name ? { name, handout } : undefined;
}

/** True when `node` is what a call calls or a template's tag is, in parentheses or an optional chain too. */
function isCallee(node: AnyNode, ancestors: readonly AnyNode[]): boolean {
  let child = node;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const p = ancestors[i]!;
    if (p.type === "ParenthesizedExpression" || p.type === "ChainExpression") {
      child = p;
      continue;
    }
    return (p.type === "CallExpression" && p.callee === child) || (p.type === "TaggedTemplateExpression" && p.tag === child);
  }
  return false;
}

/** The methods that run or bind a function they are a member of. */
const FUNCTION_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);

/**
 * An enumerator used other than called at once (taken into a variable, `.call`, `.bind`, handed to
 * `Reflect.apply` or a function), or Object or Reflect itself handed on: the analyzer cannot follow
 * which object's members it hands out. A test of one (`if (Object.values)`) or a write of it is no use.
 */
function enumeratorTaken(node: AnyNode, entries: readonly NamespaceEntry[], ctx: WalkContext): NamespaceHit[] {
  const owner = ownerOf(node, ctx);
  if (owner !== undefined && OWNERS.has(owner)) {
    if (!ownerTaken(node, ctx)) return [];
    return entries.map((entry) =>
      hit(
        entry,
        node,
        positionOf(node),
        owner,
        `${owner} is taken as a value here, so the analyzer cannot follow which of its functions runs on which object; its enumerators hand out an object's members, and in a script that names ${entry.prefix}, a member of one of its objects ${entry.effect}.`,
      ),
    );
  }
  // `JSON.stringify` too: run through `.call`, `.apply`, `.bind` or `Reflect.apply`, its replacer still gets every member.
  const fn = enumeratorAt(node, ctx);
  if (!fn || isCallee(node, ctx.ancestors) || !handedOn(node, ctx)) return [];
  return entries.map((entry) =>
    hit(
      entry,
      node,
      positionOf(node),
      fn.name,
      `${fn.name} is used here other than called at once, so the analyzer cannot follow which object's members it hands out; in a script that names ${entry.prefix}, a member of one of its objects ${entry.effect}.`,
    ),
  );
}

/** True when an enumerator is taken (as the namespace is), run or bound through `.call`, `.apply` or `.bind`, or reached by a name the analyzer cannot read. */
function handedOn(node: AnyNode, ctx: WalkContext): boolean {
  let child = node;
  for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
    const p = ctx.ancestors[i]!;
    if (p.type === "ParenthesizedExpression" || p.type === "ChainExpression") {
      child = p;
      continue;
    }
    if (p.type === "MemberExpression" && p.object === child) {
      const name = memberNameOf(p, ctx.values);
      return name === undefined || FUNCTION_METHODS.has(name);
    }
    if (p.type === "AssignmentExpression" && p.left === child) return false;
    break;
  }
  return taken(node, ctx);
}

/** True when Object or Reflect is taken as a value: not called, constructed, tested, the right side of `instanceof`, or taken apart by a pattern (patternHits judges its keys). */
function ownerTaken(node: AnyNode, ctx: WalkContext): boolean {
  let child = node;
  for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
    const p = ctx.ancestors[i]!;
    if (p.type === "ParenthesizedExpression" || p.type === "ChainExpression") {
      child = p;
      continue;
    }
    if ((p.type === "CallExpression" || p.type === "NewExpression") && p.callee === child) return false;
    if (p.type === "BinaryExpression" && p.operator === "instanceof") return false;
    if (p.type === "VariableDeclarator" && p.init === child && p.id.type === "ObjectPattern") return false;
    if (p.type === "AssignmentExpression" && p.right === child && p.left.type === "ObjectPattern") return false;
    break;
  }
  return taken(node, ctx);
}

/**
 * A call that hands out members: `Object.values(o)` and the like every member of `o`, `Reflect.get(o, k)`
 * one, judged as `o[k]`; `JSON.stringify(o, f)` every one to `f`. Also an enumerator's name called on a
 * value the analyzer cannot type, with an object of the namespace.
 */
function enumeratorCallHits(call: CallExpression, entries: readonly NamespaceEntry[], ctx: WalkContext): NamespaceHit[] {
  const callee = unwrap(call.callee);
  let fn = enumeratorAt(callee, ctx);
  // A name none of the enumerators has, on a receiver the analyzer cannot type, or on one that is or
  // may be Object, Reflect or JSON (a member of a parameter, of a function's `this` or of an untyped
  // value, a pattern, a `constructor`: `p.Reflect.values`, `C.get`), which may be another object:
  // only an object of the namespace counts there, not any untyped value (review round 4, R4-1).
  let maybe = false;
  const owner = callee.type === "MemberExpression" ? ownerOf(callee.object, ctx) : undefined;
  const reflective = owner !== undefined && (OWNERS.has(owner) || owner === "JSON");
  if (!fn && callee.type === "MemberExpression" && (owner === undefined || reflective)) {
    const member = memberNameOf(callee, ctx.values);
    const handout = member === undefined ? undefined : UNTYPED_ENUMERATORS.get(member);
    if (handout && (reflective || ctx.values.valueOf(callee.object).some(isUntyped))) {
      const text = sourceText(callee.object);
      fn = { name: text ? `${text}.${member}` : `${member}`, handout };
      maybe = true;
    }
  }
  if (!fn) return [];
  const at = positionOf(callee.type === "MemberExpression" ? (callee.computed ? callee : callee.property) : callee);
  const [object, second] = call.arguments;
  if (fn.handout === "one") return oneHits(fn.name, object, second, entries, call, at, ctx, maybe);
  if (fn.handout === "replacer" && (second === undefined || plainReplacer(second, ctx))) return [];
  const hits: NamespaceHit[] = [];
  for (const entry of entries) {
    const owner = objectOf(object, entry, ctx, !maybe);
    if (owner === undefined) continue;
    const replacer = fn.handout === "replacer" ? ", to its replacer" : "";
    hits.push(
      hit(
        entry,
        call,
        at,
        `${fn.name}()`,
        `${fn.name}() hands out every member of ${owner}${replacer}, so the analyzer cannot follow which of them runs; any of them ${entry.effect}.`,
      ),
    );
  }
  return hits;
}

/** A replacer that receives no member: none (`null`, `undefined`), or a list of keys. */
function plainReplacer(node: AnyNode, ctx: WalkContext): boolean {
  const n = unwrap(node);
  if (n.type === "Literal" && n.value === null) return true;
  if (n.type === "Identifier" && n.name === "undefined" && globalName(n, ctx.scopes) === "undefined") return true;
  return n.type === "ArrayExpression";
}

/** `Reflect.get(o, k)` and the descriptor reads: the member `o[k]`, through a member chain or of an object of the namespace. */
function oneHits(
  name: string,
  object: AnyNode | undefined,
  key: AnyNode | undefined,
  entries: readonly NamespaceEntry[],
  call: CallExpression,
  at: Position,
  ctx: WalkContext,
  maybe: boolean,
): NamespaceHit[] {
  const member = key === undefined || key.type === "SpreadElement" ? null : (ctx.values.stringOf(key) ?? null);
  const shownKey = member === null ? "…" : `'${member}'`;
  if (object === undefined || object.type === "SpreadElement") {
    if (maybe) return [];
    return entries.map((entry) =>
      hit(
        entry,
        call,
        at,
        `${name}()`,
        `${name}() reads a member of an object the analyzer does not see, which may be an object of ${entry.prefix}; that member ${entry.effect}.`,
      ),
    );
  }
  const text = `${name}(${sourceText(object) || "…"}, ${shownKey})`;
  // `Reflect.get(global, 'Object')`: Object or Reflect read from the global object, then handed on.
  if (member !== null && OWNERS.has(member) && globalObjectAt(object, ctx) && ownerTaken(call, ctx)) {
    return entries.map((entry) =>
      hit(
        entry,
        call,
        at,
        text,
        `${text} takes ${member} as a value, so the analyzer cannot follow which of its functions runs on which object; its enumerators hand out an object's members, and in a script that names ${entry.prefix}, a member of one of its objects ${entry.effect}.`,
      ),
    );
  }
  const names = [...spelledNames(object, ctx), member];
  if (names.some((n) => n !== null && namespaceEntry(n) !== undefined)) return namesHits(names, call, text, ctx).map((h) => ({ ...h, position: at }));
  // A prototype of an object of the namespace (`Object.getPrototypeOf(t)`) is one of its objects too.
  const derived = entries.some((entry) => objectOf(object, entry, ctx, false) !== undefined);
  return objectMemberHits(ctx.values.valueOf(object), member ?? undefined, entries, call, at, text, !maybe || derived);
}

/**
 * `o.__proto__ = x` where `x` may be an object of the namespace: every member of `x` becomes one of
 * `o`, which the analyzer still types as `o` was (a copy by `Object.assign`, a spread,
 * `Object.create` or `Object.setPrototypeOf` makes a value it cannot type, judged by its members' names).
 */
function graftHits(member: MemberExpression, entries: readonly NamespaceEntry[], ctx: WalkContext): NamespaceHit[] {
  const parent = ctx.parent;
  if (parent?.type !== "AssignmentExpression" || parent.left !== member || parent.operator !== "=" || memberNameOf(member, ctx.values) !== "__proto__")
    return [];
  const hits: NamespaceHit[] = [];
  for (const entry of entries) {
    const owner = objectOf(parent.right, entry, ctx, true);
    if (owner === undefined) continue;
    const what = `${sourceText(member.object) || "a value"}.__proto__`;
    hits.push(
      hit(
        entry,
        member,
        positionOf(member),
        what,
        `${what} is set to ${owner}: its members become those of another object, so the analyzer cannot follow which of them runs; any of them ${entry.effect}.`,
      ),
    );
  }
  return hits;
}

/**
 * How `arg` may be an object of the namespace: a member of it (a class, a prototype), an object of
 * one of its classes, or, when `untypedCounts`, a value the analyzer cannot type or does not see.
 * Undefined when it may not, and for the namespace itself, which is reported where the script takes it.
 */
function objectOf(arg: AnyNode | undefined, entry: NamespaceEntry, ctx: WalkContext, untypedCounts: boolean, depth = 0): string | undefined {
  if (arg === undefined || arg.type === "SpreadElement") return untypedCounts ? "an object the analyzer does not see" : undefined;
  const names = spelledNames(arg, ctx);
  const at = names.findIndex((name) => name !== null && namespaceEntry(name) === entry);
  if (at >= 0) return at === names.length - 1 ? undefined : `${shown(names)}, a member of ${entry.prefix}`;
  const values = ctx.values.valueOf(arg);
  const classes = classesOf(values, entry);
  const text = sourceText(arg);
  if (classes.length > 0) return `${text ? `${text}, ` : ""}an object of ${classes.join(" or ")}`;
  if (madeBy(arg, entry, ctx)) return `${text ? `${text}, ` : ""}an object of a class of ${entry.prefix}`;
  // The prototype or the constructor of one (`Object.getPrototypeOf(t)`, `t.__proto__`, `t.constructor`).
  const base = depth < MAX_DERIVED ? derivedFrom(arg, ctx) : undefined;
  const of = base && objectOf(base, entry, ctx, false, depth + 1);
  if (of) return `the prototype or the constructor of ${of}`;
  if (untypedCounts && values.some(isUntyped)) return `${text ? `${text}, ` : ""}a value the analyzer cannot type (the script names ${entry.prefix})`;
  return undefined;
}

/** How deep {@link objectOf} follows prototypes and constructors (`t.constructor.prototype`, …). */
const MAX_DERIVED = 8;

/**
 * True when `new` makes the value of a member chain of the namespace that the value model does not
 * type (`new sn_atf['TestHelper']()`), at once or through the variables that hold it.
 */
function madeBy(arg: AnyNode, entry: NamespaceEntry, ctx: WalkContext): boolean {
  const n = unwrap(arg);
  if (n.type === "NewExpression") return newOf(n, entry, ctx);
  const binding = n.type === "Identifier" ? ctx.scopes.resolve(n) : undefined;
  return binding !== undefined && madeBindings(entry, ctx).has(binding);
}

const newOf = (node: NewExpression, entry: NamespaceEntry, ctx: WalkContext): boolean =>
  spelledNames(node.callee, ctx).some((name) => name !== null && namespaceEntry(name) === entry);

/** Each script's variables that hold an object `new` makes of a member chain of a namespace, once per script and namespace. */
const scriptMade = new WeakMap<AnyNode, Map<NamespaceEntry, ReadonlySet<Binding>>>();

/**
 * The variables one of whose writes is such a `new`, or another of them (`var b = a`), read once per
 * script: every write is looked at once, and each variable joins once (linear, review round 3).
 */
function madeBindings(entry: NamespaceEntry, ctx: WalkContext): ReadonlySet<Binding> {
  let perEntry = scriptMade.get(ctx.program);
  if (!perEntry) scriptMade.set(ctx.program, (perEntry = new Map()));
  const known = perEntry.get(entry);
  if (known) return known;
  const made = new Set<Binding>();
  const holders = new Map<Binding, Binding[]>();
  const queue: Binding[] = [];
  for (const binding of ctx.scopes.bindings) {
    for (const d of binding.definitions) {
      if ((d.kind !== "init" && d.kind !== "assign") || !d.value) continue;
      const value = unwrap(d.value);
      if (value.type === "NewExpression" && newOf(value, entry, ctx)) {
        if (!made.has(binding)) {
          made.add(binding);
          queue.push(binding);
        }
      } else if (value.type === "Identifier") {
        const source = ctx.scopes.resolve(value);
        const list = source && holders.get(source);
        if (list) list.push(binding);
        else if (source) holders.set(source, [binding]);
      }
    }
  }
  for (let next = queue.pop(); next; next = queue.pop()) {
    for (const holder of holders.get(next) ?? []) {
      if (made.has(holder)) continue;
      made.add(holder);
      queue.push(holder);
    }
  }
  perEntry.set(entry, made);
  return made;
}

/** The object whose prototype or constructor `arg` reads: `Object.getPrototypeOf(x)`, `Reflect.getPrototypeOf(x)`, `x.__proto__`, `x.constructor`, `x.prototype`. */
function derivedFrom(arg: AnyNode, ctx: WalkContext): AnyNode | undefined {
  const n = unwrap(arg);
  if (n.type === "CallExpression") {
    const callee = unwrap(n.callee);
    const fn = callee.type === "MemberExpression" ? `${ownerOf(callee.object, ctx)}.${memberNameOf(callee, ctx.values)}` : ownerOf(callee, ctx);
    const first = n.arguments[0];
    return (fn === "Object.getPrototypeOf" || fn === "Reflect.getPrototypeOf") && first && first.type !== "SpreadElement" ? first : undefined;
  }
  if (n.type !== "MemberExpression") return undefined;
  const name = memberNameOf(n, ctx.values);
  return name === "__proto__" || name === "constructor" || name === "prototype" ? n.object : undefined;
}

// ---------------------------------------------------------------------------------------
// A function run with an object of the namespace as `this`

/**
 * A function the analyzer cannot resolve, run or bound with an object of the namespace as `this`
 * (`f.call(t)`, `f.apply(t, …)`, `f.bind(t)`, `Reflect.apply(f, t, …)`), as dangerous.ts's
 * `functionMethod` judges one run with a platform object: `f` may be any of the object's members,
 * whichever way the script got it (an enumerator, a descriptor, a copy, Object reached another way),
 * in the forms the analyzer sees: `this` is an object it knows is the namespace's, not one that comes
 * only through a parameter. A function the script defines is judged in its body, an ECMAScript
 * built-in (`Array.prototype.join`) runs none of them, and a member the analyzer reads by name on such
 * an object is judged by that name.
 */
function thisHits(call: CallExpression, entries: readonly NamespaceEntry[], ctx: WalkContext): NamespaceHit[] {
  const callee = unwrap(call.callee);
  let target: AnyNode | undefined;
  let selves: Array<AnyNode | undefined>;
  let how: string;
  if (isReflectApply(callee, ctx)) {
    target = call.arguments[0];
    selves = [call.arguments[1]];
    how = " through Reflect.apply()";
  } else if (callee.type === "MemberExpression") {
    const name = memberNameOf(callee, ctx.values);
    if (name === undefined || !FUNCTION_METHODS.has(name)) return [];
    target = callee.object;
    selves = [call.arguments[0]];
    how = `.${name}()`;
    // `Function.prototype.call.call(f, t)` runs `f` with `t`.
    const inner = unwrap(callee.object);
    const innerName = inner.type === "MemberExpression" ? memberNameOf(inner, ctx.values) : undefined;
    if (innerName !== undefined && FUNCTION_METHODS.has(innerName)) selves.push(call.arguments[1]);
  } else return [];
  if (target === undefined || target.type === "SpreadElement") return [];
  const fn = unwrap(target);
  if (scriptFunction(fn, ctx.scopes)) return [];
  const root = globalName(fn, ctx.scopes);
  const builtin = root !== undefined && !root.split(".").includes("constructor") && serverGlobal(stripGlobal(root).split(".")[0]!)?.id === "ecmascript";
  if (builtin && selves.length === 1) return [];
  // Reported where FIX-106 reports a method it reads the run of (`var go = t.start; go.call(t)`: the
  // `call`), so that the write rule keeps one finding per rule and node.
  const at = callee.type === "MemberExpression" ? callee.property : callee;
  const hits: NamespaceHit[] = [];
  for (const entry of entries) {
    const self = selves.find((s) => s !== undefined && s.type !== "SpreadElement" && objectOf(s, entry, ctx, false) !== undefined);
    if (self === undefined) continue;
    // A member by its name of an object of the namespace is judged by that name (chainHits, memberHits).
    if (fn.type === "MemberExpression" && namedOn(fn, entry, ctx)) continue;
    const owner = objectOf(self, entry, ctx, false);
    const what = `${sourceText(fn) || "a function"}${how}`;
    hits.push(
      hit(
        entry,
        at,
        positionOf(at),
        what,
        `${what} runs a function the analyzer cannot resolve with ${owner} as this, so it may be any of that object's members; any of them ${entry.effect}.`,
      ),
    );
  }
  return hits;
}

/** A member by a name the analyzer reads of an object of the namespace, or of its chain: one its name judges. */
function namedOn(member: MemberExpression, entry: NamespaceEntry, ctx: WalkContext): boolean {
  const name = memberNameOf(member, ctx.values);
  if (name === undefined || FUNCTION_METHODS.has(name)) return false;
  return objectOf(member.object, entry, ctx, false) !== undefined || spelledNames(member, ctx).some((n) => n !== null && namespaceEntry(n) === entry);
}

/** A function the script itself defines: the walk judges its body (as dangerous.ts's and never.ts's). */
function scriptFunction(node: AnyNode, scopes: ScopeAnalysis): boolean {
  if (node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return true;
  if (node.type !== "Identifier") return false;
  const binding = scopes.resolve(node);
  if (!binding || binding.definitions.length === 0) return false;
  return binding.definitions.every(
    (d) =>
      d.kind === "function" ||
      ((d.kind === "init" || d.kind === "assign") && (d.value?.type === "FunctionExpression" || d.value?.type === "ArrowFunctionExpression")),
  );
}

// ---------------------------------------------------------------------------------------
// Destructuring

/** The values a pattern takes apart, and whether it may take apart one the analyzer does not see (a parameter, a loop head, a nested pattern). */
function patternSource(pattern: AnyNode, parent: AnyNode | undefined): { sources: AnyNode[]; unseen: boolean } {
  if (parent?.type === "VariableDeclarator" && parent.id === pattern) return { sources: parent.init ? [parent.init] : [], unseen: !parent.init };
  if (parent?.type === "AssignmentExpression" && parent.left === pattern) return { sources: [parent.right], unseen: false };
  if (parent?.type === "AssignmentPattern" && parent.left === pattern) return { sources: [parent.right], unseen: true };
  return { sources: [], unseen: true };
}

/**
 * `Object` or `Reflect` for a pattern nested under that key (or under a key the analyzer cannot read)
 * of a pattern that takes apart a value that may be the global object, or one the analyzer does not
 * see (a parameter given `global`): `var { Object: { values } } = global`, `function f({ Reflect: { get } })`;
 * `Object` for one nested under `constructor`, of any value.
 */
function nestedOwners(pattern: ObjectPattern, ctx: WalkContext): string[] {
  const property = ctx.parent;
  const outer = ctx.ancestors[ctx.ancestors.length - 2];
  if (property?.type !== "Property" || property.value !== pattern || outer?.type !== "ObjectPattern") return [];
  const key = property.computed ? (ctx.values.stringOf(property.key) ?? null) : keyName(property.key);
  if (key === "constructor") return ["Object"];
  const owners = key === null ? [...OWNERS] : OWNERS.has(key) ? [key] : [];
  if (owners.length === 0) return [];
  const { sources, unseen } = patternSource(outer, ctx.ancestors[ctx.ancestors.length - 3]);
  return unseen || sources.some((source) => mayBeGlobalObject(source, ctx)) ? owners : [];
}

function patternHits(pattern: ObjectPattern, entries: readonly NamespaceEntry[], ctx: WalkContext): NamespaceHit[] {
  const { sources, unseen } = patternSource(pattern, ctx.parent);
  const values = sources.flatMap((source) => ctx.values.valueOf(source));
  const untyped = unseen || values.some(isUntyped);
  // `var { values } = Object`: an enumerator taken by destructuring (enumeratorTaken).
  const owners = [
    ...sources.map((source) => ownerOf(source, ctx)).filter((owner): owner is string => owner !== undefined && OWNERS.has(owner)),
    ...nestedOwners(pattern, ctx),
  ];
  const hits: NamespaceHit[] = [];
  for (const property of pattern.properties) {
    const key = property.type === "RestElement" ? null : property.computed ? (ctx.values.stringOf(property.key) ?? null) : keyName(property.key);
    const at = property.type === "RestElement" ? property : property.key;
    const taken =
      property.type === "RestElement"
        ? undefined
        : key === null
          ? `${owners[0]}[…]`
          : owners.map((owner) => `${owner}.${key}`).find((name) => ENUMERATORS.has(name));
    for (const entry of entries) {
      if (key === entry.prefix) {
        hits.push(
          hit(
            entry,
            at,
            positionOf(at),
            key,
            `Destructuring takes the namespace ${entry.prefix} as a value, so the analyzer cannot follow which of its members runs, and any of them ${entry.effect}.`,
          ),
        );
        continue;
      }
      if (owners.length > 0 && taken !== undefined) {
        hits.push(
          hit(
            entry,
            at,
            positionOf(at),
            taken,
            `Destructuring takes ${taken}, which hands out an object's members, so the analyzer cannot follow which object's members it hands out; in a script that names ${entry.prefix}, a member of one of its objects ${entry.effect}.`,
          ),
        );
        continue;
      }
      const classes = classesOf(values, entry);
      if (classes.length === 0 && !untyped) continue;
      const owner = untyped ? `a value that may be an object of ${entry.prefix}` : `an object of ${classes.join(" or ")}`;
      if (property.type === "RestElement") {
        hits.push(hit(entry, at, positionOf(at), "…", `Destructuring takes every member of ${owner} into a rest element, and any of them ${entry.effect}.`));
      } else if (key === null) {
        hits.push(
          hit(entry, at, positionOf(at), "[…]", `Destructuring takes a member of ${owner} by a name the analyzer cannot read; that member ${entry.effect}.`),
        );
      } else if (
        classes.length > 0
          ? namespaceWordIn(entry, key) && (untyped || !classes.every((cls) => documentedRead(cls, key)))
          : namespaceTokenWordIn(entry, key) && !ECMASCRIPT_METHODS.has(key)
      ) {
        hits.push(hit(entry, at, positionOf(at), key, `Destructuring takes ${key} from ${owner}, and its name says it ${entry.effect}, so it counts as that.`));
      }
    }
  }
  return hits;
}

/** A member the catalogue lists for the class with no effect of its own (`setScheduleSysId`). */
function documentedRead(cls: string, member: string): boolean {
  const rows = lookupMethod(cls, member);
  return rows.length > 0 && rows.every((row) => row.rule === null);
}

function keyName(key: AnyNode): string | null {
  if (key.type === "Identifier") return key.name;
  if (key.type === "Literal" && (typeof key.value === "string" || typeof key.value === "number")) return String(key.value);
  return null;
}

// ---------------------------------------------------------------------------------------

function hit(entry: NamespaceEntry, node: AnyNode, position: Position, what: string, message: string): NamespaceHit {
  return { entry, node, position, what, message };
}

/** A short rendering of an expression: a dotted name, `this`, or nothing. */
function sourceText(node: AnyNode): string {
  if (node.type === "Identifier") return node.name;
  if (node.type === "ThisExpression") return "this";
  if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
    const object = sourceText(node.object);
    return object && `${object}.${node.property.name}`;
  }
  return "";
}

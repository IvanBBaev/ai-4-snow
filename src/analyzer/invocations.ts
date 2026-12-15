// The methods a script runs, however a call is written (FIX-106). Pure: no I/O.
//
// `gr.update()` names its method and its record. The same method also runs as a template's tag
// (FIX-070), through `gr.update.call(gr)`, `gr.update.apply(gr, [])`, `gr.update.bind(gr)()` and
// `Reflect.apply(gr.update, gr, [])`, and each of these through variables the method is kept in
// (`var save = gr.update; save.call(gr)`). `methodRuns` reads them all into one shape: the member
// that names the method, the value it runs on, and its arguments.
//
// What it does not follow (a method put into an object or an array, handed to other code, or past
// its bounds) runs somewhere the analyzer does not see: `takenMethod` finds the members whose
// method may, so that the write rules count them as the write where they are taken (fail closed).

import type { AnyNode, Identifier, MemberExpression } from "../../vendor/acorn/acorn.mjs";
import { childrenOf, isCalled, staticPropertyName, unwrap, valueFlow, type CallNode } from "./ast.js";
import type { Binding, ScopeAnalysis } from "./scope.js";
import { aliasedGlobalName, globalName, type Values } from "./values.js";

/** The methods one value may be; past it the rest is not read. */
export const MAX_TAKEN = 16;
/** How deep an expression, a chain of variables or a chain of binds is followed. */
export const MAX_DEPTH = 32;
/** The expressions read for one variable or call; past it the rest is not read. */
const MAX_READS = 1000;
/** The uses followed for one taken method; past it the method is not followed. */
const MAX_USES = 256;

/** The arguments kept for a bound method. Most rules read the first ones only; one that reads them all asks for `cut`. */
const MAX_BOUND_ARGS = 8;

/** What the resolution needs; a rule's walk context satisfies it. */
export interface InvocationContext {
  readonly scopes: ScopeAnalysis;
  readonly values: Values;
}

/** An argument of a run; undefined for one the analyzer does not see. */
export type Argument = AnyNode | undefined;

/** One method a call runs. */
export interface MethodRun {
  /** The member that names the method: the `gr.update` of `gr.update.call(gr)`. */
  readonly member: MemberExpression;
  /** Where the run is reported: the method's name, or the call's own when the method is named elsewhere. */
  readonly at: AnyNode;
  /** The value the method runs on (its `this`); undefined when the analyzer cannot tell. */
  readonly on: AnyNode | undefined;
  /** The arguments, in order. One the analyzer does not see is undefined, or missing. */
  readonly args: readonly Argument[];
  /** True when the method does not run through a call or a tag of the member itself. */
  readonly detached: boolean;
  /** True when the method is bound with arguments that `args` leaves out: more than MAX_BOUND_ARGS, or in a spread. */
  readonly cut: boolean;
}

/** A method taken as a value, and what `.bind` gave it. */
interface Taken {
  readonly member: MemberExpression;
  readonly bound?: { readonly on: AnyNode | undefined; readonly args: readonly Argument[]; readonly cut: boolean };
}

/**
 * The methods a value may be; `more` when a bound stopped the reading, so that it may be another,
 * and `rebound` when one of them may be bound with more arguments than were read.
 */
interface TakenSet {
  readonly methods: readonly Taken[];
  readonly more: boolean;
  readonly rebound: boolean;
}

const NOTHING: TakenSet = { methods: [], more: false, rebound: false };
const UNREAD: TakenSet = { methods: [], more: true, rebound: false };

interface Resolved {
  readonly bindings: Map<Binding, TakenSet>;
  /** The variables being read, to stop at a cycle (`a = b; b = a`). */
  readonly open: Set<Binding>;
  /** The cycles met so far, and the expressions read for the outermost variable. */
  cycles: number;
  reads: number;
  readonly runs: Map<AnyNode, readonly MethodRun[]>;
  /** The calls whose methods, or their arguments, are not read completely. */
  readonly partial: Set<AnyNode>;
  /** The ones of them that may run a method that was not read. */
  readonly others: Set<AnyNode>;
  /** The places that read each variable, without the ones that write it. */
  readonly uses: Map<Binding, readonly Identifier[]>;
  parents?: WeakMap<AnyNode, AnyNode>;
}

/** The resolution of each analysis (one `Values` per walk), so that each node is read once. */
const resolutions = new WeakMap<Values, Resolved>();

function resolvedOf(ctx: InvocationContext): Resolved {
  let found = resolutions.get(ctx.values);
  if (!found) {
    found = { bindings: new Map(), open: new Set(), cycles: 0, reads: 0, runs: new Map(), partial: new Set(), others: new Set(), uses: new Map() };
    resolutions.set(ctx.values, found);
  }
  return found;
}

/** The name of a member: an identifier, a literal key or a key that is a known string. */
export function memberNameOf(member: MemberExpression, values: Values): string | undefined {
  return staticPropertyName(member) ?? (member.computed ? values.stringOf(member.property) : undefined);
}

/** True for `Reflect.apply`, through an alias of either too. */
export function isReflectApply(callee: AnyNode, ctx: InvocationContext): boolean {
  if (callee.type === "MemberExpression") {
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    return (owner === "Reflect" || owner === "global.Reflect") && memberNameOf(callee, ctx.values) === "apply";
  }
  const name = aliasedGlobalName(callee, ctx.scopes);
  return name === "Reflect.apply" || name === "global.Reflect.apply";
}

/** Arguments the analyzer does not see, as many as a rule may read: what a later call adds comes after them. */
const UNSEEN: readonly Argument[] = new Array<Argument>(MAX_BOUND_ARGS).fill(undefined);

/** The arguments from `from` on, as far as the analyzer sees them: a spread hides its own and what follows. */
export function argumentsFrom(args: ReadonlyArray<AnyNode | null>, from: number): Argument[] {
  const spread = args.findIndex((arg) => arg?.type === "SpreadElement");
  const seen = (spread < 0 ? args : args.slice(0, spread)).slice(from).map((arg): Argument => arg ?? undefined);
  return spread < 0 ? seen : [...seen, ...UNSEEN];
}

/** A bound method's arguments, then the ones its call gives. */
const joined = (bound: readonly Argument[], rest: readonly Argument[]): readonly Argument[] => [
  ...bound.slice(0, MAX_BOUND_ARGS),
  ...rest.slice(0, Math.max(0, MAX_BOUND_ARGS - bound.length)),
];

/** The arguments of a list given to `.apply` or `Reflect.apply`: an array literal's elements. */
function argumentList(list: Argument): readonly Argument[] {
  const array = list && unwrap(list);
  return array?.type === "ArrayExpression" ? argumentsFrom(array.elements, 0) : UNSEEN;
}

/** The methods of every set in `sets`, each method that is not bound once. */
function union(sets: readonly TakenSet[]): TakenSet {
  const methods: Taken[] = [];
  const unbound = new Set<AnyNode>();
  let more = false;
  let rebound = false;
  for (const set of sets) {
    more ||= set.more;
    rebound ||= set.rebound;
    for (const taken of set.methods) {
      if (!taken.bound && unbound.has(taken.member)) continue;
      if (!taken.bound) unbound.add(taken.member);
      if (methods.length >= MAX_TAKEN) return { methods, more: true, rebound };
      methods.push(taken);
    }
  }
  return { methods, more, rebound };
}

/** The methods the value of `expr` may be. */
function takenBy(expr: AnyNode, ctx: InvocationContext, depth = 0): TakenSet {
  const resolved = resolvedOf(ctx);
  if (depth > MAX_DEPTH || ++resolved.reads > MAX_READS) return UNREAD;
  const e = unwrap(expr);
  const next = (node: AnyNode): TakenSet => takenBy(node, ctx, depth + 1);
  switch (e.type) {
    case "MemberExpression":
      return { methods: [{ member: e }], more: false, rebound: false };
    case "Identifier": {
      const binding = ctx.scopes.resolve(e);
      return binding ? takenInto(binding, ctx, depth) : NOTHING;
    }
    case "SequenceExpression":
      return next(e.expressions[e.expressions.length - 1]!);
    case "AssignmentExpression":
      return e.operator === "=" ? next(e.right) : NOTHING;
    case "ConditionalExpression":
      return union([next(e.consequent), next(e.alternate)]);
    case "LogicalExpression":
      return union([next(e.left), next(e.right)]);
    case "CallExpression": {
      const callee = unwrap(e.callee);
      if (callee.type !== "MemberExpression" || memberNameOf(callee, ctx.values) !== "bind") return NOTHING;
      const on = argumentsFrom(e.arguments, 0)[0];
      const args = argumentsFrom(e.arguments, 1);
      const spread = e.arguments.some((arg) => arg.type === "SpreadElement");
      const { cycles } = resolved;
      const { methods, more, rebound } = next(callee.object);
      return {
        // A bound method keeps its first `this`; a later bind only adds arguments.
        methods: methods.map(({ member, bound }): Taken => {
          const before = bound?.args ?? [];
          const cut = bound?.cut === true || spread || before.length + args.length > MAX_BOUND_ARGS;
          return { member, bound: { on: bound ? bound.on : on, args: joined(before, args), cut } };
        }),
        // A method bound again and again in a cycle (`f = f.bind(gr, x)`) has more arguments than one turn gives it.
        more,
        rebound: rebound || cycles !== resolved.cycles,
      };
    }
    default:
      return NOTHING;
  }
}

/** The methods written to a variable. */
function takenInto(binding: Binding, ctx: InvocationContext, depth: number): TakenSet {
  const resolved = resolvedOf(ctx);
  const { bindings, open } = resolved;
  const known = bindings.get(binding);
  if (known) return known;
  if (open.has(binding)) {
    resolved.cycles++;
    return NOTHING;
  }
  const outermost = open.size === 0;
  if (outermost) resolved.reads = 0;
  const { cycles } = resolved;
  open.add(binding);
  const sets: TakenSet[] = [];
  for (const d of binding.definitions) {
    if ((d.kind !== "init" && d.kind !== "assign") || !d.value) continue;
    const set = takenBy(d.value, ctx, outermost ? 0 : depth + 1);
    sets.push(set);
    if (set.more) break;
  }
  open.delete(binding);
  const found = union(sets);
  // What a cycle or a bound cut short depends on where the reading began: only the outermost variable's is kept.
  if (outermost || (cycles === resolved.cycles && !found.more)) bindings.set(binding, found);
  return found;
}

/**
 * The methods a call, or a template through its tag, runs: the member it calls by its name, else
 * the one `.call`, `.apply` or `Reflect.apply` runs, a bound one, or one kept in a variable. Empty
 * when the analyzer sees none.
 */
export function methodRuns(node: CallNode, ctx: InvocationContext): readonly MethodRun[] {
  const { runs } = resolvedOf(ctx);
  const known = runs.get(node);
  if (known) return known;
  const found = findRuns(node, ctx);
  runs.set(node, found);
  return found;
}

/** True when `node` may run a method that the analyzer did not read. */
export function runsOthers(node: CallNode, ctx: InvocationContext): boolean {
  methodRuns(node, ctx);
  return resolvedOf(ctx).others.has(node);
}

/** True when the analyzer did not read every method `node` may run, or every way it is bound. */
function runsPartly(node: CallNode, ctx: InvocationContext): boolean {
  methodRuns(node, ctx);
  return resolvedOf(ctx).partial.has(node);
}

function findRuns(node: CallNode, ctx: InvocationContext): MethodRun[] {
  const resolved = resolvedOf(ctx);
  resolved.reads = 0;
  const called = unwrap(node.type === "CallExpression" ? node.callee : node.tag);
  // A tag's first argument is the list of the template's strings.
  const args: readonly AnyNode[] = node.type === "CallExpression" ? node.arguments : [];
  const given = node.type === "CallExpression" ? argumentsFrom(args, 0) : [undefined, ...node.quasi.expressions];
  const name = called.type === "MemberExpression" ? called.property : called;
  const run = (t: Taken, on: AnyNode | undefined, rest: readonly Argument[]): MethodRun => ({
    member: t.member,
    at: t.member.start >= node.start && t.member.end <= node.end ? t.member.property : name,
    on: t.bound ? t.bound.on : on,
    args: t.bound ? joined(t.bound.args, rest) : rest,
    detached: true,
    cut: t.bound?.cut === true,
  });
  /** The runs of what `expr` may be, and of its methods on any value when some of it is not read (fail closed). */
  const runsOf = (expr: AnyNode, on: AnyNode | undefined, rest: readonly Argument[]): MethodRun[] => {
    const { methods, more, rebound } = takenBy(expr, ctx);
    const runs = methods.map((t) => run(t, on, rest));
    if (!more && !rebound) return runs;
    if (more) resolved.others.add(node);
    resolved.partial.add(node);
    const members = new Set(methods.map((t) => t.member));
    return [...runs, ...[...members].map((member) => run({ member, bound: { on: undefined, args: UNSEEN, cut: true } }, undefined, UNSEEN))];
  };
  if (isReflectApply(called, ctx)) {
    const [method, on, list] = given;
    return method && node.type === "CallExpression" ? runsOf(method, on, argumentList(list)) : [];
  }
  if (called.type !== "MemberExpression") return runsOf(called, undefined, given);
  const direct: MethodRun = { member: called, at: called.property, on: called.object, args: given, detached: false, cut: false };
  const method = memberNameOf(called, ctx.values);
  if (method !== "call" && method !== "apply") return [direct];
  const on = node.type === "CallExpression" ? given[0] : undefined;
  const rest = node.type !== "CallExpression" ? UNSEEN : method === "call" ? given.slice(1) : argumentList(given[1]);
  return [direct, ...runsOf(called.object, on, rest)];
}

// ---------------------------------------------------------------------------------------
// Methods taken without a call the analyzer reads

/** What becomes of a taken method: runs `methodRuns` reads, calls it does not, and other code it reaches. */
interface Uses {
  runs: boolean;
  calls: boolean;
  /** Its own `.call`, `.apply` or `.bind` is taken without a call (`gr.update.call.call(…)`). */
  borrowed: boolean;
  lost: boolean;
}

function parentsOf(program: AnyNode, resolved: Resolved): WeakMap<AnyNode, AnyNode> {
  if (resolved.parents) return resolved.parents;
  const parents = new WeakMap<AnyNode, AnyNode>();
  const stack: AnyNode[] = [program];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const child of childrenOf(node)) {
      parents.set(child.node, node);
      stack.push(child.node);
    }
  }
  return (resolved.parents = parents);
}

function readsOf(binding: Binding, resolved: Resolved): readonly Identifier[] {
  let reads = resolved.uses.get(binding);
  if (!reads) {
    const written = new Set<Identifier>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    resolved.uses.set(binding, (reads = binding.references.filter((reference) => !written.has(reference))));
  }
  return reads;
}

/** Follows the value of `member`, a method of some object, to where it is called. */
function usesOf(member: MemberExpression, ctx: InvocationContext & { readonly program: AnyNode }): Uses {
  const resolved = resolvedOf(ctx);
  const parents = parentsOf(ctx.program, resolved);
  const uses: Uses = { runs: false, calls: false, borrowed: false, lost: false };
  const seen = new Set<Binding>();
  const queue: AnyNode[] = [member];
  const called = (call: CallNode): void => {
    const read = methodRuns(call, ctx).some((run) => run.member === member);
    if (read) uses.runs = true;
    if (!read || runsPartly(call, ctx)) uses.calls = true;
  };
  const stored = (target: AnyNode): void => {
    const binding = target.type === "Identifier" ? ctx.scopes.resolve(target) : undefined;
    // A global of the script is seen by other code too.
    if (!binding || binding.kind === "implicit") uses.lost = true;
    if (!binding || seen.has(binding)) return;
    seen.add(binding);
    const reads = readsOf(binding, resolved);
    if (reads.length > MAX_USES) uses.calls = uses.lost = true;
    else queue.push(...reads);
  };
  let steps = 0;
  for (let node = queue.pop(); node; node = queue.pop()) {
    for (let child: AnyNode = node; ;) {
      // Past the bound it may run anywhere (fail closed).
      if (++steps > MAX_USES) return { ...uses, calls: true, lost: true };
      const p = parents.get(child);
      if (!p) break;
      if (passesOn(p, child)) child = p;
      else if (p.type === "SequenceExpression") break;
      else if (p.type === "VariableDeclarator") {
        stored(p.id);
        break;
      } else if (p.type === "AssignmentExpression" && p.operator === "=" && p.right === child) {
        stored(p.left);
        child = p;
      } else if (p.type === "TaggedTemplateExpression" || (p.type === "CallExpression" && p.callee === child)) {
        called(p);
        break;
      } else if (p.type === "CallExpression" && p.arguments[0] === child && isReflectApply(unwrap(p.callee), ctx)) {
        called(p);
        break;
      } else if (p.type === "MemberExpression" && p.object === child) {
        // `.call(…)`, `.apply(…)`, or a `.bind(…)` whose value goes on; anything else read off the method is lost.
        const name = memberNameOf(p, ctx.values);
        let outer: AnyNode = p;
        let call = parents.get(outer);
        while (call && unwrap(call) !== call) {
          outer = call;
          call = parents.get(outer);
        }
        const calls = (call?.type === "CallExpression" && call.callee === outer) || (call?.type === "TaggedTemplateExpression" && call.tag === outer);
        const own = name === "call" || name === "apply" || name === "bind";
        if (!calls || !own) {
          uses.lost = true;
          if (own) uses.borrowed = true;
          break;
        }
        if (name !== "bind" || call!.type !== "CallExpression") {
          called(call as CallNode);
          break;
        }
        child = call!;
      } else {
        // A test or a statement only reads it; any other place hands it on.
        const read =
          p.type === "ExpressionStatement" ||
          p.type === "IfStatement" ||
          p.type === "ConditionalExpression" ||
          p.type === "WhileStatement" ||
          p.type === "DoWhileStatement" ||
          p.type === "ForStatement" ||
          p.type === "UnaryExpression" ||
          p.type === "BinaryExpression";
        if (!read) uses.lost = true;
        break;
      }
    }
  }
  return uses;
}

/** True when the value of `parent` may be the one of its child `child`: in parentheses, an optional chain, `||`, `?:` or a sequence. */
const passesOn = (parent: AnyNode, child: AnyNode): boolean =>
  parent.type === "ChainExpression" ||
  parent.type === "ParenthesizedExpression" ||
  parent.type === "LogicalExpression" ||
  (parent.type === "ConditionalExpression" && parent.test !== child) ||
  (parent.type === "SequenceExpression" && parent.expressions[parent.expressions.length - 1] === child);

/**
 * Where a member taken without a call goes: {@link valueFlow}, which reads a method's name with the
 * values; or `escaped`, where `valueFlow` sees a plain read: the object of a method that is called
 * (`gr.update.valueOf()`, `(0, gr.update)[k](gr)`), a thrown value or a class field. A method of an
 * object the analyzer knows is handed on there; under the same name an unknown object may hold a
 * list (`opts.insert.push(row)`).
 */
export function takenFlow(
  member: MemberExpression,
  ctx: InvocationContext & { readonly ancestors: readonly AnyNode[] },
): "stored" | "function" | "escaped" | undefined {
  // Read once: the walk's context copies its ancestors at each read.
  const { ancestors } = ctx;
  const flow = valueFlow(member, ancestors, (m) => memberNameOf(m, ctx.values));
  if (flow !== undefined) return flow;
  let child: AnyNode = member;
  let i = ancestors.length - 1;
  for (; i >= 0 && passesOn(ancestors[i]!, child); i--) child = ancestors[i]!;
  const p = ancestors[i];
  if (p?.type === "ThrowStatement" || (p?.type === "PropertyDefinition" && p.value === child)) return "escaped";
  if (p?.type !== "MemberExpression" || p.object !== child) return undefined;
  return isCalled(p, ancestors.slice(0, i)) ? "escaped" : undefined;
}

/**
 * True when the method of `member` reaches a call that `methodRuns` does not read completely: past a
 * bound, bound again into its own variable, or through its own `.call`, `.apply` or `.bind` taken as
 * a value. What it is given there may be anything. A method handed to other code is not one of these.
 */
export function runsUnread(member: MemberExpression, ctx: InvocationContext & { readonly program: AnyNode }): boolean {
  const { calls, borrowed } = usesOf(member, ctx);
  return calls || borrowed;
}

/**
 * True when `member`, a method that is not called by its name there, may run where `methodRuns`
 * does not see it: it is handed to other code, put into an object or an array, or kept in a
 * variable some use of which the analyzer does not read. `typed` says that the analyzer knows the
 * member's object; an untyped one's member kept in a variable counts only when that is called, as
 * EXEC-DYNAMIC-MEMBER counts it (a property of the script's own object may have any name).
 */
export function takenMethod(
  member: MemberExpression,
  typed: boolean,
  ctx: InvocationContext & { readonly program: AnyNode; readonly ancestors: readonly AnyNode[] },
): boolean {
  const flow = takenFlow(member, ctx);
  if (flow === undefined || (flow === "escaped" && !typed)) return false;
  const uses = usesOf(member, ctx);
  if (typed || flow === "function") return uses.lost || uses.calls || !uses.runs;
  return uses.calls;
}

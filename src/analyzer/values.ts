// Abstract values (reviews/07 §5.2): what a receiver is, for the rules. Pure: no I/O.
//
// Flow-insensitive, per binding, with union types: a binding's value is the union of
// the values of every write to it. Anything the evaluator cannot type is `Unknown`, so
// a write-method name on it is flagged (fail closed); an array or object literal is
// `Plain`, so a write-method name on it is ignored.

import type { AnyNode, NewExpression, TemplateLiteral } from "../../vendor/acorn/acorn.mjs";
import { calledMember, childrenOf, staticPropertyName, unwrap, type CallNode } from "./ast.js";
import glideApiData from "./data/glide-api.json" with { type: "json" };
import { isHelper, mayHoldOther, mayReplaceHelper, mayReplaceTable } from "./helper-alias.js";
import { COUNT_HELPER, helperRun, TABLE_HELPER, type HelperRun } from "./helper-runs.js";
import { createResolver } from "./resolve.js";
import type { Binding, ScopeAnalysis } from "./scope.js";
import { isOwnStep, replacesMembers } from "./tag-results.js";

export type GlideRecordClass = "GlideRecord" | "GlideRecordSecure" | "GlideAggregate";

/**
 * `tagged` marks what a template's tag returned, or `table` called on a variable that holds `A4S`
 * (FIX-089), and what is read from it: the analyzer gives it the type its call has, but does not rely
 * on it ({@link mayBeOther}, FIX-108). Two marks beside it tell a record of the helper that holds the
 * unknown value beside it, and what is read from it: that value stands for it, so beside it the
 * unknown value takes no place in a union ({@link union}). `doubted` marks an alias's record where the
 * script may have replaced the helper (FIX-089), and a tag's where it may have replaced the function
 * the tag runs (FIX-108); `taken` marks the helper's in a form the analyzer follows from its function
 * (FIX-142). Past the bound a union drops the taken records first, then the doubted ones (FIX-197).
 * `handed` marks a declared alias's record, and what is read from it, where the script gives `A4S` to
 * a name it does not declare and calls code the analyzer does not see (FIX-227), and the record of an
 * alias that may not hold `A4S` where it is read (FIX-140, FIX-201): no unknown value is
 * beside it, and every rule judges it as before, but no check or limit of it vouches for anything.
 */
export type AbstractValue =
  /** A GlideRecord-like object; `table` is null when it is not a known string. */
  | { kind: "GR"; class: GlideRecordClass; table: string | null; tagged?: true; taken?: true; doubted?: true; handed?: true; many?: true }
  /** A GlideQuery and the methods called on it so far (one run by a tag is marked, {@link tagStep}); the terminal call decides the effect. `tagged`: a tag made the query or ran a step. */
  | { kind: "GQ"; table: string | null; chain: readonly string[]; tagged?: true; many?: true }
  /** A field of a GR; a dot-walk through a reference extends `path`. `field` is `path` joined by dots. */
  | { kind: "Element"; table: string | null; field: string; path: readonly string[]; tagged?: true; taken?: true; doubted?: true; handed?: true }
  | { kind: "User"; tagged?: true }
  | { kind: "Session"; tagged?: true }
  /**
   * An instance of another platform class, by its qualified name (`sn_ws.RESTMessageV2`). For a
   * class whose constructor names a table (the catalogue's `tableArg`, `new TableUtils('x')`),
   * `table` is that table, null when not a known string; other classes have none.
   */
  | { kind: "Class"; name: string; table?: string | null }
  | { kind: "Str"; value: string }
  /** An array or object literal. */
  | { kind: "Plain" }
  /**
   * Anything; `doubt`: what the wrapper's `A4S.table` may give besides its record ({@link DOUBT});
   * `crowd`: the records and queries a union let go past its bound ({@link crowded}).
   */
  | { kind: "Unknown"; doubt?: true; crowd?: readonly AbstractValue[] };

/** A union of abstract values; never empty. */
export type ValueSet = readonly AbstractValue[];

export const UNKNOWN: AbstractValue = Object.freeze({ kind: "Unknown" });

/**
 * What a call of `A4S.table` itself gives besides its record where the helper may not be the
 * wrapper's: the script may replace it, hand `A4S` to code the analyzer does not see or re-point the
 * class it makes the record with, or `--raw` sends no wrapper (FIX-141). Anything: every rule that
 * trusts a type reads it as `Unknown`. A rule that only adds findings on a record reads past it
 * ({@link likely}), so it judges the record as where the helper is the wrapper's.
 */
export const DOUBT: AbstractValue = Object.freeze({ kind: "Unknown", doubt: true });

/** True for {@link DOUBT}. */
const isDoubt = (value: AbstractValue): boolean => value.kind === "Unknown" && value.doubt === true;

/**
 * `values` without {@link DOUBT}: what the wrapper's helper gives when it is the wrapper's. Only for
 * a rule that only adds findings on a record or a field it reads and lets nothing rely on it (a
 * value's kind for a correctness finding, the table a finding names); a rule that trusts a type
 * reads the values whole, and one that exempts on a record reads {@link orAnything}.
 */
export function likely(values: ValueSet): ValueSet {
  if (!values.some(isDoubt)) return values;
  const kept = values.filter((v) => !isDoubt(v));
  return kept.length > 0 ? kept : [UNKNOWN];
}

const crowdOf = (value: AbstractValue): readonly AbstractValue[] => (value.kind === "Unknown" && value.crowd) || [];

/** What {@link orAnything} reads a union with a crowd as; one is asked for by many rules. */
const opened = new WeakMap<ValueSet, ValueSet>();

/**
 * `values` with {@link DOUBT} read as FIX-142's "a record or anything": each value beside it marked
 * as one the analyzer does not rely on ({@link mayBeOther}), with the unknown value in its place. For
 * the rules that judge such a record but let no check of it vouch for anything (FIX-142's guards):
 * the KB and PERF rules and the record tracker (FIX-141). The records and queries a union let go past
 * its bound are read so too: any other rule reads the unknown value that stands for them (FIX-242).
 */
export function orAnything(values: ValueSet): ValueSet {
  const crowd = values.flatMap(crowdOf);
  if (crowd.length === 0 && !values.some(isDoubt)) return values;
  const known = opened.get(values);
  if (known) return known;
  const read = new Map<string, AbstractValue>();
  for (const v of [...values, ...crowd]) {
    if (v.kind === "Unknown") continue;
    const marked = MARKABLE.has(v.kind) && !mayBeOther(v) ? ({ ...v, tagged: true } as AbstractValue) : v;
    read.set(describeValue(marked), marked);
  }
  const all = [...read.values(), UNKNOWN];
  opened.set(values, all);
  return all;
}

/**
 * {@link orAnything}, also of a `handed` record (FIX-227): the unknown value beside it, so that no
 * check of it vouches for a table or a field. Only for the call of such a check (walk.ts
 * `readsLikely`): elsewhere a finding may need every value to be a record, and would be lost.
 */
export function orAnythingHanded(values: ValueSet): ValueSet {
  const read = orAnything(values);
  return read.some((v) => v.kind === "GR" && isHanded(v)) && !read.some((v) => v.kind === "Unknown") ? [...read, UNKNOWN] : read;
}

/** The kinds of value that carry the mark of one the analyzer does not rely on. */
const MARKABLE: ReadonlySet<AbstractValue["kind"]> = new Set(["GR", "GQ", "Element", "User", "Session"]);

/** Unions larger than this collapse to `Unknown`, which keeps their records and queries ({@link crowded}). */
export const MAX_UNION = 16;

/** The methods whose value depends on their first argument (`evaluateCall`). */
const ARGUMENT_METHODS = new Set(["table", "parse", "getElement"]);

const GLIDE_RECORD_CLASSES = new Set<string>(["GlideRecord", "GlideRecordSecure", "GlideAggregate"]);

const TAG_MARK = "``";
/** The mark of a taken helper's record in {@link describeValue}: it is no value of the same type a tag or an alias gives. */
const TAKEN_MARK = "``taken:";
/** The mark of a record in doubt beside the unknown value in {@link describeValue}: it is neither a taken helper's nor one a tag or an alias gives alone. */
const DOUBTED_MARK = "``doubted:";
/** The mark of an alias's record that vouches for nothing in {@link describeValue}. */
const HANDED_MARK = "``handed:";

/**
 * True for a value whose type holds only if the platform's own function made it, which the script may
 * have kept from running in a way the analyzer does not see. The never list, and a method the type
 * does not have, are judged as if the value might be anything (fail closed, FIX-108).
 */
export const mayBeOther = (value: AbstractValue): boolean => "tagged" in value && value.tagged === true;

/** True for the record of a helper in a form that holds the unknown value beside it, and what is read from it (FIX-142). */
export const isTaken = (value: AbstractValue): boolean => "taken" in value && value.taken === true;

/** True for an alias's or a tag's record in doubt that holds the unknown value beside it, and what is read from it (FIX-197). */
export const isDoubted = (value: AbstractValue): boolean => "doubted" in value && value.doubted === true;

/** True for a declared alias's record where code the analyzer does not see may have reached the helper through an undeclared name (FIX-227), for the record of an alias that may not hold `A4S` (FIX-201), and for what is read from either. */
export const isHanded = (value: AbstractValue): boolean => "handed" in value && value.handed === true;

/** A value the analyzer cannot type, or whose type it does not rely on. */
export const isUntyped = (value: AbstractValue): boolean => value.kind === "Unknown" || mayBeOther(value);

/** The catalogue's classes whose constructor names a table (`tableArg`), by the argument that holds it (B-035). */
const CONSTRUCTOR_TABLES: ReadonlyMap<string, number> = new Map(
  (glideApiData as { classes: Array<{ name: string; tableArg?: number }> }).classes.flatMap((c) =>
    c.tableArg === undefined ? [] : [[c.name, c.tableArg] as const],
  ),
);

/** A short, stable rendering, e.g. `GR{GlideRecord,incident}` or `Str{"active=true"}`. */
export function describeValue(value: AbstractValue): string {
  const table = (t: string | null): string => ("many" in value && value.many ? "*" : (t ?? "?"));
  const mark = isTaken(value) ? TAKEN_MARK : isDoubted(value) ? DOUBTED_MARK : isHanded(value) ? HANDED_MARK : mayBeOther(value) ? TAG_MARK : "";
  switch (value.kind) {
    case "GR":
      return `GR{${mark}${value.class},${table(value.table)}}`;
    case "GQ":
      return `GQ{${mark}${table(value.table)}${value.chain.map((m) => `.${m}`).join("")}}`;
    case "Element":
      return `Element{${mark}${table(value.table)},${value.field}}`;
    case "Class":
      return value.table === undefined ? `Class{${value.name}}` : `Class{${value.name},${table(value.table)}}`;
    case "Str":
      return `Str{${JSON.stringify(value.value)}}`;
    case "User":
    case "Session":
      return mark ? `${value.kind}{${mark}}` : value.kind;
    case "Plain":
      return value.kind;
    case "Unknown":
      return value.doubt ? "?helper" : "?";
  }
}

type Mark = { tagged?: true; taken?: true; doubted?: true; handed?: true };
const TAGGED: Mark = { tagged: true };
const TAKEN: Mark = { tagged: true, taken: true };
const DOUBTED: Mark = { tagged: true, doubted: true };
const HANDED: Mark = { tagged: true, handed: true };
/** The mark of a value, for what is read from it; a tag's too keeps the mark of a helper's record (FIX-142, FIX-197). */
const markOf = (value: AbstractValue): Mark =>
  isTaken(value) ? TAKEN : isDoubted(value) ? DOUBTED : isHanded(value) ? HANDED : mayBeOther(value) ? TAGGED : {};
/** A record or a field of a tag in doubt, marked so that the unknown value beside it takes no place in a union (FIX-197). */
const markedInDoubt = (value: AbstractValue): AbstractValue =>
  (value.kind === "GR" || value.kind === "Element") && !isTaken(value) && !isDoubted(value) ? { ...value, ...DOUBTED } : value;

/** The step of a chain that a tag runs: what it filters is not read, so it is not the step its call is (FIX-108). */
const tagStep = (method: string): string => `${method}${TAG_MARK}`;

/** The method a step of a chain runs, and whether a tag runs it. */
export function chainStep(step: string): { method: string; tagged: boolean } {
  const tagged = step.endsWith(TAG_MARK);
  return { method: tagged ? step.slice(0, -TAG_MARK.length) : step, tagged };
}

/** True when `value` is `of` with more calls on it (a GlideQuery) or a longer path (a field). */
function extendsValue(value: AbstractValue, of: AbstractValue): boolean {
  if (value.kind === "GQ" && of.kind === "GQ") {
    return (
      value.table === of.table && value.tagged === of.tagged && value.chain.length > of.chain.length && of.chain.every((method, i) => method === value.chain[i])
    );
  }
  if (value.kind === "Element" && of.kind === "Element") {
    return (
      value.table === of.table &&
      value.tagged === of.tagged &&
      value.taken === of.taken &&
      value.doubted === of.doubted &&
      value.handed === of.handed &&
      value.path.length > of.path.length &&
      of.path.every((name, i) => name === value.path[i])
    );
  }
  return false;
}

/** True for a record of the helper that holds the unknown value beside it, which stands for it ({@link shed}). */
const standsBeside = (value: AbstractValue): boolean => isTaken(value) || isDoubted(value);

/**
 * `values`, more than `room`, cut to it in their order. Beside the records of the helper that hold the
 * unknown value, that value stands for them and takes none of their places, so they fit as many as
 * records of any other form do (FIX-197). Past the bound a taken form's records go first (FIX-142),
 * then an alias's or a tag's in doubt, and no other value goes. Undefined where none is such a record,
 * or the others fill the bound: then none of those records stays, so the unknown value takes a place
 * again, and the union is it alone, where it was before.
 */
function shed(values: readonly AbstractValue[], room: number): AbstractValue[] | undefined {
  if (!values.some(standsBeside)) return undefined;
  const others = values.filter((value) => !standsBeside(value) && value.kind !== "Unknown").length;
  if (others >= room) return undefined;
  let left = room - others;
  const kept = new Set<AbstractValue>();
  for (const first of [isDoubted, isTaken])
    for (const value of values)
      if (left > 0 && first(value) && !kept.has(value)) {
        kept.add(value);
        left--;
      }
  const out = values.filter((value) => !standsBeside(value) || kept.has(value));
  return out.some((value) => value.kind === "Unknown") ? out : [...out, UNKNOWN];
}

/** Records and queries an unknown value keeps; past it one value with `many` stands for the others. */
export const MAX_CROWD = 64;

/** True for a record or a query that stands for those a crowd has no place for: its table may be any one. */
export const isMany = (value: AbstractValue): boolean => (value.kind === "GR" || value.kind === "GQ") && value.many === true;

/** The value that stands for `value` where a crowd has no place for it. */
const manyOf = (value: AbstractValue): AbstractValue =>
  value.kind === "GR"
    ? { kind: "GR", class: value.class, table: null, tagged: true, many: true }
    : { kind: "GQ", table: null, chain: [], tagged: true, many: true };

/**
 * `values` with the records and queries among `dropped`, and those an unknown value among them keeps,
 * on its unknown value (FIX-242). It is still one that may be anything to every rule that trusts a
 * type; the rules that judge a record they do not rely on read them ({@link orAnything}). It keeps
 * {@link MAX_CROWD} of them, and no query of more steps than that, so a value costs the same however long
 * the script's choice or its queries are.
 */
function crowded(values: ValueSet, dropped: Iterable<AbstractValue>): ValueSet {
  const crowd = new Map<string, AbstractValue>();
  let kept = 0;
  const keep = (value: AbstractValue): void => {
    const key = describeValue(value);
    if (crowd.has(key)) return;
    if (!isMany(value) && (kept >= MAX_CROWD || (value.kind === "GQ" && value.chain.length > MAX_CROWD))) {
      const many = manyOf(value);
      crowd.set(describeValue(many), many);
      return;
    }
    if (!isMany(value)) kept++;
    crowd.set(key, value);
  };
  for (const value of dropped)
    if (value.kind === "GR" || value.kind === "GQ") keep(value);
    else crowdOf(value).forEach(keep);
  if (crowd.size === 0) return values;
  return [...values.filter((value) => value.kind !== "Unknown"), { kind: "Unknown", crowd: [...crowd.values()] }];
}

/**
 * Union of value sets, deduplicated, in first-seen order; collapses to `Unknown` past {@link MAX_UNION},
 * where it cannot first drop the records of the helper that hold the unknown value beside them
 * ({@link shed}: that value takes no place beside them). The unknown value keeps the records and queries
 * the union let go ({@link crowded}).
 */
export function union(...sets: ValueSet[]): ValueSet {
  const seen = new Map<string, AbstractValue>();
  const crowds: AbstractValue[] = [];
  for (const set of sets)
    for (const value of set) {
      if (crowdOf(value).length > 0) crowds.push(value);
      // A handed record beside the same one marked only as one that may be another value takes its place (FIX-227).
      const key = isHanded(value) ? describeValue(value).replace(HANDED_MARK, TAG_MARK) : describeValue(value);
      const known = seen.get(key);
      if (!known || (isHanded(value) && !isHanded(known))) seen.set(key, value);
    }
  // The doubt beside a record takes no record's place, and the unknown value holds it (FIX-141).
  if (seen.has("?") && seen.has("?helper")) seen.delete("?helper");
  // A record in doubt beside the same record marked only as one that may be another value is that record:
  // it takes one place, as before the mark, and the unknown value beside it still holds the doubt (FIX-197).
  for (const [key, value] of [...seen]) if (isDoubted(value) && seen.has(key.replace(DOUBTED_MARK, TAG_MARK))) seen.delete(key);
  if (seen.size === 0) return [UNKNOWN];
  const doubt = seen.has("?helper") ? 1 : 0;
  // Past the bound the unknown value `shed` keeps stands for the doubt too.
  if (seen.size - doubt > MAX_UNION) {
    const values = [...seen.values()].filter((value) => describeValue(value) !== "?helper");
    const kept = shed(values, MAX_UNION) ?? [UNKNOWN];
    const held = new Set(kept);
    return crowded(kept, [...crowds, ...values.filter((value) => !held.has(value))]);
  }
  return crowds.length > 0 ? crowded([...seen.values()], crowds) : [...seen.values()];
}

/** The values that stand for the records and queries of `next` that `held` does not have. */
function unseen(next: ValueSet, held: ValueSet): AbstractValue[] {
  const known = new Set([...held, ...held.flatMap(crowdOf)].map(describeValue));
  return [...next, ...next.flatMap(crowdOf)].filter((v) => (v.kind === "GR" || v.kind === "GQ") && !known.has(describeValue(v))).map(manyOf);
}

/** The rendering of a set's values, those its unknown value keeps apart from the others. */
const keysOf = (values: ValueSet): Set<string> =>
  new Set([...values.map(describeValue), ...values.flatMap(crowdOf).map((value) => `crowd:${describeValue(value)}`)]);

/** The parts a key of the global object is folded from, at most; a longer one names no global. */
const MAX_KEY_PARTS = 64;

/** The characters of such a key, at most: every name the catalogue knows is far shorter, and joined variables double. */
const MAX_KEY_LENGTH = 128;

const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;

const keyTexts = new WeakMap<Binding, string | undefined>();

/**
 * The text the key of a computed member always has: a string, strings joined by `+` or a template,
 * or a variable whose every write gives the same one; undefined for any other key.
 */
function keyText(key: AnyNode, scopes: ScopeAnalysis): string | undefined {
  let left = MAX_KEY_PARTS;
  const open = new Set<Binding>();
  const ofVariable = (binding: Binding): string | undefined => {
    if (keyTexts.has(binding)) return keyTexts.get(binding);
    if (open.has(binding)) return undefined;
    open.add(binding);
    let text: string | undefined;
    for (const { kind, value } of binding.definitions) {
      const written = (kind === "init" || kind === "assign") && value ? read(value) : undefined;
      if (written === undefined || (text !== undefined && text !== written)) return undefined;
      text = written;
    }
    keyTexts.set(binding, text);
    return text;
  };
  const read = (expr: AnyNode): string | undefined => {
    const text = left-- <= 0 ? undefined : textOf(unwrap(expr));
    return text === undefined || text.length > MAX_KEY_LENGTH ? undefined : text;
  };
  const textOf = (node: AnyNode): string | undefined => {
    if (node.type === "Literal") return typeof node.value === "string" ? node.value : undefined;
    if (node.type === "BinaryExpression" && node.operator === "+") {
      const start = read(node.left);
      const end = start === undefined ? undefined : read(node.right);
      return start === undefined || end === undefined ? undefined : start + end;
    }
    if (node.type === "TemplateLiteral") {
      let text = node.quasis[0]!.value.cooked ?? undefined;
      for (const [i, part] of node.expressions.entries()) {
        const value = text === undefined ? undefined : read(part);
        const after = node.quasis[i + 1]!.value.cooked;
        text = text === undefined || value === undefined || typeof after !== "string" ? undefined : text + value + after;
      }
      return text;
    }
    const binding = node.type === "Identifier" ? scopes.resolve(node) : undefined;
    // A variable the script does not declare is a member of the global object, which other writes may reach.
    return binding && binding.kind !== "implicit" ? ofVariable(binding) : undefined;
  };
  return read(key);
}

/**
 * The name of the member `expr` takes from the object `object` names: `global['GlideRecord']` names
 * what `global.GlideRecord` does (FIX-069). A computed member of another object is not named here.
 */
function memberOf(expr: Extract<AnyNode, { type: "MemberExpression" }>, object: string | undefined, scopes: ScopeAnalysis): string | undefined {
  if (object === undefined) return undefined;
  if (expr.computed) {
    const key = object === "global" ? keyText(expr.property, scopes) : undefined;
    // A key with a dot in it is one member's name, not the chain the dotted name would stand for.
    return key === undefined || !IDENTIFIER.test(key) ? undefined : `${object}.${key}`;
  }
  return expr.property.type === "Identifier" ? `${object}.${expr.property.name}` : undefined;
}

/**
 * The dotted name of a platform global that `expr` names: an identifier bound nowhere in
 * the script (`gs`, `GlideRecord`), or a member chain on one (`sn_ws.RESTMessageV2`).
 */
export function globalName(expr: AnyNode, scopes: ScopeAnalysis): string | undefined {
  if (expr.type === "Identifier") return scopes.resolve(expr) ? undefined : expr.name;
  if (expr.type === "MemberExpression") return memberOf(expr, globalName(expr.object, scopes), scopes);
  return undefined;
}

/**
 * The global a local variable aliases when every write to it is that global
 * (`var G = GlideRecord;` makes `new G('incident')` a GlideRecord), or a member chain on
 * such a variable (`var ws = sn_ws;` makes `ws.RESTMessageV2` sn_ws.RESTMessageV2).
 */
export function aliasedGlobalName(expr: AnyNode, scopes: ScopeAnalysis): string | undefined {
  if (expr.type === "MemberExpression") return memberOf(expr, aliasedGlobalName(expr.object, scopes), scopes);
  if (expr.type !== "Identifier") return undefined;
  const binding = scopes.resolve(expr);
  if (!binding) return undefined;
  // Once per variable: a script may name one variable as often as it writes it.
  if (!aliases.has(binding)) aliases.set(binding, aliasOf(binding, scopes));
  return aliases.get(binding);
}

const aliases = new WeakMap<Binding, string | undefined>();

/** The global every write of a variable gives it, if they all give one. */
function aliasOf(binding: Binding, scopes: ScopeAnalysis): string | undefined {
  let name: string | undefined;
  for (const definition of binding.definitions) {
    if ((definition.kind !== "init" && definition.kind !== "assign") || !definition.value) return undefined;
    const written = globalName(definition.value, scopes);
    if (written === undefined || (name !== undefined && name !== written)) return undefined;
    name = written;
  }
  return name;
}

/**
 * The query the wrapper's `A4S.count(table, query)` runs (B-614): `new GlideAggregate(table)`,
 * `addEncodedQuery(query)` when a query is given, then a COUNT (B-253).
 */
export interface ImplicitAggregate {
  /** The GlideAggregate, one value per table the first argument may name. */
  record: ValueSet;
  /** The encoded-query argument; absent when the call passes none. */
  query: AnyNode | undefined;
  /** The argument that names the table; absent for a template, whose text names it. */
  table?: AnyNode;
  /** The call may run another function than the helper (FIX-142): nothing it gives or reads is relied on. */
  doubted?: true;
  /**
   * Where `.bind` may have given the helper's arguments and the analyzer cannot read them (helper-runs.ts):
   * each first one it may have given, which may name the table; then the query is not known either.
   */
  unbound?: readonly AnyNode[];
}

export interface Values {
  /** The abstract value of an expression. */
  valueOf(expr: AnyNode): ValueSet;
  /**
   * The union of every value written to a binding; `Unknown` when it is never written. A chain of
   * variables resolves at any length, from either end, and variables that depend on each other have
   * the same values whichever is read first: each starts as `Unknown` (FIX-087).
   */
  bindingValue(binding: Binding): ValueSet;
  /** The string an expression always evaluates to, if it is a single known string. */
  stringOf(expr: AnyNode): string | undefined;
  /**
   * True when every value the analyzer can give an expression is none: `null`, `undefined`, or a
   * string that is empty or blank (FIX-126). A variable no write reaches is `undefined`. One other
   * possible value, or one that is not known, makes it false.
   */
  isNone(expr: AnyNode): boolean;
  /** The GlideAggregate query of an `A4S.count(…)` call, also one by a tag or in any form of {@link helperRun}; undefined for any other node. */
  implicitAggregate(node: AnyNode): ImplicitAggregate | undefined;
  /**
   * The wrapper's helper that a call, a template's tag or a `new` may run, in any form (FIX-142):
   * called on `A4S`, taken, destructured, in a sequence, bound, run by `.call`, `.apply` or
   * `Reflect`, or after `new` (helper-runs.ts). Undefined where none may run.
   */
  helperRun(node: AnyNode): HelperRun | undefined;
  /**
   * True where the wrapper's helpers may not be its own: the script may replace one, hand `A4S` to
   * code the analyzer does not see or re-point the class `table` makes its record with
   * (helper-alias.ts `mayReplaceHelper`), or `--raw` sends no wrapper (FIX-141).
   */
  helperInDoubt(): boolean;
}

export interface ValuesOptions {
  /** The script is sent without the wrapper (`--raw`): `A4S` is the script's own or the instance's (FIX-141). */
  raw?: boolean;
}

type Primitive = string | number | boolean | null;

// What an expression can give, as far as `isNone` asks: a set of these. The kinds of none are kept
// apart for `||`, `&&` and `??`, which choose by them.
const NULLISH = 1;
const EMPTY = 2;
const BLANK = 4;
/** Any other value, also one that is not known. */
const OTHER = 8;

/** The expressions that write a variable; undefined for a write whose value is not read. */
const definedBy = (binding: Binding): Array<AnyNode | undefined> =>
  binding.definitions.map((d) => (d.kind === "init" || d.kind === "assign" ? d.value : undefined));

export function createValues(scopes: ScopeAnalysis, options: ValuesOptions = {}): Values {
  /** The expressions read: what resolving a variable costs. */
  let work = 0;
  /** The definitions of variables being read: a variable's value may not be final then (resolve.ts). */
  let reading = 0;
  let inDoubt: boolean | undefined;
  const helperInDoubt = (): boolean => (inDoubt ??= options.raw === true || mayReplaceHelper(scopes));
  /** True for a variable the script declares: one it only assigns is a member of the global object, whose own doubt is FIX-140's. */
  const isDeclared = (expr: AnyNode): boolean => {
    const root = unwrap(expr);
    const binding = root.type === "Identifier" ? scopes.resolve(root) : undefined;
    return binding !== undefined && binding.kind !== "implicit";
  };
  const callValues = new Map<CallNode, ValueSet>();
  const bindingValue = createResolver<ValueSet>({
    // A call that may give the variable's object another prototype or members makes it any object (B-035).
    definitions: (binding) => [...definedBy(binding), ...binding.reshapes.map(() => undefined)],
    read: (expr) => {
      reading++;
      try {
        return valueOf(expr);
      } finally {
        reading--;
      }
    },
    union: (sets) => union(...sets),
    same: (a, b) => {
      if (a === b) return true;
      if (a.length !== b.length) return false;
      const values = keysOf(a);
      const others = keysOf(b);
      return values.size === others.size && [...others].every((key) => values.has(key));
    },
    turn: (next, held) => {
      const all = [...held, ...held.flatMap(crowdOf)];
      const added = (value: AbstractValue): boolean => !all.some((h) => extendsValue(value, h)) || all.some((h) => describeValue(h) === describeValue(value));
      const kept = next.every(added) ? next : next.filter(added);
      const crowd = kept.flatMap(crowdOf);
      if (crowd.every(added)) return kept;
      return crowded(
        kept.map((value) => (value.kind === "Unknown" ? UNKNOWN : value)),
        crowd.filter(added),
      );
    },
    unknown: [UNKNOWN],
    collapsed: (values) => values.length === 1 && values[0]!.kind === "Unknown" && !isDoubt(values[0]!),
    // It still fits a union: one more value would make every alias of the variable unknown. A taken
    // helper's record goes first, as in a union (FIX-142).
    withUnknown: (set, next = [], closed = false) => {
      const known = set.filter((value) => value.kind !== "Unknown");
      const kept = known.length < MAX_UNION ? [...known, UNKNOWN] : (shed([...known, UNKNOWN], MAX_UNION) ?? [...known.slice(0, MAX_UNION - 1), UNKNOWN]);
      const held = new Set(kept.map(describeValue));
      const added = closed ? unseen(next, set) : next;
      return crowded(
        kept,
        [...set, ...added].filter((value) => value.kind === "Unknown" || !held.has(describeValue(value))),
      );
    },
    work: () => work,
  });

  const stringsIn = (values: ValueSet): string[] | undefined =>
    values.every((v) => v.kind === "Str") ? values.map((v) => (v as { value: string }).value) : undefined;

  // Each possible primitive value of an operand of `+` or a template literal.
  const primitivesOf = (expr: AnyNode): Primitive[] | undefined => {
    if (expr.type === "Literal" && !expr.regex && expr.bigint === undefined) {
      return [expr.value as Primitive];
    }
    return stringsIn(valueOf(expr));
  };

  const product = (parts: Primitive[][], combine: (values: Primitive[]) => Primitive): Primitive[] | undefined => {
    let results: Primitive[][] = [[]];
    for (const part of parts) {
      results = results.flatMap((prefix) => part.map((value) => [...prefix, value]));
      if (results.length > MAX_UNION) return undefined;
    }
    return results.map(combine);
  };

  const strings = (values: Primitive[] | undefined): ValueSet =>
    values && values.every((v) => typeof v === "string") ? union(values.map((value) => ({ kind: "Str", value: value as string }))) : [UNKNOWN];

  const tablesIn = (values: ValueSet = [UNKNOWN]): Array<string | null> => values.map((v) => (v.kind === "Str" ? v.value : null));
  /** The tables the argument at `index` names; a spread before or at it names none the analyzer knows. */
  const tablesOf = (args: NewExpression["arguments"], index = 0): Array<string | null> => {
    const arg = args.slice(0, index + 1).find((a) => a.type === "SpreadElement") ?? args[index];
    return tablesIn(arg && arg.type !== "SpreadElement" ? valueOf(arg) : undefined);
  };

  const evaluateNew = (node: NewExpression): ValueSet => {
    // `new A4S.table('syslog')` gives the record the helper returns (FIX-142).
    const helper = helperValue(node);
    if (helper.length > 0) return union(helper);
    const name = globalName(node.callee, scopes) ?? aliasedGlobalName(node.callee, scopes);
    if (name === undefined) return [UNKNOWN];
    const bare = name.startsWith("global.") ? name.slice("global.".length) : name;
    if (GLIDE_RECORD_CLASSES.has(bare)) {
      const cls = bare as GlideRecordClass;
      return union(tablesOf(node.arguments).map((table) => ({ kind: "GR", class: cls, table })));
    }
    if (bare === "GlideQuery") {
      return union(tablesOf(node.arguments).map((table) => ({ kind: "GQ", table, chain: [] })));
    }
    const tableArg = CONSTRUCTOR_TABLES.get(bare);
    if (tableArg !== undefined) return union(tablesOf(node.arguments, tableArg).map((table) => ({ kind: "Class", name, table })));
    return [{ kind: "Class", name }];
  };

  /**
   * The first argument of a tag is the list of its template's strings, which is the template's text
   * when it has no `${…}`; undefined for a text the analyzer cannot tell (FIX-108).
   */
  const templateText = ({ expressions, quasis }: TemplateLiteral): ValueSet | undefined => {
    const text = expressions.length === 0 ? quasis[0]!.value.cooked : undefined;
    return text === null || text === undefined ? undefined : [{ kind: "Str", value: text }];
  };

  /** The value of a call, or of a template, which is what its tag returns: `` A4S.table`incident` `` is `A4S.table('incident')`. */
  const evaluateCall = (node: CallNode): ValueSet => {
    const call = node.type === "CallExpression";
    const mark = call ? {} : TAGGED;
    const callee = call ? node.callee : calledMember(node);
    // The helper taken, destructured, in a sequence or bound (FIX-142).
    if (callee?.type !== "MemberExpression") return orUnknown(helperValue(node));
    // The parts are read first, whatever the method's value is (resolve.ts); the argument only for
    // a method that may use it, so that a long chain of calls does not read each one again.
    const method = memberName(callee);
    const object = valueOf(callee.object);
    const written = staticPropertyName(callee);
    const first = call && (written === undefined || ARGUMENT_METHODS.has(written)) ? node.arguments[0] : undefined;
    const argument = !call ? templateText(node.quasi) : first && first.type !== "SpreadElement" ? valueOf(first) : undefined;
    if (method === undefined) return orUnknown(helperValue(node));
    const receiver = globalName(callee.object, scopes);
    // The wrapper's helper A4S.table(name) returns a GlideRecord on that table (B-614). Through a
    // variable that holds A4S it does too, marked as a value that may be another one, and beside the
    // unknown value where the script may have replaced the helper (FIX-089), marked `doubted` there: the
    // unknown value takes no place beside them, and past a union's bound a taken form's records go first
    // (FIX-197). On A4S itself it gives its record beside DOUBT where the helper may not be the
    // wrapper's, and so does an alias with `--raw` (FIX-141). The one doubt the direct form has and
    // FIX-089's reading of an alias does not is `A4S` given to a name the script does not declare,
    // where it calls code the analyzer does not see: there a declared alias's record is marked `handed`
    // (FIX-227). So is the record of an alias where an undeclared name on the way to it may hold
    // another value (FIX-140, FIX-201).
    if (method === "table" && (receiver === "A4S" || isHelper(callee.object, scopes))) {
      const ofAlias = receiver !== "A4S";
      const doubted = ofAlias && mayReplaceTable(scopes);
      const handed = ofAlias && !doubted && ((isDeclared(callee.object) && mayReplaceHelper(scopes)) || throughDoubt(callee.object));
      const records = tablesIn(argument).map((table): AbstractValue => ({
        kind: "GR",
        class: "GlideRecord",
        table,
        ...(doubted ? DOUBTED : handed ? HANDED : ofAlias ? TAGGED : mark),
      }));
      if (ofAlias) return union(records, doubted ? [UNKNOWN] : options.raw ? [DOUBT] : []);
      return union(records, helperInDoubt() ? [DOUBT] : []);
    }
    // GlideQuery.parse(table, encodedQuery) is a GlideQuery on that table (FIX-006).
    const receiverClass = receiver ?? aliasedGlobalName(callee.object, scopes);
    if ((receiverClass === "GlideQuery" || receiverClass === "global.GlideQuery") && method === "parse") {
      return union(tablesIn(argument).map((table) => ({ kind: "GQ", table, chain: [], ...mark })));
    }
    if (receiver === "gs") {
      if (method === "getUser") return [{ kind: "User", ...mark }];
      if (method === "getSession") return [{ kind: "Session", ...mark }];
      return [UNKNOWN];
    }
    return union(
      helperValue(node),
      ...object.map((value): ValueSet => {
        if (value.kind === "GQ") return queryStep(value, method, !call);
        const marked = call || isTaken(value) || isDoubted(value) || isHanded(value) ? markOf(value) : TAGGED;
        if (value.kind === "GR" && method === "getElement") {
          const fields = argument && stringsIn(argument);
          if (!fields) return [UNKNOWN];
          return fields.map((field) => element(value.table, field.split("."), marked));
        }
        if (value.kind === "Element" && method === "getRefRecord") {
          return [{ kind: "GR", class: "GlideRecord", table: null, ...marked }];
        }
        // What the helper may give besides its record stays in doubt through the record's methods (FIX-141).
        if (value.kind === "Unknown" && value.doubt && (method === "getElement" || method === "getRefRecord")) return [DOUBT];
        // A step of the queries an unknown value keeps makes unknown values that keep them (FIX-242).
        return crowded(
          [UNKNOWN],
          crowdOf(value).flatMap((v) => (v.kind !== "GQ" ? [] : isMany(v) ? [v] : queryStep(v, method, !call))),
        );
      }),
    );
  };

  /** The query after one more step. Where a tag takes part, a result that the script's own function or value makes is unknown too. */
  const queryStep = (query: Extract<AbstractValue, { kind: "GQ" }>, method: string, byTag: boolean): ValueSet => {
    const next: AbstractValue = { ...query, chain: [...query.chain, byTag ? tagStep(method) : method] };
    if (!byTag && !query.tagged) return [next];
    // The steps before the first tag were not looked at yet; an unknown value stays one through every later step.
    const own = isOwnStep(method) && (query.tagged || query.chain.every(isOwnStep));
    return own ? [{ ...next, tagged: true }] : [{ ...next, tagged: true }, UNKNOWN];
  };

  /** The tables a helper's run names: its first argument's strings, or its template's text; and any other one where `.bind` may have given it. */
  const runTables = (run: HelperRun): Array<string | null> => {
    const tables = tablesIn(run.template ? templateText(run.template) : run.args[0] ? valueOf(run.args[0]) : undefined);
    return run.unbound ? [...tables, ...run.unbound.flatMap((first) => tablesIn(valueOf(first))), null] : tables;
  };

  /**
   * The record of the helper that `node` may run in a form other than `A4S.table(…)` on `A4S` or on a
   * variable that holds only it (FIX-142), beside the unknown value: such a form may give anything
   * else too, so a rule that refuses what it cannot type still refuses it (fail closed). Marked
   * `taken`: where a union cannot hold both, the unknown value stands for it, and no other value goes.
   * Empty where no `table` may run.
   */
  const helperValue = (node: AnyNode): ValueSet => {
    const run = helperRun(node, scopes, stringOf);
    if (!run || (run.helpers & TABLE_HELPER) === 0) return [];
    return [...runTables(run).map((table): AbstractValue => ({ kind: "GR", class: "GlideRecord", table, ...TAKEN })), UNKNOWN];
  };

  const orUnknown = (values: ValueSet): ValueSet => (values.length > 0 ? union(values) : [UNKNOWN]);

  let replaced: boolean | undefined;
  /**
   * What a tag returns is in doubt where the script may have replaced the function it runs: beside the
   * unknown value, its records and fields are marked `doubted`, as an alias's are (FIX-197).
   */
  const tagValue = (node: CallNode): ValueSet => {
    const value = evaluateCall(node);
    if (node.type === "CallExpression" || value.every((v) => v.kind === "Unknown")) return value;
    replaced ??= replacesMembers(scopes);
    return replaced ? union(value.map(markedInDoubt), [UNKNOWN]) : value;
  };

  // The rules ask for every step of a chain of calls by itself, so a step's value is kept once it
  // is final: every variable it depends on has its value then.
  const callValue = (node: CallNode): ValueSet => {
    const known = callValues.get(node);
    if (known) return known;
    const value = tagValue(node);
    if (reading === 0) callValues.set(node, value);
    return value;
  };

  const memberName = (node: Extract<AnyNode, { type: "MemberExpression" }>): string | undefined => {
    const name = staticPropertyName(node);
    if (name !== undefined || !node.computed) return name;
    return stringOf(node.property);
  };

  const element = (table: string | null, path: string[], mark: Mark): AbstractValue => ({
    kind: "Element",
    table,
    field: path.join("."),
    path,
    ...mark,
  });

  const evaluateMember = (node: Extract<AnyNode, { type: "MemberExpression" }>): ValueSet => {
    const name = memberName(node);
    const object = valueOf(node.object);
    if (name === undefined) return [UNKNOWN];
    return union(
      ...object.map((value): ValueSet => {
        if (value.kind === "GR") return [element(value.table, [name], markOf(value))];
        if (value.kind === "Element") return [element(value.table, [...value.path, name], markOf(value))];
        return value.kind === "Unknown" && value.doubt ? [DOUBT] : [UNKNOWN];
      }),
    );
  };

  // It asks for every variable the value can depend on, whatever the values of the others are
  // (resolve.ts), and reads each part once.
  const valueOf = (expr: AnyNode): ValueSet => {
    work++;
    switch (expr.type) {
      case "Literal":
        return typeof expr.value === "string" ? [{ kind: "Str", value: expr.value }] : [UNKNOWN];
      case "TemplateLiteral": {
        const parts: Primitive[][] = [];
        // Every part is read, also after an unknown one (resolve.ts).
        let known = true;
        for (let i = 0; i < expr.quasis.length; i++) {
          const cooked = expr.quasis[i]!.value.cooked;
          if (cooked === null || cooked === undefined) return [UNKNOWN];
          parts.push([cooked]);
          const sub = expr.expressions[i];
          if (sub) {
            const values = primitivesOf(sub);
            if (values) parts.push(values);
            else known = false;
          }
        }
        if (!known) return [UNKNOWN];
        return strings(product(parts, (values) => values.map(String).join("")));
      }
      case "BinaryExpression": {
        if (expr.operator !== "+") return [UNKNOWN];
        const left = primitivesOf(expr.left);
        const right = primitivesOf(expr.right);
        if (!left || !right) return [UNKNOWN];
        return strings(product([left, right], ([a, b]) => (typeof a === "string" || typeof b === "string" ? String(a) + String(b) : (null as Primitive))));
      }
      case "Identifier": {
        const binding = scopes.resolve(expr);
        return binding ? bindingValue(binding) : [UNKNOWN];
      }
      case "NewExpression":
        return evaluateNew(expr);
      case "CallExpression":
      case "TaggedTemplateExpression":
        return callValue(expr);
      case "MemberExpression":
        return evaluateMember(expr);
      case "ArrayExpression":
        return [{ kind: "Plain" }];
      case "ObjectExpression": {
        // A `__proto__` key sets the literal's prototype (Rhino honours it), and a spread copies another
        // value's members: such a literal may be any object (B-035). Every part is read (resolve.ts).
        const reshaped = expr.properties.map((p) => setsPrototype(p) || copiesMembers(p));
        return reshaped.includes(true) ? [UNKNOWN] : [{ kind: "Plain" }];
      }
      case "ConditionalExpression":
        return union(valueOf(expr.consequent), valueOf(expr.alternate));
      case "LogicalExpression":
        return union(valueOf(expr.left), valueOf(expr.right));
      case "AssignmentExpression":
        return expr.operator === "=" ? valueOf(expr.right) : [UNKNOWN];
      case "SequenceExpression":
        return valueOf(expr.expressions[expr.expressions.length - 1]!);
      case "ChainExpression":
      case "ParenthesizedExpression":
        return valueOf(expr.expression);
      default:
        return [UNKNOWN];
    }
  };

  const single = (values: ValueSet): string | undefined => (values.length === 1 && values[0]!.kind === "Str" ? values[0]!.value : undefined);
  const stringOf = (expr: AnyNode): string | undefined => single(valueOf(expr));

  /** What is written to members of `this` or the global object, by name: with `--raw` a top-level variable is one. */
  let globalWrites: Map<string, Array<AnyNode | undefined>> | undefined;
  const writtenAsGlobal = (binding: Binding): ReadonlyArray<AnyNode | undefined> => {
    if (binding.scope !== scopes.program && binding.scope !== scopes.global) return [];
    if (!globalWrites) {
      globalWrites = new Map();
      const stack: AnyNode[] = scopes.program.node ? [scopes.program.node] : [];
      for (let node = stack.pop(); node; node = stack.pop()) {
        for (const child of childrenOf(node)) stack.push(child.node);
        if (node.type !== "AssignmentExpression" || node.left.type !== "MemberExpression") continue;
        const { object } = node.left;
        const global = object.type === "ThisExpression" || ["global", "globalThis"].includes(globalName(object, scopes) ?? "");
        const name = global ? memberName(node.left) : undefined;
        if (name === undefined) continue;
        const written = node.operator === "=" ? node.right : undefined;
        const writes = globalWrites.get(name);
        if (writes) writes.push(written);
        else globalWrites.set(name, [written]);
      }
    }
    return globalWrites.get(binding.name) ?? [];
  };

  let noneWork = 0;
  const bindingNone = createResolver<number>({
    definitions: (binding) => [...definedBy(binding), ...writtenAsGlobal(binding)],
    read: (expr) => noneOf(expr),
    // Before its first write, which some path may not take, a variable is undefined.
    union: (sets) => sets.reduce((all, set) => all | set, NULLISH),
    same: (a, b) => a === b,
    turn: (next) => next,
    unknown: OTHER,
    // A variable of a cycle holds what comes into the cycle (`since = since || null`).
    start: NULLISH,
    withUnknown: (set) => set | OTHER,
    work: () => noneWork + work,
  });

  const textNone = (text: string): number => (text === "" ? EMPTY : text.trim() === "" ? BLANK : OTHER);

  // Like `valueOf`, it reads every part, whatever the values of the others are (resolve.ts).
  const noneOf = (expr: AnyNode): number => {
    noneWork++;
    switch (expr.type) {
      case "Literal":
        // The value of a pattern the engine cannot build is null too.
        if (expr.value === null && !expr.regex && expr.bigint === undefined) return NULLISH;
        return typeof expr.value === "string" ? textNone(expr.value) : OTHER;
      case "UnaryExpression":
        return expr.operator === "void" ? NULLISH : OTHER;
      case "Identifier": {
        if (expr.name === "undefined") return NULLISH;
        const binding = scopes.resolve(expr);
        return binding ? bindingNone(binding) : OTHER;
      }
      case "TemplateLiteral":
      case "BinaryExpression":
        return valueOf(expr).reduce((all, value) => all | (value.kind === "Str" ? textNone(value.value) : OTHER), 0);
      case "ConditionalExpression":
        return noneOf(expr.consequent) | noneOf(expr.alternate);
      case "LogicalExpression": {
        const left = noneOf(expr.left);
        const right = noneOf(expr.right);
        // The left values that are the result, and those that give the right side.
        const [kept, passed] =
          expr.operator === "&&"
            ? [NULLISH | EMPTY | OTHER, BLANK | OTHER]
            : expr.operator === "||"
              ? [BLANK | OTHER, NULLISH | EMPTY | OTHER]
              : [EMPTY | BLANK | OTHER, NULLISH | OTHER];
        return (left & kept) | (left & passed ? right : 0);
      }
      case "AssignmentExpression":
        return expr.operator === "=" ? noneOf(expr.right) : OTHER;
      case "SequenceExpression":
        return noneOf(expr.expressions[expr.expressions.length - 1]!);
      case "ChainExpression":
      case "ParenthesizedExpression":
        return noneOf(expr.expression);
      default:
        return OTHER;
    }
  };

  // The one string it is decides without the writes through `this`, which may be another variable's.
  const isNone = (expr: AnyNode): boolean => (noneOf(expr) & OTHER) === 0 || stringOf(expr) === "";

  const copiesMembers = (property: Extract<AnyNode, { type: "ObjectExpression" }>["properties"][number]): boolean =>
    property.type === "SpreadElement" && valueOf(property.argument).some((v) => v.kind !== "Plain" && v.kind !== "Str");

  const setsPrototype = (property: Extract<AnyNode, { type: "ObjectExpression" }>["properties"][number]): boolean => {
    if (property.type !== "Property") return false;
    if (property.computed) return stringOf(property.key) === "__proto__";
    return (property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" ? String(property.key.value) : undefined) === "__proto__";
  };

  const implicitAggregate = (node: AnyNode): ImplicitAggregate | undefined => {
    if (node.type !== "CallExpression" && node.type !== "TaggedTemplateExpression") return helperAggregate(node);
    const callee = calledMember(node);
    if (!callee || memberName(callee) !== "count") return helperAggregate(node);
    if (!isHelper(callee.object, scopes)) return helperAggregate(node);
    // A template gives a table and no query: its second argument is its first `${…}`, which leaves the table unknown.
    const query = node.type === "CallExpression" ? node.arguments[1] : undefined;
    const tables = node.type === "CallExpression" ? tablesOf(node.arguments) : tablesIn(templateText(node.quasi));
    const table = node.type === "CallExpression" ? node.arguments[0] : undefined;
    return {
      record: union(tables.map((table) => ({ kind: "GR", class: "GlideAggregate", table }))),
      query: query && query.type !== "SpreadElement" ? query : undefined,
      ...(table && table.type !== "SpreadElement" ? { table } : {}),
      // Where the script may have replaced the helper, or a name on the way to it may hold another
      // value (FIX-140), the count may run something else too (FIX-142), and so where the helpers may
      // not be the wrapper's at all (FIX-141).
      ...(mayReplaceTable(scopes) || throughDoubt(callee.object) || helperInDoubt() ? { doubted: true as const } : {}),
    };
  };

  // FIX-140: an undeclared name that holds `A4S` may hold another value at a read (helper-alias.ts `mayHoldOther`).
  let doubtsNames: boolean | undefined;
  /** For each variable, whether one on its way to `A4S` may hold another value; set where it is final. */
  const doubtedWay = new Map<Binding, boolean>();
  /**
   * True where a variable on the way from `expr` to `A4S` is one FIX-140 doubts: `mayHoldOther` is
   * false for a declared variable, also one that holds such a name.
   */
  const throughDoubt = (expr: AnyNode): boolean => {
    doubtsNames ??= scopes.bindings.some((binding) => mayHoldOther(binding, scopes));
    const root = unwrap(expr);
    const start = doubtsNames && root.type === "Identifier" ? scopes.resolve(root) : undefined;
    if (!start) return false;
    const seen = new Set<Binding>();
    const visit = (binding: Binding): boolean => {
      const known = doubtedWay.get(binding);
      if (known !== undefined) return known;
      if (seen.has(binding)) return false;
      seen.add(binding);
      if (mayHoldOther(binding, scopes)) return true;
      return binding.definitions.some((definition) => {
        if ((definition.kind !== "init" && definition.kind !== "assign") || !definition.value) return false;
        const value = unwrap(definition.value);
        const next = value.type === "Identifier" ? scopes.resolve(value) : undefined;
        return next !== undefined && visit(next);
      });
    };
    const answer = visit(start);
    // Where none is, none is on the way from any variable seen; where one is, it is on the way from the first.
    if (answer) doubtedWay.set(start, true);
    else for (const binding of seen) doubtedWay.set(binding, false);
    return answer;
  };

  /** `count` in any other form of the helper (FIX-142), which may run something else instead. */
  const helperAggregate = (node: AnyNode): ImplicitAggregate | undefined => {
    const run = helperRunAt(node);
    if (!run || (run.helpers & COUNT_HELPER) === 0) return undefined;
    const [table, query] = run.template ? [] : run.args;
    return {
      record: union(runTables(run).map((table) => ({ kind: "GR", class: "GlideAggregate", table }))),
      query,
      ...(table ? { table } : {}),
      doubted: true,
      ...(run.unbound ? { unbound: run.unbound } : {}),
    };
  };

  // Every rule asks for every call; a computed key's name is final once no variable is being read.
  const runs = new Map<AnyNode, HelperRun | null>();
  const helperRunAt = (node: AnyNode): HelperRun | undefined => {
    const known = runs.get(node);
    if (known !== undefined) return known ?? undefined;
    const run = helperRun(node, scopes, stringOf);
    if (reading === 0) runs.set(node, run ?? null);
    return run;
  };

  // The rules ask for the same expressions again and again. Only they go through this: what is read
  // while a variable is being resolved is not final (resolve.ts).
  const found = new Map<AnyNode, ValueSet>();
  const known = (expr: AnyNode): ValueSet => {
    if (expr.type === "Identifier" || expr.type === "Literal") return valueOf(expr);
    let value = found.get(expr);
    if (!value) found.set(expr, (value = valueOf(expr)));
    return value;
  };

  return { valueOf: known, bindingValue, stringOf: (expr) => single(known(expr)), isNone, implicitAggregate, helperRun: helperRunAt, helperInDoubt };
}

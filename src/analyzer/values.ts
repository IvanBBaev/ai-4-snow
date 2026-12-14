// Abstract values (reviews/07 §5.2): what a receiver is, for the rules. Pure: no I/O.
//
// Flow-insensitive, per binding, with union types: a binding's value is the union of
// the values of every write to it. Anything the evaluator cannot type is `Unknown`, so
// a write-method name on it is flagged (fail closed); an array or object literal is
// `Plain`, so a write-method name on it is ignored.

import type { AnyNode, NewExpression } from "../../vendor/acorn/acorn.mjs";
import { staticPropertyName } from "./ast.js";
import type { Binding, ScopeAnalysis } from "./scope.js";

export type GlideRecordClass = "GlideRecord" | "GlideRecordSecure" | "GlideAggregate";

export type AbstractValue =
  /** A GlideRecord-like object; `table` is null when it is not a known string. */
  | { kind: "GR"; class: GlideRecordClass; table: string | null }
  /** A GlideQuery and the methods called on it so far; the terminal call decides the effect. */
  | { kind: "GQ"; table: string | null; chain: readonly string[] }
  /** A field of a GR; a dot-walk through a reference extends `path`. `field` is `path` joined by dots. */
  | { kind: "Element"; table: string | null; field: string; path: readonly string[] }
  | { kind: "User" }
  | { kind: "Session" }
  /** An instance of another platform class, by its qualified name (`sn_ws.RESTMessageV2`). */
  | { kind: "Class"; name: string }
  | { kind: "Str"; value: string }
  /** An array or object literal. */
  | { kind: "Plain" }
  | { kind: "Unknown" };

/** A union of abstract values; never empty. */
export type ValueSet = readonly AbstractValue[];

export const UNKNOWN: AbstractValue = Object.freeze({ kind: "Unknown" });

/** Unions larger than this collapse to `Unknown`. */
export const MAX_UNION = 16;

/** A variable whose value is reached through more variables than this (`a2 = a1`, …) is `Unknown`. */
const MAX_CHAIN = 256;

const GLIDE_RECORD_CLASSES = new Set<string>(["GlideRecord", "GlideRecordSecure", "GlideAggregate"]);

/** A short, stable rendering, e.g. `GR{GlideRecord,incident}` or `Str{"active=true"}`. */
export function describeValue(value: AbstractValue): string {
  const table = (t: string | null): string => t ?? "?";
  switch (value.kind) {
    case "GR":
      return `GR{${value.class},${table(value.table)}}`;
    case "GQ":
      return `GQ{${table(value.table)}${value.chain.map((m) => `.${m}`).join("")}}`;
    case "Element":
      return `Element{${table(value.table)},${value.field}}`;
    case "Class":
      return `Class{${value.name}}`;
    case "Str":
      return `Str{${JSON.stringify(value.value)}}`;
    case "User":
    case "Session":
    case "Plain":
      return value.kind;
    case "Unknown":
      return "?";
  }
}

/** Union of value sets, deduplicated, in first-seen order; collapses to `Unknown` past {@link MAX_UNION}. */
export function union(...sets: ValueSet[]): ValueSet {
  const seen = new Map<string, AbstractValue>();
  for (const set of sets)
    for (const value of set) {
      const key = describeValue(value);
      if (!seen.has(key)) seen.set(key, value);
    }
  if (seen.size === 0 || seen.size > MAX_UNION) return [UNKNOWN];
  return [...seen.values()];
}

/**
 * The dotted name of a platform global that `expr` names: an identifier bound nowhere in
 * the script (`gs`, `GlideRecord`), or a member chain on one (`sn_ws.RESTMessageV2`).
 */
export function globalName(expr: AnyNode, scopes: ScopeAnalysis): string | undefined {
  if (expr.type === "Identifier") return scopes.resolve(expr) ? undefined : expr.name;
  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") {
    const object = globalName(expr.object, scopes);
    return object === undefined ? undefined : `${object}.${expr.property.name}`;
  }
  return undefined;
}

/**
 * The global a local variable aliases when every write to it is that global
 * (`var G = GlideRecord;` makes `new G('incident')` a GlideRecord), or a member chain on
 * such a variable (`var ws = sn_ws;` makes `ws.RESTMessageV2` sn_ws.RESTMessageV2).
 */
export function aliasedGlobalName(expr: AnyNode, scopes: ScopeAnalysis): string | undefined {
  if (expr.type === "MemberExpression" && !expr.computed && expr.property.type === "Identifier") {
    const object = aliasedGlobalName(expr.object, scopes);
    return object === undefined ? undefined : `${object}.${expr.property.name}`;
  }
  if (expr.type !== "Identifier") return undefined;
  const binding = scopes.resolve(expr);
  if (!binding || binding.definitions.length === 0) return undefined;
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
}

export interface Values {
  /** The abstract value of an expression. */
  valueOf(expr: AnyNode): ValueSet;
  /** The union of every value written to a binding; `Unknown` when it is never written. */
  bindingValue(binding: Binding): ValueSet;
  /** The string an expression always evaluates to, if it is a single known string. */
  stringOf(expr: AnyNode): string | undefined;
  /** The GlideAggregate query of an `A4S.count(…)` call; undefined for any other node. */
  implicitAggregate(node: AnyNode): ImplicitAggregate | undefined;
}

type Primitive = string | number | boolean | null;

export function createValues(scopes: ScopeAnalysis): Values {
  const memo = new Map<Binding, ValueSet>();
  const inProgress = new Set<Binding>();

  const bindingValue = (binding: Binding): ValueSet => {
    const cached = memo.get(binding);
    if (cached) return cached;
    // A binding whose value depends on itself (`s = s + 'x'`) is unknown on that path, and so is
    // one at the end of too long a chain of variables: the recursion stays within the stack.
    if (inProgress.has(binding) || inProgress.size >= MAX_CHAIN) return [UNKNOWN];
    inProgress.add(binding);
    const sets = binding.definitions.map((definition) =>
      (definition.kind === "init" || definition.kind === "assign") && definition.value ? valueOf(definition.value) : [UNKNOWN],
    );
    inProgress.delete(binding);
    const value = union(...sets);
    memo.set(binding, value);
    return value;
  };

  const stringsOf = (expr: AnyNode): string[] | undefined => {
    const values = valueOf(expr);
    return values.every((v) => v.kind === "Str") ? values.map((v) => (v as { value: string }).value) : undefined;
  };

  // Each possible primitive value of an operand of `+` or a template literal.
  const primitivesOf = (expr: AnyNode): Primitive[] | undefined => {
    if (expr.type === "Literal" && !expr.regex && expr.bigint === undefined) {
      return [expr.value as Primitive];
    }
    return stringsOf(expr);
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

  const tablesOf = (args: NewExpression["arguments"]): Array<string | null> => {
    const first = args[0];
    if (!first || first.type === "SpreadElement") return [null];
    return valueOf(first).map((v) => (v.kind === "Str" ? v.value : null));
  };

  const evaluateNew = (node: NewExpression): ValueSet => {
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
    return [{ kind: "Class", name }];
  };

  const evaluateCall = (node: Extract<AnyNode, { type: "CallExpression" }>): ValueSet => {
    const callee = node.callee;
    if (callee.type !== "MemberExpression") return [UNKNOWN];
    const method = memberName(callee);
    if (method === undefined) return [UNKNOWN];
    const receiver = globalName(callee.object, scopes);
    // The wrapper's helper A4S.table(name) returns a GlideRecord on that table (B-614).
    if (receiver === "A4S" && method === "table") {
      return union(tablesOf(node.arguments).map((table) => ({ kind: "GR", class: "GlideRecord", table })));
    }
    // GlideQuery.parse(table, encodedQuery) is a GlideQuery on that table (FIX-006).
    const receiverClass = receiver ?? aliasedGlobalName(callee.object, scopes);
    if ((receiverClass === "GlideQuery" || receiverClass === "global.GlideQuery") && method === "parse") {
      return union(tablesOf(node.arguments).map((table) => ({ kind: "GQ", table, chain: [] })));
    }
    if (receiver === "gs") {
      if (method === "getUser") return [{ kind: "User" }];
      if (method === "getSession") return [{ kind: "Session" }];
      return [UNKNOWN];
    }
    return union(
      ...valueOf(callee.object).map((value): ValueSet => {
        if (value.kind === "GQ") return [{ kind: "GQ", table: value.table, chain: [...value.chain, method] }];
        if (value.kind === "GR" && method === "getElement") {
          const arg = node.arguments[0];
          const fields = arg && arg.type !== "SpreadElement" ? stringsOf(arg) : undefined;
          if (!fields) return [UNKNOWN];
          return fields.map((field) => element(value.table, field.split(".")));
        }
        if (value.kind === "Element" && method === "getRefRecord") {
          return [{ kind: "GR", class: "GlideRecord", table: null }];
        }
        return [UNKNOWN];
      }),
    );
  };

  const memberName = (node: Extract<AnyNode, { type: "MemberExpression" }>): string | undefined => {
    const name = staticPropertyName(node);
    if (name !== undefined || !node.computed) return name;
    return stringOf(node.property);
  };

  const element = (table: string | null, path: string[]): AbstractValue => ({
    kind: "Element",
    table,
    field: path.join("."),
    path,
  });

  const evaluateMember = (node: Extract<AnyNode, { type: "MemberExpression" }>): ValueSet => {
    const name = memberName(node);
    if (name === undefined) return [UNKNOWN];
    return union(
      ...valueOf(node.object).map((value): ValueSet => {
        if (value.kind === "GR") return [element(value.table, [name])];
        if (value.kind === "Element") return [element(value.table, [...value.path, name])];
        return [UNKNOWN];
      }),
    );
  };

  const valueOf = (expr: AnyNode): ValueSet => {
    switch (expr.type) {
      case "Literal":
        return typeof expr.value === "string" ? [{ kind: "Str", value: expr.value }] : [UNKNOWN];
      case "TemplateLiteral": {
        const parts: Primitive[][] = [];
        for (let i = 0; i < expr.quasis.length; i++) {
          const cooked = expr.quasis[i]!.value.cooked;
          if (cooked === null || cooked === undefined) return [UNKNOWN];
          parts.push([cooked]);
          const sub = expr.expressions[i];
          if (sub) {
            const values = primitivesOf(sub);
            if (!values) return [UNKNOWN];
            parts.push(values);
          }
        }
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
        return evaluateCall(expr);
      case "MemberExpression":
        return evaluateMember(expr);
      case "ArrayExpression":
      case "ObjectExpression":
        return [{ kind: "Plain" }];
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

  const stringOf = (expr: AnyNode): string | undefined => {
    const values = valueOf(expr);
    return values.length === 1 && values[0]!.kind === "Str" ? values[0]!.value : undefined;
  };

  const implicitAggregate = (node: AnyNode): ImplicitAggregate | undefined => {
    if (node.type !== "CallExpression") return undefined;
    const callee = node.callee;
    if (callee.type !== "MemberExpression" || memberName(callee) !== "count") return undefined;
    if ((globalName(callee.object, scopes) ?? aliasedGlobalName(callee.object, scopes)) !== "A4S") return undefined;
    const query = node.arguments[1];
    return {
      record: union(tablesOf(node.arguments).map((table) => ({ kind: "GR", class: "GlideAggregate", table }))),
      query: query && query.type !== "SpreadElement" ? query : undefined,
    };
  };

  return { valueOf, bindingValue, stringOf, implicitAggregate };
}

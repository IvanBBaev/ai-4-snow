// Data-exposure rules that need no knowledge (reviews/07 §4.5, SAN-19 secret part, B-216).
// Pure: no I/O.
//
// Secrets read by a script would leave the instance in the result or the logs, so a read is
// tier X: only the user unlocks it, with `--allow <RULE>`, and on a protected instance it is
// refused (R-23, OD-11). `--allow DATA-SECRET-FIELD` also turns off the CLI's secret redaction for
// that run (src/redact.ts). DATA-SECRET-* findings are never lowered by a suppression comment.
//
// Without knowledge a secret field is recognised by its name (secret-patterns.json
// fieldNames, confidence medium) or by `getDecryptedValue()`, which only works on an
// encrypted (password2) field. The dictionary-type check (`password`, `password2`) waits for
// the knowledge-backed rules (B-315). DATA-RETURN-RECORD, DATA-PII-BULK and DATA-BULK-EXPORT
// are not implemented yet (PII is B-231).

import type { AnyNode, CallExpression, MemberExpression, NewExpression } from "../../../vendor/acorn/acorn.mjs";
import { isCredentialTable, isSecretFieldName, stripGlobal } from "../api.js";
import { staticPropertyName } from "../ast.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { Confidence, Position } from "../types.js";
import { aliasedGlobalName, globalName, isUntyped, type AbstractValue } from "../values.js";
import type { WalkContext, WalkRule } from "../walk.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const DATA_RULES: readonly RuleDef[] = [
  { id: "DATA-SECRET-FIELD", tier: "X", suppressible: false },
  { id: "DATA-SECRET-PROPERTY", tier: "X", suppressible: false },
  { id: "DATA-CREDENTIAL-TABLE", tier: "X", suppressible: false },
];

/** Element methods that do not expose the value: emptiness and change checks, writes, metadata. */
const NON_READ_METHODS: ReadonlySet<string> = new Set([
  "nil",
  "changes",
  "changesFrom",
  "changesTo",
  "setValue",
  "setDisplayValue",
  "getLabel",
  "getName",
  "getTableName",
  "getED",
  "canRead",
  "canWrite",
  "canCreate",
]);

/** Record methods whose first argument names the field read. */
const FIELD_READ_METHODS: ReadonlySet<string> = new Set(["getValue", "getDisplayValue"]);

/** GlideQuery methods whose arguments name the fields read. */
const GLIDE_QUERY_SELECT: ReadonlySet<string> = new Set(["select", "selectOne"]);

const SECRET_FIX = "To test whether the field is set, use .nil() instead of reading its value.";
/** The last sentence of a DATA-SECRET-* message; dropped on a protected instance, where no flag unlocks the rule (B-227). */
export const REDACTION_NOTE = "If the user approves with --allow DATA-SECRET-FIELD, the run's output is not redacted either.";

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

function sourceName(node: AnyNode): string {
  const n = unwrap(node);
  if (n.type === "Identifier") return n.name;
  if (n.type === "ThisExpression") return "this";
  if (n.type === "MemberExpression" && !n.computed && n.property.type === "Identifier") {
    const object = sourceName(n.object);
    return object === "" ? "" : `${object}.${n.property.name}`;
  }
  return "";
}

const lastField = (value: AbstractValue): string | undefined => (value.kind === "Element" ? value.path[value.path.length - 1] : undefined);

interface Reported {
  rule: string;
  message: string;
  position: Position;
  confidence?: Confidence;
  fix?: string;
}

/** DATA-SECRET-FIELD, DATA-SECRET-PROPERTY and DATA-CREDENTIAL-TABLE, as one rule of the shared walk. */
export function dataRule(): WalkRule {
  const reported = new Set<string>();

  const report = (ctx: WalkContext, r: Reported): void => {
    const { line, column } = r.position;
    const key = `${r.rule}@${line}`;
    if (reported.has(key)) return;
    reported.add(key);
    const finding: PolicyFinding = {
      rule: r.rule,
      action: "block",
      resolve: "approve",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message: r.message,
      unlock: `--allow ${r.rule}`,
    };
    if (r.fix) finding.fix = r.fix;
    if (r.confidence) finding.confidence = r.confidence;
    ctx.report(finding);
  };

  const secretField = (ctx: WalkContext, what: string, field: string, position: Position): void =>
    report(ctx, {
      rule: "DATA-SECRET-FIELD",
      message: `${what} reads the field ${field}, whose name says it holds a secret (password, token or key); secret values must not leave the instance. ${REDACTION_NOTE}`,
      position,
      confidence: "medium",
      fix: SECRET_FIX,
    });

  /** False when the element at `node` is only written, tested for emptiness or asked for metadata. */
  const isRead = (node: AnyNode, ctx: WalkContext): boolean => {
    const parent = ctx.parent;
    if (!parent) return true;
    if ((parent.type === "CallExpression" || parent.type === "NewExpression") && parent.callee === node) return false;
    if (parent.type === "AssignmentExpression" && parent.left === node) return false;
    if (parent.type === "UpdateExpression" || (parent.type === "UnaryExpression" && parent.operator === "delete")) return false;
    if (parent.type === "MemberExpression" && parent.object === node) {
      const method = staticPropertyName(parent);
      if (method !== undefined && NON_READ_METHODS.has(method)) return false;
    }
    return true;
  };

  /** `gr.password`, `gr.getElement('api_key')`: an element whose field name is a secret. */
  const elementRead = (node: MemberExpression | CallExpression, ctx: WalkContext, position: Position): void => {
    if (!isRead(node, ctx)) return;
    for (const value of ctx.valueOf(node)) {
      const field = lastField(value);
      if (field === undefined || !isSecretFieldName(field)) continue;
      secretField(ctx, sourceName(node) || (value.kind === "Element" ? value.field : field), field, position);
      return;
    }
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const method = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
    if (method === undefined) return;
    const position = positionOf(callee.property);
    const object = unwrap(callee.object);
    const receiver = ctx.valueOf(object);
    const objectName = sourceName(object);

    if (method === "getDecryptedValue") {
      if (receiver.every((v) => v.kind === "Plain" || v.kind === "Str")) return;
      const field = receiver.map(lastField).find((f) => f !== undefined);
      report(ctx, {
        rule: "DATA-SECRET-FIELD",
        message:
          `${objectName || "A field"}.getDecryptedValue() returns the clear text of an encrypted (password2) field` +
          `${field ? ` (${field})` : ""}; secret values must not leave the instance. ${REDACTION_NOTE}`,
        position,
        fix: SECRET_FIX,
      });
      return;
    }

    if (method === "getProperty" && stripGlobal(globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes) ?? "") === "gs") {
      const arg = node.arguments[0];
      const name = arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
      if (name !== undefined && isSecretFieldName(name)) {
        report(ctx, {
          rule: "DATA-SECRET-PROPERTY",
          message: `gs.getProperty('${name}') reads a system property whose name says it holds a secret; secret values must not leave the instance.`,
          position,
          confidence: "medium",
        });
      }
      return;
    }

    if (FIELD_READ_METHODS.has(method) && receiver.some((v) => v.kind === "GR" || isUntyped(v))) {
      const arg = node.arguments[0];
      const field = arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
      if (field !== undefined && isSecretFieldName(field.split(".").pop() ?? field)) {
        secretField(ctx, `${objectName || "a record"}.${method}('${field}')`, field, position);
      }
      return;
    }

    if (GLIDE_QUERY_SELECT.has(method) && receiver.some((v) => v.kind === "GQ")) {
      for (const arg of node.arguments) {
        if (arg.type === "SpreadElement") continue;
        const field = ctx.values.stringOf(arg);
        if (field !== undefined && isSecretFieldName(field.split(".").pop() ?? field)) {
          secretField(ctx, `GlideQuery ${method}('${field}')`, field, positionOf(arg));
          return;
        }
      }
      return;
    }

    if (method === "getElement") elementRead(node, ctx, position);
  };

  const visitNew = (node: NewExpression, ctx: WalkContext): void => {
    for (const value of ctx.valueOf(node)) {
      // GlideAggregate only counts and groups, which is the suggested way to look at these tables.
      const table = value.kind === "GQ" || (value.kind === "GR" && value.class !== "GlideAggregate") ? value.table : null;
      if (table === null || !isCredentialTable(table)) continue;
      const cls = value.kind === "GQ" ? "GlideQuery" : (value as { class: string }).class;
      report(ctx, {
        rule: "DATA-CREDENTIAL-TABLE",
        message: `new ${cls}('${table}') reads ${table}, a table that holds credentials; its records must not leave the instance.`,
        position: positionOf(node),
        fix: "To count the records, use GlideAggregate.",
      });
      return;
    }
  };

  return {
    name: "data",
    enter: {
      CallExpression: visitCall,
      NewExpression: visitNew,
      MemberExpression(node, ctx) {
        elementRead(node, ctx, positionOf(node.property));
      },
    },
  };
}

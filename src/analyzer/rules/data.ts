// Data-exposure rules that need no knowledge (reviews/07 §4.5, SAN-19 secret part, B-216).
// Pure: no I/O.
//
// Secrets read by a script would leave the instance in the result or the logs, so a read is
// tier X: only the user unlocks it, with `--allow <RULE>[:<table>]` (B-260), and on a protected instance it is
// refused (R-23, OD-11). `--allow DATA-SECRET-FIELD` also turns off the CLI's secret redaction for
// that run (src/redact.ts). DATA-SECRET-* findings are never lowered by a suppression comment.
//
// Without knowledge a secret field is recognised by its name (secret-patterns.json
// fieldNames, confidence medium) or by `getDecryptedValue()`, which only works on an
// encrypted (password2) field. The dictionary-type check (`password`, `password2`) waits for
// the knowledge-backed rules (B-315). DATA-RETURN-RECORD, DATA-PII-BULK and DATA-BULK-EXPORT
// are not implemented yet (PII is B-231).

import type { AnyNode, CallExpression, MemberExpression, NewExpression, TemplateLiteral } from "../../../vendor/acorn/acorn.mjs";
import { isCredentialTable, isSecretFieldName, stripGlobal } from "../api.js";
import { staticPropertyName, unwrap, type CallNode } from "../ast.js";
import { memberNameOf, methodRuns, runsUnread, type Argument, type MethodRun } from "../invocations.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { Confidence, Position } from "../types.js";
import { aliasedGlobalName, globalName, isUntyped, type AbstractValue } from "../values.js";
import type { WalkContext, WalkRule } from "../walk.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const DATA_RULES: readonly RuleDef[] = [
  { id: "DATA-SECRET-FIELD", tier: "X", suppressible: false },
  { id: "DATA-SECRET-PROPERTY", tier: "X", suppressible: false },
  { id: "DATA-CREDENTIAL-TABLE", tier: "X", suppressible: false, qualifier: "table" },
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

/** Every method that reads a value the DATA-SECRET-* rules judge, by its name. */
const READ_METHODS: ReadonlySet<string> = new Set(["getDecryptedValue", "getProperty", "getElement", ...FIELD_READ_METHODS, ...GLIDE_QUERY_SELECT]);

const CALL_FIX = "Call the method by its own name, with a literal for any name it takes.";
const SECRET_FIX = "To test whether the field is set, use .nil() instead of reading its value.";
/** The last sentence of a DATA-SECRET-* message; dropped on a protected instance, where no flag unlocks the rule (B-227). */
export const REDACTION_NOTE = "If the user approves with --allow DATA-SECRET-FIELD, the run's output is not redacted either.";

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

const isGs = (node: AnyNode, ctx: WalkContext): boolean => stripGlobal(globalName(node, ctx.scopes) ?? aliasedGlobalName(node, ctx.scopes) ?? "") === "gs";

/** A template with `${…}` or an invalid escape: its text is no name the analyzer can read. */
const isUnreadText = ({ expressions, quasis }: TemplateLiteral): boolean => expressions.length > 0 || typeof quasis[0]!.value.cooked !== "string";

/** The first argument that names a secret field, for a method that reads every field it is given. */
function secretAmong(args: readonly Argument[], ctx: WalkContext): { readonly field: string; readonly at: AnyNode } | undefined {
  for (const at of args) {
    const field = at && ctx.values.stringOf(at);
    if (at && field !== undefined && isSecretFieldName(field.split(".").pop() ?? field)) return { field, at };
  }
  return undefined;
}

/** The arguments a call gives, those in its array literals and after a spread included. */
const listed = (node: CallNode): AnyNode[] =>
  (node.type === "CallExpression" ? node.arguments : node.quasi.expressions).flatMap((arg: AnyNode): AnyNode[] => {
    const list = arg.type === "SpreadElement" ? arg.argument : arg;
    return list.type === "ArrayExpression" ? list.elements.filter((e): e is NonNullable<typeof e> => e !== null) : [list];
  });

const lastField = (value: AbstractValue): string | undefined => (value.kind === "Element" ? value.path[value.path.length - 1] : undefined);

interface Reported {
  rule: string;
  message: string;
  position: Position;
  confidence?: Confidence;
  fix?: string;
  /** The credential table the finding is about: one finding for each on a line (B-260). */
  table?: string;
}

/** DATA-SECRET-FIELD, DATA-SECRET-PROPERTY and DATA-CREDENTIAL-TABLE, as one rule of the shared walk. */
export function dataRule(): WalkRule {
  const reported = new Set<string>();

  const report = (ctx: WalkContext, r: Reported): void => {
    const { line, column } = r.position;
    const key = `${r.rule}@${line}@${r.table ?? ""}`;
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
      unlock: `--allow ${r.rule}${r.table === undefined ? "" : `:${r.table}`}`,
    };
    if (r.table !== undefined) finding.table = r.table;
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

  const unreadField = (ctx: WalkContext, what: string, position: Position): void =>
    report(ctx, {
      rule: "DATA-SECRET-FIELD",
      message: `${what} reads a field whose name the analyzer cannot read, so it may hold a secret (password, token or key); secret values must not leave the instance. ${REDACTION_NOTE}`,
      position,
      confidence: "medium",
      fix: CALL_FIX,
    });

  const unreadProperty = (ctx: WalkContext, what: string, position: Position): void =>
    report(ctx, {
      rule: "DATA-SECRET-PROPERTY",
      message: `${what} reads a system property whose name the analyzer cannot read, so it may hold a secret; secret values must not leave the instance.`,
      position,
      confidence: "medium",
      fix: CALL_FIX,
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

  /**
   * A method that reads a value by a key, on each way it runs: called, used as a template's tag, or
   * run through `.call`, `.apply`, `.bind` or `Reflect.apply` (FIX-107). A run on a record the
   * analyzer cannot tell is judged by the object the method is taken from.
   */
  const visitRun = (node: CallNode, run: MethodRun, ctx: WalkContext): void => {
    const method = memberNameOf(run.member, ctx.values);
    if (method === undefined || !READ_METHODS.has(method)) return;
    const position = positionOf(run.at);
    const object = unwrap(run.on ?? run.member.object);
    const receiver = run.detached && run.on ? [...ctx.valueOf(object), ...ctx.valueOf(run.member.object)] : ctx.valueOf(object);
    const objectName = sourceName(object);
    const direct = !run.detached && node.type === "CallExpression";
    const args: readonly Argument[] = direct ? node.arguments.map((arg) => (arg.type === "SpreadElement" ? undefined : arg)) : run.args;
    // A tag's first argument is the template's strings: its text, or with `${…}` a key the analyzer cannot read.
    const template = node.type === "TaggedTemplateExpression" && args[0] === undefined ? node.quasi : undefined;
    const unread = template !== undefined && isUnreadText(template);
    const key = template ? (unread ? undefined : template.quasis[0]!.value.cooked!) : args[0] && ctx.values.stringOf(args[0]);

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

    if (method === "getProperty") {
      if (![object, run.member.object].some((of) => isGs(of, ctx))) return;
      if (unread) unreadProperty(ctx, "gs.getProperty`…`", position);
      else if (key !== undefined && isSecretFieldName(key)) {
        report(ctx, {
          rule: "DATA-SECRET-PROPERTY",
          message: `gs.getProperty('${key}') reads a system property whose name says it holds a secret; secret values must not leave the instance.`,
          position,
          confidence: "medium",
        });
      }
      return;
    }

    if (GLIDE_QUERY_SELECT.has(method)) {
      if (!receiver.some((v) => v.kind === "GQ")) return;
      // A template is a field wherever it stands: a bound method's own fields come before it.
      const text = node.type === "TaggedTemplateExpression" ? node.quasi : undefined;
      const secret = secretAmong(text ? [text, ...args] : args, ctx) ?? (direct ? undefined : secretAmong(listed(node), ctx));
      if (secret) secretField(ctx, `GlideQuery ${method}('${secret.field}')`, secret.field, direct ? positionOf(secret.at) : position);
      // A bound method's fields are not all read: one may be any.
      else if ((text && isUnreadText(text)) || run.cut) unreadField(ctx, `GlideQuery ${method}`, position);
      return;
    }

    const isElement = method === "getElement";
    if (isElement && direct) elementRead(node, ctx, position);
    if (!receiver.some((v) => v.kind === "GR" || (!isElement && isUntyped(v))) || (isElement && !isRead(node, ctx))) return;
    const what = `${objectName || "a record"}.${method}`;
    if (unread) unreadField(ctx, what, position);
    else if (key !== undefined && isSecretFieldName(key.split(".").pop() ?? key)) secretField(ctx, `${what}('${key}')`, key, position);
  };

  /** A read method kept where a call of it is not read completely: the name it reads may be any (fail closed). */
  const visitTaken = (member: MemberExpression, ctx: WalkContext): void => {
    const method = memberNameOf(member, ctx.values);
    if (method === undefined || !READ_METHODS.has(method)) return;
    const receiver = ctx.valueOf(member.object);
    const reads =
      method === "getProperty"
        ? isGs(member.object, ctx)
        : method === "getDecryptedValue"
          ? receiver.some((v) => v.kind !== "Plain" && v.kind !== "Str")
          : GLIDE_QUERY_SELECT.has(method)
            ? receiver.some((v) => v.kind === "GQ")
            : receiver.some((v) => v.kind === "GR" || (method !== "getElement" && isUntyped(v)));
    if (!reads || !runsUnread(member, ctx)) return;
    const position = positionOf(member.property);
    if (method === "getProperty") unreadProperty(ctx, "gs.getProperty", position);
    else unreadField(ctx, `${sourceName(member.object) || "a record"}.${method}`, position);
  };

  const visitCall = (node: CallNode, ctx: WalkContext): void => {
    for (const run of methodRuns(node, ctx)) visitRun(node, run, ctx);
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
        table,
        fix: "To count the records, use GlideAggregate.",
      });
    }
  };

  return {
    name: "data",
    enter: {
      CallExpression: visitCall,
      TaggedTemplateExpression: visitCall,
      NewExpression: visitNew,
      MemberExpression(node, ctx) {
        elementRead(node, ctx, positionOf(node.property));
        visitTaken(node, ctx);
      },
    },
  };
}

// Safety rules of tier W (reviews/07 §4.2, SAN-07) and the update-set guard of ARCH-05.
// Pure: no I/O.
//
// One walk rule resolves every call and global reference against the effect catalogue
// (api.ts) and reports the tier-W effects. The receiver typing of api.ts fails closed: a
// known write method on a value the analyzer cannot type is reported, a write method on a
// plain value (string, array or object literal) is not. Tier-X effects are left to the
// dangerous-operation rules (B-208); a tier-X record write still counts as a write for
// WRITE-UPDATESET and WRITE-NO-ROLLBACK.
//
// WRITE-UPDATESET is the interim ARCH-05 guard until B-217 reports the capture context: any
// record write whose table is not known to be update-set-free may be captured in the
// current update set or application of the user the CLI signs in as.

import { WRITE_NO_ROLLBACK_FIX, WRITE_NO_ROLLBACK_MESSAGE } from "../../rollback-text.js";
import type { AnyNode, MemberExpression, ObjectPattern } from "../../../vendor/acorn/acorn.mjs";
import { effectsAt, lookupMethod, matchesPattern, memberEffects, tableEffects, type EffectMatch } from "../api.js";
import { staticPropertyName, valueFlow } from "../ast.js";
import updateCaptureData from "../data/update-capture.json" with { type: "json" };
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { ScopeAnalysis } from "../scope.js";
import type { Position } from "../types.js";
import type { WalkContext, WalkRule } from "../walk.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const WRITE_TIER_RULES: readonly RuleDef[] = [
  { id: "WRITE-DML", tier: "W", suppressible: false },
  { id: "WRITE-BULK", tier: "W", suppressible: false },
  { id: "WRITE-NO-WORKFLOW", tier: "W", suppressible: false },
  { id: "WRITE-AUTOSYSFIELDS", tier: "W", suppressible: false },
  { id: "WRITE-UPDATESET", tier: "W", suppressible: false },
  { id: "WRITE-PREFERENCE", tier: "W", suppressible: false },
  { id: "SIDE-EVENT", tier: "W", suppressible: false },
  { id: "SIDE-FLOW", tier: "W", suppressible: false },
  { id: "SIDE-ATTACHMENT", tier: "W", suppressible: false },
  { id: "SEC-SESSION-MUTATION", tier: "W", suppressible: false },
  // A warning resolved by recording rollback, not a capability: tier R, so --write does not unlock it.
  { id: "WRITE-NO-ROLLBACK", tier: "R", suppressible: false },
];

const EFFECT_RULES: ReadonlySet<string> = new Set(WRITE_TIER_RULES.filter((r) => r.tier === "W").map((r) => r.id));

/** Rules whose finding names the record binding, for WRITE-UNVERIFIED-FILTER and the KB rules. */
const RECORD_WRITE_RULES: ReadonlySet<string> = new Set(["WRITE-DML", "WRITE-BULK"]);

export interface WriteRuleOptions {
  /** The run records rollback (`--write` unless `--no-rollback`, or `--rollback`): WRITE-NO-ROLLBACK is not reported. */
  rollback?: boolean;
  /** The parent of a table (knowledge tables.tsv), for `descendants` entries of the capture lists. */
  parentOf?: (table: string) => string | undefined;
}

// ---------------------------------------------------------------------------------------
// Update-set capture (update-capture.json)

export interface CaptureEntry {
  readonly table: string;
  readonly descendants?: boolean;
  readonly verified: boolean;
}

export const UPDATE_CAPTURE: { readonly tracked: readonly CaptureEntry[]; readonly free: readonly CaptureEntry[] } = updateCaptureData as {
  tracked: CaptureEntry[];
  free: CaptureEntry[];
};

/** `tracked`: an application file; `free`: a data table; `unknown`: neither is known. */
export type Capture = "tracked" | "free" | "unknown";

/** Whether a record write on `table` is captured in an update set; null is a table not known. */
export function updateCapture(table: string | null, parentOf?: (table: string) => string | undefined): Capture {
  if (table === null) return "unknown";
  const direct = (entries: readonly CaptureEntry[]): boolean => entries.some((e) => matchesPattern(e.table, table));
  if (direct(UPDATE_CAPTURE.tracked)) return "tracked";
  if (direct(UPDATE_CAPTURE.free)) return "free";
  if (!parentOf) return "unknown";
  const seen = new Set<string>([table]);
  for (let parent = parentOf(table); parent && !seen.has(parent); parent = parentOf(parent)) {
    seen.add(parent);
    const ancestor = parent;
    const inherited = (entries: readonly CaptureEntry[]): boolean => entries.some((e) => e.descendants === true && matchesPattern(e.table, ancestor));
    if (inherited(UPDATE_CAPTURE.tracked)) return "tracked";
    if (inherited(UPDATE_CAPTURE.free)) return "free";
  }
  return "unknown";
}

// ---------------------------------------------------------------------------------------
// Record bindings

/**
 * The key of the record a write acts on, shared by every rule of one analysis: the index
 * of the variable in `scopes.bindings` (`gr.updateMultiple()`, `q.where(…).deleteMultiple()`),
 * or `new@<offset>` for a chain on an inline constructor. Undefined for a global (`current`).
 */
export function recordBindingKey(receiver: AnyNode, scopes: ScopeAnalysis): number | string | undefined {
  let node: AnyNode = receiver;
  for (;;) {
    if (node.type === "CallExpression") node = node.callee;
    else if (node.type === "MemberExpression") node = node.object;
    else if (node.type === "ParenthesizedExpression" || node.type === "ChainExpression") node = node.expression;
    else break;
  }
  if (node.type === "NewExpression") return `new@${node.start}`;
  if (node.type !== "Identifier") return undefined;
  const binding = scopes.resolve(node);
  if (!binding) return undefined;
  const index = scopes.bindings.indexOf(binding);
  return index < 0 ? undefined : index;
}

// ---------------------------------------------------------------------------------------
// The walk rule

interface Site {
  node: AnyNode;
  position: Position;
  /** The method called, for a call; the global name otherwise. */
  name: string;
  /** The receiver expression of a member call. */
  receiver?: AnyNode;
}

type Reported = Pick<PolicyFinding, "rule" | "message" | "binding">;

/** The tier-W safety rules plus WRITE-NO-ROLLBACK, as one rule of the shared walk. */
export function writeRule(options: WriteRuleOptions = {}): WalkRule {
  const reported = new Set<string>();
  let firstWrite: { position: Position; snippet: string } | undefined;

  const report = (ctx: WalkContext, site: Site, finding: Reported): void => {
    const key = `${finding.rule}@${site.node.start}`;
    if (reported.has(key)) return;
    reported.add(key);
    const { line, column } = site.position;
    const out: PolicyFinding = {
      rule: finding.rule,
      action: "block",
      resolve: "approve",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message: finding.message,
      unlock: "--write",
    };
    if (finding.binding !== undefined) out.binding = finding.binding;
    ctx.report(out);
  };

  const visit = (node: AnyNode, ctx: WalkContext): void => {
    const matches = effectsAt(node, ctx);
    if (matches.length > 0) record(ctx, siteOf(node, ctx), matches);
  };

  /** Reports the tier-W effects of `matches` at `site`; `message` replaces the call's wording. */
  const record = (ctx: WalkContext, site: Site, matches: readonly EffectMatch[], message?: (match: EffectMatch) => string): void => {
    const written: Array<string | null> = [];
    let isWrite = false;

    for (const match of matches) {
      const rule = match.entry.rule;
      const tables = writtenTables(match);
      for (const table of tables) if (!written.includes(table)) written.push(table);
      if (tables.length > 0 || (rule !== null && rule.startsWith("WRITE-"))) isWrite = true;
      if (rule === null || !EFFECT_RULES.has(rule)) continue;
      const binding = RECORD_WRITE_RULES.has(rule) && site.receiver ? recordBindingKey(site.receiver, ctx.scopes) : undefined;
      report(ctx, site, { rule, message: message ? message(match) : effectMessage(match, site, tables), binding });
    }

    if (written.length > 0) {
      const message = updateSetMessage(written, options.parentOf);
      if (message) report(ctx, site, { rule: "WRITE-UPDATESET", message });
    }
    if (isWrite && !firstWrite) {
      const { line, column } = site.position;
      firstWrite = { position: site.position, snippet: ctx.source?.snippet(line, column) ?? "" };
    }
  };

  // B-227: the wrapper's write helpers (`A4S.mustInsert`, `A4S.mustUpdate`) taken without a
  // call (`var f = A4S.mustInsert`, `A4S.mustInsert.call(…)`, an alias's, an untyped value's)
  // or destructured (`var { mustInsert } = A4S`) still write. Which record they get is not
  // known, so they count as that write on an unknown table (fail closed), as a call would.
  const helperRead = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if ((parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee === node) return;
    if (valueFlow(node, ctx.ancestors) === undefined) return;
    const matches = memberEffects(node, undefined, ctx).filter(isHelper);
    if (matches.length === 0) return;
    const what = sourceName(node) || `….${matches[0]!.entry.kind === "method" ? matches[0]!.entry.method : ""}`;
    record(ctx, siteOf(node, ctx), matches, (match) => helperMessage(what, match, "takes"));
  };

  const helperPattern = (node: ObjectPattern, ctx: WalkContext): void => {
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      const key = property.computed
        ? ctx.values.stringOf(property.key)
        : property.key.type === "Identifier"
          ? property.key.name
          : property.key.type === "Literal"
            ? String(property.key.value)
            : undefined;
      if (key === undefined) continue;
      const matches: EffectMatch[] = lookupMethod("A4S", key).map((entry) => ({ entry, via: "class" as const, receiver: "A4S", tables: [null] }));
      if (matches.length === 0) continue;
      const position = { line: property.loc!.start.line, column: property.loc!.start.column + 1 };
      record(ctx, { node: property, position, name: key }, matches, (match) => helperMessage(key, match, "destructures"));
    }
  };

  return {
    name: "write",
    enter: {
      CallExpression: visit,
      Identifier: visit,
      MemberExpression(node, ctx) {
        visit(node, ctx);
        helperRead(node, ctx);
      },
      ObjectPattern: helperPattern,
    },
    finish(ctx) {
      if (options.rollback || !firstWrite) return;
      ctx.report({
        rule: "WRITE-NO-ROLLBACK",
        action: "warn",
        resolve: "fix",
        line: firstWrite.position.line,
        column: firstWrite.position.column,
        snippet: firstWrite.snippet,
        message: WRITE_NO_ROLLBACK_MESSAGE,
        fix: WRITE_NO_ROLLBACK_FIX,
      });
    },
  };
}

/** A catalogue entry of the wrapper's own write helpers (`A4S` in glide-api.json, B-614). */
function isHelper(match: EffectMatch): boolean {
  return match.entry.kind === "method" && match.entry.class === "A4S";
}

function helperMessage(what: string, match: EffectMatch, how: "takes" | "destructures"): string {
  const method = match.entry.kind === "method" ? match.entry.method : what;
  return (
    `${how === "takes" ? `${what} takes` : `Destructuring ${what} takes`} the wrapper's write helper ${method} without calling it, ` +
    `so the analyzer cannot see which record it writes: it counts as A4S.${method}(), which ${match.entry.effect} in an unknown table.`
  );
}

/** The tables a match writes records to: DML methods and constructors with a table argument. */
function writtenTables(match: EffectMatch): ReadonlyArray<string | null> {
  if (match.entry.kind === "method") return match.entry.dml ? match.tables : [];
  return match.entry.tableArg !== undefined ? match.tables : [];
}

// A member call is reported at its method name, so a finding in a multi-line chain points
// at the line of that call; anything else at the start of the node.
function siteOf(node: AnyNode, ctx: WalkContext): Site {
  const start = (n: AnyNode): Position => ({ line: n.loc!.start.line, column: n.loc!.start.column + 1 });
  if (node.type === "CallExpression") {
    const callee = node.callee.type === "ParenthesizedExpression" ? node.callee.expression : node.callee;
    if (callee.type === "MemberExpression") {
      const name = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined) ?? "";
      return { node, position: start(callee.property), name, receiver: callee.object };
    }
    return { node, position: start(node), name: "" };
  }
  return { node, position: start(node), name: sourceName(node) };
}

function sourceName(node: AnyNode): string {
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
    return `${sourceName(node.object)}.${node.property.name}`;
  }
  return "";
}

function tableList(tables: ReadonlyArray<string | null>): string {
  const known = tables.filter((t): t is string => t !== null);
  const names = known.join(", ");
  if (known.length === tables.length) return names;
  return names === "" ? "a table the analyzer cannot determine" : `${names} or a table the analyzer cannot determine`;
}

function effectMessage(match: EffectMatch, site: Site, tables: ReadonlyArray<string | null>): string {
  const where = tables.length > 0 ? ` in ${tableList(tables)}` : "";
  const entry = match.entry;
  if (entry.kind === "global") return `${site.name || entry.name} ${entry.effect}${where}.`;
  const method = site.name || entry.method;
  if (match.via === "bare") {
    return (
      `${method}() is called on a value whose type the analyzer cannot determine, so it is treated as ` +
      `${entry.class}.${method}(), which ${entry.effect}${where}.`
    );
  }
  return `${match.receiver ?? entry.class}.${method}() ${entry.effect}${where}.`;
}

function updateSetMessage(tables: ReadonlyArray<string | null>, parentOf: WriteRuleOptions["parentOf"]): string | undefined {
  const catalogued = tables.filter((t): t is string => t !== null && tableEffects(t).some((e) => e.rules.includes("WRITE-UPDATESET")));
  const rest = tables.filter((t) => t === null || !catalogued.includes(t));
  const tracked = rest.filter((t): t is string => t !== null && updateCapture(t, parentOf) === "tracked");
  const unknown = rest.filter((t) => updateCapture(t, parentOf) === "unknown");
  const capture = "it may be captured in the current update set or application of the user the CLI signs in as";
  if (catalogued.length > 0) return `This write changes update-set records (${catalogued.join(", ")}); ${capture}.`;
  if (tracked.length > 0) return `This write changes application files (${tracked.join(", ")}); ${capture}.`;
  if (unknown.length > 0) return `This write to ${tableList(unknown)} is not known to be update-set-free; ${capture}.`;
  return undefined;
}

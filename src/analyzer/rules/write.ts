// Safety rules of tier W (reviews/07 §4.2, SAN-07) and the update-set guard of ARCH-05.
// Pure: no I/O.
//
// One walk rule resolves every call, template tag (`gr.update`x`` calls gr.update), method run
// another way (`gr.update.call(gr)`, `Reflect.apply`, a bound method: invocations.ts) and global
// reference against the effect catalogue (api.ts) and reports the tier-W effects. The receiver
// typing of api.ts fails closed: a known write method on a value the analyzer cannot type is reported, a write method on a
// plain value (string, array or object literal) is not. Tier-X effects are left to the
// dangerous-operation rules (B-208); a tier-X record write still counts as a write for
// WRITE-UPDATESET and WRITE-NO-ROLLBACK. The members of a catalogued namespace (`sn_atf`) are judged
// by their names too, failing closed (rules/namespaces.ts, B-026: EXEC-ATF).
//
// WRITE-UPDATESET is the interim ARCH-05 guard until B-217 reports the capture context: any
// record write whose table is not known to be update-set-free may be captured in the
// current update set or application of the user the CLI signs in as.

import { WRITE_NO_ROLLBACK_FIX, WRITE_NO_ROLLBACK_MESSAGE } from "../../rollback-text.js";
import type { AnyNode, MemberExpression, ObjectPattern } from "../../../vendor/acorn/acorn.mjs";
import { dropWord, effectsAt, lookupMethod, matchesPattern, matchesTable, memberEffects, tableEffects, type EffectMatch } from "../api.js";
import { calledMember, isCalled } from "../ast.js";
import { memberNameOf, takenFlow, takenMethod, type MethodRun } from "../invocations.js";
import updateCaptureData from "../data/update-capture.json" with { type: "json" };
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { ScopeAnalysis } from "../scope.js";
import type { Position } from "../types.js";
import type { WalkContext, WalkRule } from "../walk.js";
import { namespaceHits } from "./namespaces.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const WRITE_TIER_RULES: readonly RuleDef[] = [
  { id: "WRITE-DML", tier: "W", suppressible: false },
  { id: "WRITE-BULK", tier: "W", suppressible: false },
  // Not offered in a frame of v1: what the switch still lets run is the PDI fact P4 (B-938), and a later version may name it per step (B-947).
  {
    id: "WRITE-NO-WORKFLOW",
    tier: "W",
    suppressible: false,
    frame: "refuse",
    frameText: {
      message:
        "In a story frame setWorkflow(false) and setUseEngines(false) are not offered: which rules, engines and audit records they leave out is not " +
        "measured yet (the PDI fact P4), so no approval could say what the step would do.",
      fix: "Remove the call: let the instance's rules and engines run on the write.",
    },
  },
  // It hides who changed a record and when: never in a frame (OD-53 I4-U3).
  { id: "WRITE-AUTOSYSFIELDS", tier: "W", suppressible: false, frame: "never" },
  // A script's own row in the system log (OD-53 I4-Q13), beside its WRITE-DML: gs.info writes the log itself.
  {
    id: "WRITE-LOG-INSERT",
    tier: "W",
    suppressible: false,
    frame: "refuse",
    frameText: {
      message: "In a story frame no script writes its own row in the system log, which would read as a line the instance wrote.",
      fix: "Remove the insert: a script in a frame answers with what it returns.",
    },
  },
  { id: "WRITE-UPDATESET", tier: "W", suppressible: false },
  { id: "WRITE-PREFERENCE", tier: "W", suppressible: false },
  { id: "SIDE-EVENT", tier: "W", suppressible: false },
  { id: "SIDE-FLOW", tier: "W", suppressible: false },
  { id: "SIDE-ATTACHMENT", tier: "W", suppressible: false },
  { id: "SEC-SESSION-MUTATION", tier: "W", suppressible: false },
  // Starting automated tests (ATF) on the instance: a write the user approves, never on a protected profile (B-026).
  { id: "EXEC-ATF", tier: "W", suppressible: false },
  // A warning resolved by recording rollback, not a capability: tier R, so --write does not unlock it.
  { id: "WRITE-NO-ROLLBACK", tier: "R", suppressible: false },
];

const EFFECT_RULES: ReadonlySet<string> = new Set(WRITE_TIER_RULES.filter((r) => r.tier === "W").map((r) => r.id));

/** Rules whose finding names the record binding, for WRITE-UNVERIFIED-FILTER and the KB rules. */
const RECORD_WRITE_RULES: ReadonlySet<string> = new Set(["WRITE-DML", "WRITE-BULK"]);

/** The catalogued methods that insert a record: on a table of the system log, WRITE-LOG-INSERT (B-947). `A4S.mustInsert(gr)` is matched as `gr.insert()` (api.ts). */
const INSERT_METHODS: ReadonlySet<string> = new Set(["insert", "insertWithReferences", "insertOrUpdate"]);
const LOG_INSERT_FIX = "Use gs.info(…), gs.warn(…) or gs.error(…): they write the system log with the source the instance gives them.";

/** True for a catalogued method that inserts a record. */
export const isInsert = (match: EffectMatch): boolean => match.entry.kind === "method" && INSERT_METHODS.has(match.entry.method);

/** The first table of the system log among `tables`, any of which an insert may be on. */
export function logTable(tables: Iterable<string | null>): string | undefined {
  for (const table of tables) if (table !== null && matchesTable("syslog*", table.trim())) return table;
  return undefined;
}

/** The finding for an insert into the system log; `what` is the sentence that names the write and its table. */
export const logInsert = (what: string): { rule: string; message: string; fix: string } => ({
  rule: "WRITE-LOG-INSERT",
  message: `${what} That is a row of the script's own in the system log.`,
  fix: LOG_INSERT_FIX,
});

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

/**
 * Whether a record write on `table` is captured in an update set; null is a table not known. A
 * `tracked` name matches in any case; a `free` one only as it is spelled, because it clears the
 * write (FIX-096).
 */
export function updateCapture(table: string | null, parentOf?: (table: string) => string | undefined): Capture {
  if (table === null) return "unknown";
  const name = table.trim();
  if (UPDATE_CAPTURE.tracked.some((e) => matchesTable(e.table, name))) return "tracked";
  if (UPDATE_CAPTURE.free.some((e) => matchesPattern(e.table, table))) return "free";
  if (!parentOf) return "unknown";
  const seen = new Set<string>([table]);
  for (let parent = parentOf(table); parent && !seen.has(parent); parent = parentOf(parent)) {
    seen.add(parent);
    const ancestor = parent;
    const trimmed = ancestor.trim();
    if (UPDATE_CAPTURE.tracked.some((e) => e.descendants === true && matchesTable(e.table, trimmed))) return "tracked";
    if (UPDATE_CAPTURE.free.some((e) => e.descendants === true && matchesPattern(e.table, ancestor))) return "free";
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
    else if (node.type === "TaggedTemplateExpression") node = node.tag;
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
  /** The method called, for a call or a template's tag; the global name otherwise. */
  name: string;
  /** The receiver expression of a member call. */
  receiver?: AnyNode;
}

type Reported = Pick<PolicyFinding, "rule" | "message" | "binding" | "fix" | "tables">;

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
    if (finding.fix !== undefined) out.fix = finding.fix;
    if (finding.tables !== undefined) out.tables = finding.tables;
    ctx.report(out);
  };

  const visit = (node: AnyNode, ctx: WalkContext): void => {
    const matches = effectsAt(node, ctx);
    if (matches.length === 0) return;
    // Each method a call runs has its own place, name and record (FIX-106); most calls run one.
    const runs = new Set(matches.map((match) => match.run));
    for (const run of runs)
      record(
        ctx,
        siteOf(node, ctx, run),
        matches.filter((match) => match.run === run),
      );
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
      // Every table the site writes in bulk: the finding is reported once for the site, and WRITE-UNVERIFIED-FILTER needs each (B-260).
      const bulk = rule === "WRITE-BULK" ? { tables: [...new Set(matches.filter((m) => m.entry.rule === rule).flatMap(bulkTables))] } : {};
      report(ctx, site, { rule, message: message ? message(match) : effectMessage(match, site, tables), binding, ...bulk });
      const log = isInsert(match) ? logTable(tables) : undefined;
      if (log !== undefined) report(ctx, site, logInsert(message ? message(match) : effectMessage(match, site, [log])));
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
  // Any other write method taken that way is judged where a call the analyzer reads runs it
  // (`effectsAt`); one it loses sight of counts where it is taken (FIX-106).
  const methodRead = (node: MemberExpression, ctx: WalkContext): void => {
    const flow = takenFlow(node, ctx);
    if (flow === undefined) return;
    const matches = memberEffects(node, undefined, ctx).filter((match) => match.entry.rule !== null);
    // A word only TableUtils's `drop*` row matches (`dropdown`) handed straight to a function is no write (B-035).
    if (matches.length === 0 || (flow === "function" && dropWord(matches, ctx))) return;
    const what = sourceName(node) || `….${memberNameOf(node, ctx.values) ?? ""}`;
    const helpers = matches.filter(isHelper);
    if (helpers.length > 0 && !isCalled(node, ctx.ancestors) && (flow !== "escaped" || helpers.some((match) => match.via === "class"))) {
      record(ctx, siteOf(node, ctx), helpers, (match) => helperMessage(what, match, "takes"));
    }
    const methods = matches.filter((match) => !isHelper(match));
    if (
      methods.length === 0 ||
      !takenMethod(
        node,
        methods.some((match) => match.via === "class"),
        ctx,
      )
    )
      return;
    const lost = methods.map((match) => (match.tables.length === 0 || match.tables.includes(null) ? match : { ...match, tables: [...match.tables, null] }));
    record(ctx, siteOf(node, ctx), lost, (match) => takenMessage(what, match));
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

  // B-026: a member of a catalogued namespace (`sn_atf`) whose name says it starts or runs tests, or
  // whose name the analyzer cannot read, the namespace taken as a value, and an enumerator that hands
  // out the members of one of its objects (rules/namespaces.ts).
  const namespaces = (node: AnyNode, ctx: WalkContext): void => {
    for (const hit of namespaceHits(node, ctx)) {
      if (!EFFECT_RULES.has(hit.entry.rule)) continue;
      report(ctx, { node: hit.node, position: hit.position, name: hit.what }, { rule: hit.entry.rule, message: hit.message });
    }
  };

  return {
    name: "write",
    // A member read by reflection is that member (FIX-112).
    reflected: true,
    enter: {
      CallExpression(node, ctx) {
        visit(node, ctx);
        namespaces(node, ctx);
      },
      TaggedTemplateExpression: visit,
      Identifier(node, ctx) {
        visit(node, ctx);
        namespaces(node, ctx);
      },
      MemberExpression(node, ctx) {
        visit(node, ctx);
        methodRead(node, ctx);
        namespaces(node, ctx);
      },
      ObjectPattern(node, ctx) {
        helperPattern(node, ctx);
        namespaces(node, ctx);
      },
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

function takenMessage(what: string, match: EffectMatch): string {
  const where = writtenTables(match).length > 0 ? ` in ${tableList(writtenTables(match))}` : "";
  return (
    `${what} takes the method without calling it, and the analyzer cannot follow it to every place that runs it: ` +
    `it counts as a call here, which ${match.entry.effect}${where}.`
  );
}

/** The tables a match writes records to: DML methods and constructors with a table argument. */
function writtenTables(match: EffectMatch): ReadonlyArray<string | null> {
  if (match.entry.kind === "method") return match.entry.dml ? match.tables : [];
  return match.entry.tableArg !== undefined ? match.tables : [];
}

/** The tables of a bulk write, `null` for one not resolved; a write that names none has one not resolved. */
function bulkTables(match: EffectMatch): ReadonlyArray<string | null> {
  const tables = writtenTables(match);
  return tables.length > 0 ? tables : [null];
}

// A member call is reported at its method name, so a finding in a multi-line chain points
// at the line of that call; a method run another way at the place its run names; anything else at
// the start of the node.
function siteOf(node: AnyNode, ctx: WalkContext, run?: MethodRun): Site {
  const start = (n: AnyNode): Position => ({ line: n.loc!.start.line, column: n.loc!.start.column + 1 });
  if (run) return { node: run.at, position: start(run.at), name: memberNameOf(run.member, ctx.values) ?? "", receiver: run.on };
  if (node.type === "CallExpression" || node.type === "TaggedTemplateExpression") {
    const callee = calledMember(node);
    if (callee) {
      const name = memberNameOf(callee, ctx.values) ?? "";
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

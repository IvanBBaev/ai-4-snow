// Pre-run policy: turns rule findings plus the command-line flags into one decision
// (reviews/07 §7.1, §7.3, §5.3 "Protected-instance policy interaction"; R-23, R-26).
// Pure: no I/O. The CLI (B-210) maps the decision onto the exit contract:
// `usage` → 64; `block` → 3 `failure:"blocked"`; `protected` → 3 `failure:"protected"`;
// `warn`/`pass` → the script is sent.
//
// The policy runs on ungrouped findings, one per occurrence; grouping into `lines` is
// done later by the output layer.

import type { Finding, Resolve } from "../types.js";

/** Safety tier: R is allowed by default, W needs `--write`, X needs `--allow <RULE>`. */
export type Tier = "R" | "W" | "X";

/** What the policy knows about a rule. Rule modules register one per rule ID. */
export interface RuleDef {
  id: string;
  tier: Tier;
  /** May be lowered by an inline suppression comment (§7.2). Tier W/X and DATA-SECRET-* never are. */
  suppressible: boolean;
}

export type RuleCatalog = ReadonlyMap<string, RuleDef>;

/** A finding as a rule emits it. `binding` identifies the record binding it is about. */
export interface PolicyFinding extends Finding {
  binding?: number | string;
  /**
   * KB-UNKNOWN-*: the table (and field) the knowledge does not know, for the runtime schema
   * assertion (B-613, B-253), with what the knowledge has instead as `table` or `table.field`.
   */
  schemaRef?: { table: string; field?: string; suggestions?: string[] };
  /**
   * The finding holds whatever the knowledge's state and nothing can check it at run time (a
   * table name no instance can have, B-253): it blocks, and no stale knowledge, comment or
   * --force lowers it.
   */
  certain?: boolean;
}

/** The flags that unlock capabilities; the same shape is recorded in history (§7.4). */
export interface PolicyFlags {
  write: boolean;
  /** Rule IDs passed with `--allow`. */
  allow: readonly string[];
  force: boolean;
  allowProtected: boolean;
  /** `--allow-heavy`: the user accepts a full scan of a huge table ({@link HEAVY_RULE}). */
  allowHeavy?: boolean;
  /** `--reason`; required with `--write` and with a confirmed protected run (R-26). */
  reason?: string;
}

export interface PolicyContext {
  /** The target profile is marked protected. */
  protected: boolean;
  /** The knowledge is stale (KB-STALE fired). */
  knowledgeStale?: boolean;
  /** `--kb-unverified` was passed. */
  kbUnverified?: boolean;
  /** `--raw`: no wrapper, so nothing checks the names the knowledge lacks before the script runs (B-253). */
  raw?: boolean;
}

/** An inline suppression, already parsed and validated (reason present) by the caller. */
export interface Suppression {
  rule: string;
  /** The line it applies to; absent for a file-wide suppression. */
  line?: number;
  reason: string;
}

export interface PolicyOptions {
  /**
   * Tier X on a protected instance. `refuse` (default) refuses it even with `--allow` and
   * `--force` (R-23, pending OD-11; the approval path is B-227). `allow-flag` applies the
   * non-protected rule: `--allow <RULE>` unlocks it.
   */
  protectedTierX?: "refuse" | "allow-flag";
}

export interface PolicyInput {
  findings: readonly PolicyFinding[];
  rules: RuleCatalog;
  flags: PolicyFlags;
  context: PolicyContext;
  suppressions?: readonly Suppression[];
  options?: PolicyOptions;
}

export type Decision = "pass" | "warn" | "block" | "protected" | "usage";

export interface AppliedSuppression {
  rule: string;
  line: number;
  reason: string;
}

export interface PolicyResult {
  decision: Decision;
  /** Findings after the policy, in input order, followed by the policy's own findings. */
  findings: PolicyFinding[];
  /** Rule IDs whose block was turned into a warning by `--force` (§7.3). */
  forced: string[];
  /** Tier X rule IDs refused on a protected instance; no flag unlocks them. */
  refused: string[];
  suppressed: AppliedSuppression[];
  /** Command-line errors; non-empty exactly when `decision` is `usage`. */
  usage: string[];
}

/** PERF rules that escalate warn → block on a protected instance (§5.3). */
export const PROTECTED_PERF_ESCALATION: ReadonlySet<string> = new Set(["PERF-UNBOUNDED-QUERY", "PERF-HOT-TABLE-SCAN", "PERF-NESTED-QUERY", "PERF-GETROWCOUNT"]);

/** CORR rules that predict a runtime exception; they block when the script also writes (§4.4). */
export const RUNTIME_FAILURE_CORR: ReadonlySet<string> = new Set([
  "CORR-UNDEFINED-VAR",
  "CORR-BR-CONTEXT",
  "CORR-CLIENT-API",
  "CORR-NEXT-BEFORE-QUERY",
  "CORR-AGG-NO-AGGREGATE",
]);

/** KB rules that refuse a run with --write: the script would write with fields the instance may not have (B-315). */
export const KB_WRITE_REFUSAL: ReadonlySet<string> = new Set(["KB-UNKNOWN-TABLE", "KB-UNKNOWN-FIELD", "KB-FIELD-ON-CHILD"]);

/** Rules the policy itself emits. Catalogue entries with the same ID take precedence. */
export const POLICY_RULES: readonly RuleDef[] = [
  { id: "WRITE-UNVERIFIED-FILTER", tier: "X", suppressible: false },
  { id: "META-UNUSED-ALLOW", tier: "R", suppressible: false },
  { id: "META-UNUSED-WRITE", tier: "R", suppressible: false },
];

const BULK_WRITE_RULES: ReadonlySet<string> = new Set(["WRITE-BULK", "WRITE-UNFILTERED-BULK"]);

/**
 * A query on a rotated or huge table without a time window (ARCH-19). It blocks with
 * `resolve: fix`; only `--allow-heavy` lowers it (to a warning), never `--force` or a comment.
 */
export const HEAVY_RULE = "PERF-HUGE-TABLE";

/** `--allow` of this rule also turns off the CLI's secret redaction for the run (reviews/07 §4.5). */
export const SECRET_REDACTION_RULE = "DATA-SECRET-FIELD";

export function decidePrerun(input: PolicyInput): PolicyResult {
  const { flags, context } = input;
  const rules = new Map<string, RuleDef>(POLICY_RULES.map((r) => [r.id, r]));
  for (const [id, def] of input.rules) rules.set(id, def);
  const tierOf = (rule: string): Tier => {
    const def = rules.get(rule);
    if (!def) throw new Error(`policy: finding for unregistered rule ${rule}`);
    return def.tier;
  };

  const usage = usageErrors(flags, rules);

  // 1. Default actions come from the rules, for the context they ran in.
  let findings: PolicyFinding[] = input.findings.map((f) => ({ ...f }));
  const hasWriteTier = findings.some((f) => tierOf(f.rule) !== "R");

  // 2. Escalations.
  findings.push(...unverifiedFilterFindings(findings));
  for (const f of findings) {
    if (f.action !== "warn") continue;
    if (context.protected && PROTECTED_PERF_ESCALATION.has(f.rule)) escalate(f, "fix");
    else if (flags.write && KB_WRITE_REFUSAL.has(f.rule)) escalate(f, "fix");
    else if (hasWriteTier && RUNTIME_FAILURE_CORR.has(f.rule)) escalate(f, "fix");
    else if (context.protected && f.rule === "WRITE-NO-ROLLBACK") {
      escalate(f, "approve");
      f.unlock = "--rollback";
    }
  }

  // 3. Downgrades: knowledge findings that cannot be trusted become information (B-315),
  // never on a protected instance, never a certain one, nor a --raw write refusal (B-253).
  if ((context.knowledgeStale || context.kbUnverified) && !context.protected) {
    for (const f of findings) if (f.rule.startsWith("KB-") && !f.certain && !rawRefusal(f, context)) f.action = "info";
  }

  // 4. Inline suppressions, only for suppressible tier-R rules: never a certain finding or a
  // --raw write refusal, which nothing would check instead (B-253).
  const suppressed: AppliedSuppression[] = [];
  findings = findings.filter((f) => {
    const s = input.suppressions?.find((s) => s.rule === f.rule && (s.line === undefined || s.line === f.line));
    if (!s || !isSuppressible(rules.get(f.rule)) || f.certain || rawRefusal(f, context)) return true;
    suppressed.push({ rule: f.rule, line: f.line, reason: s.reason });
    return false;
  });

  // 5. Tier unlocks. A flag on the command line is the only consent; --force never unlocks.
  const refuseX = context.protected && (input.options?.protectedTierX ?? "refuse") === "refuse";
  const refused = new Set<string>();
  for (const f of findings) {
    const tier = tierOf(f.rule);
    if (tier === "R") continue;
    f.resolve = "approve";
    if (tier === "X" && refuseX) {
      f.action = "block";
      delete f.unlock;
      refused.add(f.rule);
      continue;
    }
    f.unlock = tier === "W" ? "--write" : `--allow ${f.rule}`;
    const unlocked = tier === "W" ? flags.write : flags.allow.includes(f.rule);
    f.action = unlocked ? "info" : "block";
  }

  // The full scan the user accepted with --allow-heavy runs, with a warning.
  if (flags.allowHeavy) for (const f of findings) if (f.rule === HEAVY_RULE && f.action === "block") f.action = "warn";

  // 6. --force: blocks the agent could fix become warnings, within the limits of §7.3.
  const forced = new Set<string>();
  if (flags.force) {
    for (const f of findings) {
      if (f.action === "block" && isForceable(f, flags, context)) {
        f.action = "warn";
        forced.add(f.rule);
      }
    }
  }

  findings.push(...unusedFlagFindings(findings, flags, tierOf, rules));

  // 7. Decide.
  let decision: Decision = "pass";
  if (usage.length > 0) decision = "usage";
  else if ((context.protected && !flags.allowProtected) || refused.size > 0) decision = "protected";
  else if (findings.some((f) => f.action === "block")) decision = "block";
  else if (findings.some((f) => f.action === "warn")) decision = "warn";

  return { decision, findings, forced: [...forced], refused: [...refused], suppressed, usage };
}

function usageErrors(flags: PolicyFlags, rules: ReadonlyMap<string, RuleDef>): string[] {
  const errors: string[] = [];
  const hasReason = (flags.reason ?? "").trim() !== "";
  if (flags.write && !hasReason) errors.push('--write needs --reason "<why the change is made>"');
  if (flags.allowProtected && !hasReason) errors.push('a confirmed run on a protected instance needs --reason "<why the run is needed>"');
  for (const id of flags.allow) {
    if (!rules.has(id)) errors.push(`--allow ${id}: unknown rule ID`);
  }
  return errors;
}

function escalate(f: PolicyFinding, resolve: Resolve): void {
  f.action = "block";
  f.resolve = resolve;
}

function isSuppressible(def: RuleDef | undefined): boolean {
  if (!def || !def.suppressible || def.tier !== "R") return false;
  return def.id !== "ES-SYNTAX" && !def.id.startsWith("DATA-SECRET-");
}

/**
 * A --write refused for a name the knowledge lacks, under --raw (B-253): with no wrapper nothing
 * checks the name before the script runs, so no stale knowledge, comment or --force lifts it.
 */
function rawRefusal(f: PolicyFinding, context: PolicyContext): boolean {
  return Boolean(context.raw) && f.action === "block" && KB_WRITE_REFUSAL.has(f.rule);
}

function isForceable(f: PolicyFinding, flags: PolicyFlags, context: PolicyContext): boolean {
  if (f.rule === "ANALYZER-INTERNAL") return flags.write;
  if (f.certain || rawRefusal(f, context) || f.resolve !== "fix" || f.rule === "ES-SYNTAX" || f.rule === HEAVY_RULE) return false;
  return !(context.protected && f.rule.startsWith("KB-UNKNOWN-"));
}

/** KB-UNKNOWN-FIELD (or KB-FIELD-ON-CHILD) on the binding of a bulk write gives WRITE-UNVERIFIED-FILTER (§4.2, §7.1). */
function unverifiedFilterFindings(findings: readonly PolicyFinding[]): PolicyFinding[] {
  const out: PolicyFinding[] = [];
  const done = new Set<number | string>();
  for (const w of findings) {
    if (!BULK_WRITE_RULES.has(w.rule) || w.binding === undefined || done.has(w.binding)) continue;
    const kb = findings.find((k) => (k.rule === "KB-UNKNOWN-FIELD" || k.rule === "KB-FIELD-ON-CHILD") && k.binding === w.binding);
    if (!kb) continue;
    done.add(w.binding);
    out.push({
      rule: "WRITE-UNVERIFIED-FILTER",
      action: "block",
      resolve: "approve",
      line: w.line,
      column: w.column,
      snippet: w.snippet,
      binding: w.binding,
      message:
        `This bulk write filters on a field the knowledge cannot verify (line ${kb.line}). ` + "If the field does not exist, the filter may match every row.",
    });
  }
  return out;
}

/** Notices for flags that unlocked nothing (§5.3). Line 0: not tied to a source line. */
function unusedFlagFindings(
  findings: readonly PolicyFinding[],
  flags: PolicyFlags,
  tierOf: (rule: string) => Tier,
  rules: ReadonlyMap<string, RuleDef>,
): PolicyFinding[] {
  const notice = (rule: string, message: string): PolicyFinding => ({
    rule,
    action: "info",
    resolve: "fix",
    line: 0,
    column: 0,
    snippet: "",
    message,
  });
  const out: PolicyFinding[] = [];
  if (flags.write && !findings.some((f) => tierOf(f.rule) !== "R")) {
    out.push(notice("META-UNUSED-WRITE", "--write unlocked nothing: the script has no W or X finding. Drop --write."));
  }
  if (flags.allowHeavy && !findings.some((f) => f.rule === HEAVY_RULE)) {
    out.push(notice("META-UNUSED-ALLOW", "--allow-heavy unlocked nothing: the script reads no huge table without a time window. Drop it."));
  }
  for (const id of new Set(flags.allow)) {
    if (!rules.has(id) || findings.some((f) => f.rule === id)) continue;
    // B-216: this one also turns off the secret redaction of the run's output.
    const message =
      id === SECRET_REDACTION_RULE
        ? `--allow ${id} unlocked no finding; it only turns off the secret redaction of this run's output.`
        : `--allow ${id} unlocked nothing: the script has no ${id} finding. Drop it.`;
    out.push(notice("META-UNUSED-ALLOW", message));
  }
  return out;
}

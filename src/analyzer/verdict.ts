// The analyzer as the CLI uses it (B-210, SAN-10): analyse, apply the policy, and shape the
// answer for an agent — grouped findings, blocks first, at most 10, and one deterministic
// `next` sentence that says whether to edit the script or to ask the user (reviews/07 §2.2, §8).
// Pure: no I/O.

import { createHash } from "node:crypto";
import { ANALYZER_INTERNAL, FALLBACK_RULES } from "./fallback.js";
import { groupFindings } from "./group.js";
import { analyzeWithComments } from "./index.js";
import {
  decidePrerun,
  POLICY_PROPERTY_RULE,
  type AppliedSuppression,
  type Decision,
  type PolicyContext,
  type PolicyFinding,
  type PolicyFlags,
  type RuleCatalog,
  type RuleDef,
} from "./policy/prerun.js";
import { CORRECTNESS_RULES } from "./rules/correctness.js";
import { DANGEROUS_RULES } from "./rules/dangerous.js";
import { DATA_RULES, REDACTION_NOTE } from "./rules/data.js";
import { ES_RULE_DEFS } from "./rules/es.js";
import { HIDDEN_CHAR_RULES } from "./rules/hidden.js";
import { KB_RULES, SCHEMA_NAME, type AnalyzerKnowledge } from "./rules/kb.js";
import { FULL_SCAN_CONSENT, PERF_RULES } from "./rules/perf.js";
import { WRITE_TIER_RULES } from "./rules/write.js";
import { parseSuppressions, SUPPRESS_RULES, unusedSuppressions } from "./suppress.js";
import type { EsLevel, Finding } from "./types.js";

/** Every rule the run-time analyzer can report, with its tier. */
export const RULE_CATALOG: RuleCatalog = new Map<string, RuleDef>(
  [
    ...ES_RULE_DEFS,
    ...WRITE_TIER_RULES,
    ...DANGEROUS_RULES,
    ...DATA_RULES,
    ...KB_RULES,
    ...CORRECTNESS_RULES,
    ...PERF_RULES,
    ...FALLBACK_RULES,
    ...SUPPRESS_RULES,
    ...HIDDEN_CHAR_RULES,
  ].map((rule) => [rule.id, rule]),
);

export const MAX_SHOWN_FINDINGS = 10;

/** The first sentence of `next` when the analyzer failed (ANALYZER-INTERNAL): nothing was sent. */
const ANALYZER_FAILED = "The analyzer failed on this script (a bug in ai-4-snow), so it was not checked and not sent. Report the failure to the user.";

export interface Verdict {
  decision: Decision;
  engine: string;
  target: { es: EsLevel };
  /** "write" when the script has any W or X finding (what --write or --allow would unlock). */
  mode: "read" | "write";
  findings: Finding[];
  /** Findings not shown (beyond the first 10). */
  omitted: number;
  forced: string[];
  refused: string[];
  /** The protected instance is read-only and the script (or `--write`) would write: no flag unlocks it (OD-11, B-227). */
  writeRefused?: true;
  /** Findings lowered by an inline suppression comment (§7.2). */
  suppressed: AppliedSuppression[];
  usage: string[];
  next?: string;
  /** SHA-256 of the script as decoded: the script the analyzer judged and the user is shown. */
  scriptHash: string;
  /** The knowledge build the KB rules checked the script against; absent when they did not run. */
  knowledge?: { build: string; stale: boolean };
  /**
   * The runtime schema assertion (§5.3, SAN-20): table → fields the knowledge could not confirm
   * (the KB-UNKNOWN-TABLE, KB-UNKNOWN-FIELD and KB-FIELD-ON-CHILD names), checked by the wrapper
   * before the script's first line. Whenever the knowledge flags such a name (B-253), stale or
   * not, and whatever the policy did with the finding; never with --raw (no wrapper).
   */
  schemaAssertions?: Record<string, string[]>;
  /** What the knowledge has instead of an asserted name (`table` or `table.field` → full names), for the A4S_SCHEMA error. */
  schemaSuggestions?: Record<string, string[]>;
}

export interface JudgeOptions {
  raw?: boolean;
  rollback?: boolean;
  flags: PolicyFlags;
  context: PolicyContext;
  /** Show `info` findings too (check, --verbose). */
  includeInfo?: boolean;
  /** Show every finding (check --all). */
  all?: boolean;
  /** The knowledge build of the target instance, for the KB rules (B-315). Stale knowledge sets `context.knowledgeStale`. */
  knowledge?: AnalyzerKnowledge;
  /** The resolved target (target.ts); es5 in the global scope when absent. */
  target?: { es: EsLevel; scope: string };
}

export function scriptHash(script: string): string {
  return createHash("sha256").update(script, "utf8").digest("hex");
}

const ACTION_ORDER: Record<string, number> = { block: 0, warn: 1, info: 2 };

/**
 * The `next` of a write refused on a protected instance (OD-11, B-227): `refused` are its W and X
 * rules, none when `--write` alone was refused. It names no flag: none unlocks a write there, so
 * the agent must not look for one.
 */
export function readOnlyNext(refused: readonly string[]): string {
  const what = refused.length ? `${refused.join(", ")} never run` : "A write never runs";
  return `${what} on a protected instance: it is read-only, and no flag unlocks that. Tell the user; use an unprotected development instance instead.`;
}

/** The `next` of a script that writes the reserved `ai4snow.policy` property (OD-31): no flag unlocks it. */
const POLICY_PROPERTY_NEXT =
  "Remove the write to ai4snow.policy: that property is reserved, and only the instance owner sets it, in the instance. No flag unlocks it. Tell the user.";

/** The one-sentence instruction for the agent (§8.2), or undefined when nothing blocks. */
export function nextStep(findings: readonly Finding[], refused: readonly string[], decision: Decision, writeRefused = false): string | undefined {
  if (decision !== "block" && decision !== "protected") return undefined;
  if (writeRefused) return readOnlyNext(refused);
  // Counted as the agent sees them: one entry per rule and message.
  const blocks = groupFindings(findings.filter((f) => f.action === "block"));
  if (blocks.some((f) => f.rule === POLICY_PROPERTY_RULE)) return POLICY_PROPERTY_NEXT;
  const fix = blocks.filter((f) => f.resolve === "fix");
  // A script the analyzer failed on is sent unchecked only as an approved write (--force
  // --write): without a write finding, `next` names no flag, only the bug to report.
  const failed = blocks.some((f) => f.rule === ANALYZER_INTERNAL);
  const writes = findings.some((f) => (RULE_CATALOG.get(f.rule)?.tier ?? "R") !== "R");
  const approve = blocks.filter((f) => f.resolve === "approve" && f.unlock && (writes || !failed));
  const parts: string[] = failed ? [ANALYZER_FAILED] : [];
  if (fix.length) parts.push(`Fix the ${fix.length} finding(s) with resolve=fix and run again.`);
  if (approve.length) {
    const flags = [...new Set(approve.flatMap((f) => (f.unlock ?? "").split(" --").map((part, i) => (i ? `--${part}` : part))))].filter(Boolean);
    // --allow takes one comma-separated list (a repeated --allow keeps only the last).
    const allowed = flags
      .filter((flag) => flag.startsWith("--allow "))
      .map((flag) => flag.slice("--allow ".length))
      .sort();
    const others = flags.filter((flag) => !flag.startsWith("--allow ")).sort();
    const unlock = [...others, ...(allowed.length ? [`--allow ${allowed.join(",")}`] : [])];
    const reason = others.includes("--write") || allowed.length ? ' --reason "<why>"' : "";
    parts.push(`This script writes data or calls out. Show it to the user; only if they approve, rerun with ${unlock.join(" ")}${reason}.`);
  }
  return parts.join(" ") || "Do not send this script; report the findings to the user.";
}

const sortedEntries = <T>(map: Map<string, T>): Array<[string, T]> => [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** The schemaRef of a finding when the wrapper can assert it: plain table and field names only. */
const assertable = (f: PolicyFinding): PolicyFinding["schemaRef"] => {
  const ref = f.schemaRef;
  return ref && SCHEMA_NAME.test(ref.table) && (ref.field === undefined || SCHEMA_NAME.test(ref.field)) ? ref : undefined;
};

/** A protected instance refuses every flag these sentences offer (B-227), so its findings drop them. */
const FLAG_ADVICE = [` ${REDACTION_NOTE}`, ` ${FULL_SCAN_CONSENT}`];

function withoutFlagAdvice(f: PolicyFinding): void {
  for (const advice of FLAG_ADVICE) {
    f.message = f.message.replace(advice, "");
    if (f.fix !== undefined) f.fix = f.fix.replace(advice, "");
  }
}

/** table → fields of the KB-UNKNOWN-* findings (suppressed ones too: the platform decides). */
export function schemaAssertions(findings: readonly PolicyFinding[]): Record<string, string[]> | undefined {
  const out = new Map<string, Set<string>>();
  for (const f of findings) {
    const ref = assertable(f);
    if (!ref) continue;
    const fields = out.get(ref.table) ?? new Set<string>();
    if (ref.field !== undefined) fields.add(ref.field);
    out.set(ref.table, fields);
  }
  if (!out.size) return undefined;
  return Object.fromEntries(sortedEntries(out).map(([table, fields]) => [table, [...fields].sort()]));
}

/** `table` or `table.field` → the did-you-mean of the asserted KB-UNKNOWN-* names, at most 3 per name. */
export function schemaSuggestions(findings: readonly PolicyFinding[]): Record<string, string[]> | undefined {
  const out = new Map<string, string[]>();
  for (const f of findings) {
    const ref = assertable(f);
    if (!ref?.suggestions?.length) continue;
    const name = ref.field === undefined ? ref.table : `${ref.table}.${ref.field}`;
    const names = out.get(name) ?? [];
    for (const suggestion of ref.suggestions) if (names.length < 3 && !names.includes(suggestion)) names.push(suggestion);
    out.set(name, names);
  }
  return out.size ? Object.fromEntries(sortedEntries(out)) : undefined;
}

export function judgeScript(script: string, options: JudgeOptions): Verdict {
  const { knowledge, target } = options;
  const { analysis, comments, source } = analyzeWithComments(script, {
    ...(options.raw ? { raw: true } : {}),
    ...(options.rollback ? { rollback: true } : {}),
    ...(knowledge ? { knowledge } : {}),
    ...(target ? { es: target.es, scope: target.scope } : {}),
  });
  const inline = parseSuppressions(comments, source, RULE_CATALOG, { protected: options.context.protected });
  const policy = decidePrerun({
    findings: [...analysis.findings, ...inline.findings],
    rules: RULE_CATALOG,
    flags: options.flags,
    context: {
      ...options.context,
      ...(knowledge?.stale ? { knowledgeStale: true } : {}),
      ...(options.raw ? { raw: true } : {}),
      ...(analysis.parsed ? {} : { unparsed: true }),
    },
    suppressions: inline.suppressions,
  });
  policy.findings.push(...unusedSuppressions(inline.suppressions, policy.suppressed, source));
  if (options.context.protected) policy.findings.forEach(withoutFlagAdvice);
  const mode = analysis.findings.some((f) => (RULE_CATALOG.get(f.rule)?.tier ?? "R") !== "R") ? "write" : "read";
  const visible = policy.findings.filter((f) => options.includeInfo || f.action !== "info");
  const grouped = groupFindings(visible.map(({ binding: _binding, schemaRef: _schemaRef, certain: _certain, ...finding }) => finding)).sort(
    (a, b) => (ACTION_ORDER[a.action] ?? 3) - (ACTION_ORDER[b.action] ?? 3) || a.line - b.line || a.column - b.column,
  );
  const shown = options.all ? grouped : grouped.slice(0, MAX_SHOWN_FINDINGS);
  const next = nextStep(policy.findings, policy.refused, policy.decision, policy.writeRefused);
  // B-253: every name the knowledge flags is asserted, stale or not, forced, suppressed or not;
  // --raw posts no wrapper, so nothing can assert.
  const assertions = !options.raw && knowledge ? schemaAssertions(analysis.findings) : undefined;
  const suggestions = assertions ? schemaSuggestions(analysis.findings) : undefined;
  return {
    decision: policy.decision,
    engine: analysis.engine,
    target: analysis.target,
    mode,
    findings: shown,
    omitted: grouped.length - shown.length,
    forced: policy.forced,
    refused: policy.refused,
    ...(policy.writeRefused ? { writeRefused: true as const } : {}),
    suppressed: policy.suppressed,
    usage: policy.usage,
    ...(next ? { next } : {}),
    scriptHash: scriptHash(script),
    ...(knowledge ? { knowledge: { build: knowledge.build, stale: Boolean(knowledge.stale) } } : {}),
    ...(assertions ? { schemaAssertions: assertions } : {}),
    ...(suggestions ? { schemaSuggestions: suggestions } : {}),
  };
}

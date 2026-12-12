// The analyzer as the CLI uses it (B-210, SAN-10): analyse, apply the policy, and shape the
// answer for an agent — grouped findings, blocks first, at most 10, and one deterministic
// `next` sentence that says whether to edit the script or to ask the user (reviews/07 §2.2, §8).
// Pure: no I/O.

import { createHash } from "node:crypto";
import { FALLBACK_RULES } from "./fallback.js";
import { groupFindings } from "./group.js";
import { analyzeWithComments } from "./index.js";
import { decidePrerun, type AppliedSuppression, type Decision, type PolicyContext, type PolicyFlags, type RuleCatalog, type RuleDef } from "./policy/prerun.js";
import { CORRECTNESS_RULES } from "./rules/correctness.js";
import { DANGEROUS_RULES } from "./rules/dangerous.js";
import { DATA_RULES } from "./rules/data.js";
import { ES_RULE_DEFS } from "./rules/es.js";
import { KB_RULES, type AnalyzerKnowledge } from "./rules/kb.js";
import { PERF_RULES } from "./rules/perf.js";
import { WRITE_TIER_RULES } from "./rules/write.js";
import { parseSuppressions, SUPPRESS_RULES, unusedSuppressions } from "./suppress.js";
import type { EsLevel, Finding } from "./types.js";

/** Every rule the run-time analyzer can report, with its tier. */
export const RULE_CATALOG: RuleCatalog = new Map<string, RuleDef>(
  [...ES_RULE_DEFS, ...WRITE_TIER_RULES, ...DANGEROUS_RULES, ...DATA_RULES, ...KB_RULES, ...CORRECTNESS_RULES, ...PERF_RULES, ...FALLBACK_RULES, ...SUPPRESS_RULES].map(
    (rule) => [rule.id, rule],
  ),
);

export const MAX_SHOWN_FINDINGS = 10;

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
  /** Findings lowered by an inline suppression comment (§7.2). */
  suppressed: AppliedSuppression[];
  usage: string[];
  next?: string;
  /** SHA-256 of the script as decoded (what the user approves, B-227). */
  scriptHash: string;
  /** The knowledge build the KB rules checked the script against; absent when they did not run. */
  knowledge?: { build: string; stale: boolean };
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
}

export function scriptHash(script: string): string {
  return createHash("sha256").update(script, "utf8").digest("hex");
}

const ACTION_ORDER: Record<string, number> = { block: 0, warn: 1, info: 2 };

/** The one-sentence instruction for the agent (§8.2), or undefined when nothing blocks. */
export function nextStep(findings: readonly Finding[], refused: readonly string[], decision: Decision): string | undefined {
  if (decision !== "block" && decision !== "protected") return undefined;
  // Counted as the agent sees them: one entry per rule and message.
  const blocks = groupFindings(findings.filter((f) => f.action === "block"));
  const fix = blocks.filter((f) => f.resolve === "fix");
  const approve = blocks.filter((f) => f.resolve === "approve" && f.unlock);
  const parts: string[] = [];
  if (fix.length) parts.push(`Fix the ${fix.length} finding(s) with resolve=fix and run again.`);
  if (approve.length) {
    const flags = [...new Set(approve.flatMap((f) => (f.unlock ?? "").split(" --").map((part, i) => (i ? `--${part}` : part))))].filter(Boolean);
    // --allow takes one comma-separated list (a repeated --allow keeps only the last).
    const allowed = flags.filter((flag) => flag.startsWith("--allow ")).map((flag) => flag.slice("--allow ".length)).sort();
    const others = flags.filter((flag) => !flag.startsWith("--allow ")).sort();
    const unlock = [...others, ...(allowed.length ? [`--allow ${allowed.join(",")}`] : [])];
    const reason = others.includes("--write") || allowed.length ? ' --reason "<why>"' : "";
    parts.push(`This script writes data or calls out. Show it to the user; only if they approve, rerun with ${unlock.join(" ")}${reason}.`);
  }
  if (refused.length) parts.push(`${refused.join(", ")} never run on a protected instance: tell the user; no flag unlocks it.`);
  return parts.join(" ") || "Do not send this script; report the findings to the user.";
}

export function judgeScript(script: string, options: JudgeOptions): Verdict {
  const { knowledge } = options;
  const { analysis, comments, source } = analyzeWithComments(script, { ...(options.raw ? { raw: true } : {}), ...(options.rollback ? { rollback: true } : {}), ...(knowledge ? { knowledge } : {}) });
  const inline = parseSuppressions(comments, source, RULE_CATALOG);
  const policy = decidePrerun({
    findings: [...analysis.findings, ...inline.findings],
    rules: RULE_CATALOG,
    flags: options.flags,
    context: knowledge?.stale ? { ...options.context, knowledgeStale: true } : options.context,
    suppressions: inline.suppressions,
  });
  policy.findings.push(...unusedSuppressions(inline.suppressions, policy.suppressed, source));
  const mode = analysis.findings.some((f) => (RULE_CATALOG.get(f.rule)?.tier ?? "R") !== "R") ? "write" : "read";
  const visible = policy.findings.filter((f) => options.includeInfo || f.action !== "info");
  const grouped = groupFindings(visible.map(({ binding: _binding, ...finding }) => finding)).sort(
    (a, b) => (ACTION_ORDER[a.action] ?? 3) - (ACTION_ORDER[b.action] ?? 3) || a.line - b.line || a.column - b.column,
  );
  const shown = options.all ? grouped : grouped.slice(0, MAX_SHOWN_FINDINGS);
  const next = nextStep(policy.findings, policy.refused, policy.decision);
  return {
    decision: policy.decision,
    engine: analysis.engine,
    target: analysis.target,
    mode,
    findings: shown,
    omitted: grouped.length - shown.length,
    forced: policy.forced,
    refused: policy.refused,
    suppressed: policy.suppressed,
    usage: policy.usage,
    ...(next ? { next } : {}),
    scriptHash: scriptHash(script),
    ...(knowledge ? { knowledge: { build: knowledge.build, stale: Boolean(knowledge.stale) } } : {}),
  };
}

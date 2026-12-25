// The bypass suite's shared helpers (FIX-222 moved them out of test/analyzer/bypass.test.js byte-identically, with
// `export`, for the files the suite is split into): the rules the pre-run decision knows, the analysis as `run` runs
// it, the flags, and the verdicts.
import { approvalsOf } from "./approve.mjs";
import { analyzeFailClosed, createSource, parseSource, syntaxFinding, fallbackFindings, FALLBACK_RULES } from "../../build/analyzer/index.js";
import { walk } from "../../build/analyzer/walk.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { CORRECTNESS_RULES } from "../../build/analyzer/rules/correctness.js";
import { WRITE_TIER_RULES, writeRule } from "../../build/analyzer/rules/write.js";
import { DANGEROUS_RULES, dangerousRule } from "../../build/analyzer/rules/dangerous.js";
import { NEVER_RULE_DEFS, neverRule } from "../../build/analyzer/rules/never.js";
import { UNRESOLVED_TABLE_RULES, unresolvedTableRules } from "../../build/analyzer/rules/unresolved-table.js";
import { UNMODELED_RULES, unmodeledRule, withoutRepeatedNever } from "../../build/analyzer/rules/unmodeled.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { QUERY_SCRIPT_RULES, queryGrowthRule, queryScriptRule } from "../../build/analyzer/rules/query-script.js";

export const RULES = new Map(
  [
    ...WRITE_TIER_RULES,
    ...DANGEROUS_RULES,
    ...NEVER_RULE_DEFS,
    ...UNRESOLVED_TABLE_RULES,
    ...UNMODELED_RULES,
    ...QUERY_SCRIPT_RULES,
    ...FALLBACK_RULES,
    // The text scan also refuses a computed member name it cannot spell (FIX-041) and a write on a record nothing loads (FIX-088).
    ...CORRECTNESS_RULES.filter((r) => r.id === "META-WRAPPER-INTERNAL" || r.id === "CORR-UPDATE-UNLOADED"),
    { id: "ES-SYNTAX", tier: "R", suppressible: false },
  ].map((r) => [r.id, r]),
);

// As the analyzer runs them: a failure of the walk or of the scan fails closed (review round 7).
// `files`: the text of each `--file` by its parameter's name, as `run` hands them to the analyzer (FIX-064).
export function analyze(script, files) {
  const source = createSource(script);
  return analyzeFailClosed(source, { files }, () => {
    const parsed = parseSource(source);
    // EXEC-UNMODELED (FIX-152) as the analyzer runs it: outside a frame, one never refusal per row; and FIX-156's step 6
    // after it, with its reader.
    const [growth, reader] = [{}, {}];
    const findings = parsed.ok
      ? withoutRepeatedNever(
          walk(
            parsed.program,
            [
              writeRule(),
              dangerousRule(),
              neverRule({ files }),
              ...unresolvedTableRules(),
              queryScriptRule({ growth, files }),
              unmodeledRule({ files, reader }),
              queryGrowthRule(growth, reader),
            ],
            { source },
          ).findings,
        )
      : [syntaxFinding(source, parsed.error), ...fallbackFindings(source, { files })];
    return { engine: "test", target: { es: "es5" }, parsed: parsed.ok, findings };
  }).findings;
}

export const flags = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
export const decide = (findings, over = {}, context = { protected: false }) => decidePrerun({ findings, rules: RULES, flags: flags(over), context }).decision;
export const tierOf = (rule) => RULES.get(rule).tier;
/** A Rhino-only line the parser refuses: only the text scan judges what follows. */
export const RHINO_LINE = "for each (var x in [1]) {}\n";
/** A member chain deeper than the walk's recursion: the walk fails, and the text scan judges the script beside an ANALYZER-INTERNAL that no flag lowers (FIX-112). */
export const WALK_CRASH = `var kgfixPad = {};\nkgfixPad${".k".repeat(10000)};\n`;
export const ES2021 = { es: "es2021", scope: "global" };
/** The `--allow` entries for a verdict's tier-X findings, but those of the `except` rules (B-260). */
export const tierXOf = (verdict, except = new Set()) =>
  approvalsOf(verdict.findings, (f) => RULES.has(f.rule) && tierOf(f.rule) === "X" && !except.has(f.rule));
export const judgeTagged = (script, over = {}) => judgeScript(script, { flags: flags(over), context: { protected: false }, all: true, target: ES2021 });
export const refused = (verdict) => verdict.decision === "block" || verdict.decision === "protected";

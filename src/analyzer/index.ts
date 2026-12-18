// Entry point of the pre-run script analyzer (reviews/07). Pure: no I/O.
// It parses the script and runs the rule walk; a script that does not parse gets the ES
// findings plus the fallback scan (fallback.ts), and an internal error fails closed. The
// hidden-character scan (rules/hidden.ts, B-021) and the trailer look-alike rule
// (rules/trailer.ts, B-020) judge the script in all three cases. More rule passes and the
// policy decision are added by later items.

import { analyzeFailClosed, internalErrorOf, scanOrRefuse } from "./fallback.js";
import { parseSource } from "./parse.js";
import { correctnessRule } from "./rules/correctness.js";
import { dangerousRule } from "./rules/dangerous.js";
import { dataRule } from "./rules/data.js";
import { esRule, unparsedFindings } from "./rules/es.js";
import { frameRule, frameUnparsedFinding } from "./rules/frame.js";
import { HIDDEN_CHAR_RULE, commentSplitFindings, hiddenCharFindings } from "./rules/hidden.js";
import { kbRule, type KbSink } from "./rules/kb.js";
import { NO_DATA_TRUST, neverRecordKeysOverFinding, neverRule } from "./rules/never.js";
import { NEVER_RECORD_KEYS_MAX } from "../never/index.js";
import { perfRule } from "./rules/perf.js";
import { queryScriptRule } from "./rules/query-script.js";
import { mergeTargets, targetsRule, type TargetsSink } from "./rules/targets.js";
import { knowledgeHooks, recordTracker } from "./rules/records.js";
import { trailerFindings } from "./rules/trailer.js";
import { holdTrimmed, unresolvedTableRules } from "./rules/unresolved-table.js";
import { unmodeledRule, withoutRepeatedNever } from "./rules/unmodeled.js";
import { writeRule } from "./rules/write.js";
import type { Comment, Program } from "../../vendor/acorn/acorn.mjs";
import { createSource, type Source } from "./source.js";
import { readsLikely, walk } from "./walk.js";
import { DEFAULT_ES_LEVEL, ENGINE_VERSION, type Analysis, type AnalyzeOptions } from "./types.js";

export { createSource, normalizeText, type Source } from "./source.js";
export { parseSource, syntaxFinding, PARSE_ECMA_VERSION, type ParseResult, type SyntaxProblem } from "./parse.js";
export { analyzeFailClosed, fallbackFindings, maskSource, internalFinding, ANALYZER_INTERNAL, FALLBACK_RULES } from "./fallback.js";
export * from "./types.js";
export { groupFindings } from "./group.js";
export { esRule, ES_RULE_DEFS, rhinoExtensionFindings, unparsedFindings } from "./rules/es.js";
export { kbRule, KB_RULES, type AnalyzerKnowledge, type KnowledgeSchema } from "./rules/kb.js";
export * from "./target.js";

export function analyzeScript(script: string, options: AnalyzeOptions = {}): Analysis {
  return analyzeWithComments(script, options).analysis;
}

/** The analysis plus the parsed comments (empty when the script did not parse), for suppressions. */
export function analyzeWithComments(script: string, options: AnalyzeOptions = {}): { analysis: Analysis; comments: Comment[]; source: Source } {
  const source = createSource(script);
  let comments: Comment[] = [];
  let program: Program | undefined;
  const analysis = analyzeFailClosed(source, options, () => {
    const parsed = parseSource(source, { raw: options.raw });
    if (parsed.ok) ({ comments, program } = parsed);
    const es = options.es ?? DEFAULT_ES_LEVEL;
    const hooks = options.knowledge ? knowledgeHooks(options.knowledge) : {};
    const sink: TargetsSink = {};
    // Two rules read what the script does with its records; correctnessRule runs the tracker. Both
    // only report, so they judge a record that may be anything else too (FIX-142).
    const tracker = recordTracker({ doubted: true });
    // The literal write targets of the scripts of the script's `javascript:` values (FIX-113).
    const bodySink: TargetsSink = {};
    // A text scan that fails leaves, beside the parse error, an ANALYZER-INTERNAL that no flag
    // lowers (B-259 review round 7).
    const scan = parsed.ok ? undefined : scanOrRefuse(source, { raw: options.raw, files: options.files, frame: options.frame, knowledge: options.knowledge });
    const kb: KbSink = {};
    // A write the parameters name through `.trim()` holds where code from a string runs (FIX-159, holdTrimmed).
    const findings = parsed.ok
      ? holdTrimmed(
          walk(
            parsed.program,
            [
              esRule({ es, source, global: options.scope === "global" }),
              writeRule({ rollback: options.rollback, ...hooks }),
              dangerousRule(hooks.hasScriptField ? { hasScriptField: hooks.hasScriptField } : {}),
              neverRule({ files: options.files, raw: options.raw, knowledge: options.knowledge, tracker }, sink),
              ...unresolvedTableRules({ raw: options.raw, frame: options.frame, ...(options.files ? { files: options.files } : {}) }),
              // After the never rule too: its `finish` leaves in the sink what the script lets it trust.
              queryScriptRule({
                ...(options.files ? { files: options.files } : {}),
                ...(options.frame ? { frame: true } : {}),
                ...(options.knowledge ? { knowledge: options.knowledge } : {}),
                ...(options.raw ? { raw: true } : {}),
                targets: bodySink,
                trust: () => sink.dataTrust?.() ?? NO_DATA_TRUST,
              }),
              dataRule(),
              // The KB and PERF rules only add findings: they judge the record of a helper that may not be the wrapper's (FIX-141).
              readsLikely(kbRule(options.knowledge, { raw: options.raw, write: options.write, sink: kb })),
              correctnessRule({ raw: options.raw, scoped: options.scoped ?? (options.scope !== undefined && options.scope !== "global"), tracker, ...hooks }),
              readsLikely(perfRule({ ...hooks, raw: options.raw, tracker })),
              // Outside a frame a form the analyzer does not model is X, never-blocked where the text can name a never-list target (FIX-152); in one the frame refuses it.
              ...(options.frame ? [frameRule()] : [unmodeledRule({ raw: options.raw, files: options.files })]),
              // After the never rule: its `finish` leaves in the sink the fields this one reads.
              targetsRule(sink, options.knowledge),
            ],
            { source, raw: options.raw === true },
          ).findings,
        )
      : [...unparsedFindings(source, parsed.error, { raw: options.raw }), ...scan!.findings];
    const judged = parsed.ok ? withoutRepeatedNever(findings) : findings;
    const targets = mergeTargets(mergeTargets(sink.targets, bodySink.targets), scan?.targets);
    // Each script hands before() at most as many sys_ids as it reads; the script and its values' scripts together too (FIX-273).
    if ((targets?.recordKeys?.length ?? 0) > NEVER_RECORD_KEYS_MAX) judged.push(neverRecordKeysOverFinding(targets!.recordKeys!.length));
    return {
      engine: ENGINE_VERSION,
      target: { es },
      parsed: parsed.ok,
      findings: judged,
      ...(targets ? { targets } : {}),
      ...(scan?.error !== undefined ? { internalError: internalErrorOf(scan.error) } : {}),
      ...(kb.checkExempted ? { checkExempted: true as const } : {}),
    };
  });
  // In a frame, a script the analyzer could not read through is refused whole (B-967).
  if (options.frame && !analysis.parsed) analysis.findings.push(frameUnparsedFinding());
  // Outside the fail-closed path: a parse error or an analyzer failure never skips them. A loop,
  // not a spread: the arguments of one call are bounded. Both read the parsed literals and comments
  // where the script parsed; otherwise the trailer rule reads the text scan's, and the
  // hidden-character rule refuses what the scan cannot tell wherever it stands (FIX-208), and an
  // HTML-like comment the engine reads otherwise than the parse or the scan (FIX-208, the lead's
  // call of 01:10).
  const parsed = program ? { program, comments } : undefined;
  const hidden = [...hiddenCharFindings(source, parsed), ...commentSplitFindings(source, parsed)];
  // One META-HIDDEN-CHAR finding per line: a javascript: value's (FIX-208, query-body.ts) gives way to its line's own.
  const lines = new Set(hidden.map((f) => f.line));
  if (lines.size) analysis.findings = analysis.findings.filter((f) => f.rule !== HIDDEN_CHAR_RULE || !lines.has(f.line));
  for (const finding of hidden) analysis.findings.push(finding);
  for (const finding of trailerFindings(source, parsed)) analysis.findings.push(finding);
  return { analysis, comments, source };
}

// Entry point of the pre-run script analyzer (reviews/07). Pure: no I/O.
// For now it parses, reports syntax errors with the fallback scan (fallback.ts) and fails
// closed on an internal error; the rule passes and the policy decision are added by later
// items.

import { analyzeFailClosed, fallbackFindings } from "./fallback.js";
import { parseSource, syntaxFinding } from "./parse.js";
import { createSource } from "./source.js";
import { DEFAULT_ES_LEVEL, ENGINE_VERSION, type Analysis, type AnalyzeOptions } from "./types.js";

export { createSource, normalizeText, type Source } from "./source.js";
export { parseSource, syntaxFinding, PARSE_ECMA_VERSION, type ParseResult, type SyntaxProblem } from "./parse.js";
export { analyzeFailClosed, fallbackFindings, maskSource, internalFinding, ANALYZER_INTERNAL, FALLBACK_RULES } from "./fallback.js";
export * from "./types.js";

export function analyzeScript(script: string, options: AnalyzeOptions = {}): Analysis {
  const source = createSource(script);
  return analyzeFailClosed(source, options, () => {
    const parsed = parseSource(source, { raw: options.raw });
    return {
      engine: ENGINE_VERSION,
      target: { es: options.es ?? DEFAULT_ES_LEVEL },
      parsed: parsed.ok,
      findings: parsed.ok ? [] : [syntaxFinding(source, parsed.error, { raw: options.raw }), ...fallbackFindings(source)],
    };
  });
}

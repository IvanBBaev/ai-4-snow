// What the CLI uses of the analyzer (FIX-160). scripts/bundle-analyzer.mjs bundles this module and every
// analyzer module it reaches into build/analyzer.js, the one file of the analyzer the CLI loads (src/analyzer.ts).
// A name the CLI needs is added here; attempts.ts, the CLI's own state and no analysis, is not part of it.

export { analyzerFailed, inWriteMode, judgeScript, queryBodyUnread, readOnlyNext, type Verdict } from "./verdict.js";
export { ANALYZER_INTERNAL } from "./fallback.js";
export { SCHEMA_NAME, type AnalyzerKnowledge } from "./rules/kb.js";
export type { UnreadKnowledge } from "./api.js";
export { createSource } from "./source.js";
export { suggest } from "./suggest.js";
export { ES_LEVELS, ES_PROBE_RESULT, ES_PROBE_SCRIPT, isGlobalScope, resolveTarget, type GlobalCapability, type ScopeLookup, type Target } from "./target.js";

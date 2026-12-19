// Target resolution (reviews/07 §3.3, SAN-18; R-22): the scope a script is judged for and the
// ES level the ES rules check it against. Pure: no I/O; the CLI reads the knowledge's
// scopes.tsv and the instance's capability record and hands them in.
//
// First match wins:
//   1. `--es es5|es2021`. es2021 in the global scope needs a capability probe of that
//      instance (R-22); without one the flag is refused.
//   2. `--scope <sys_id|namespace>` other than global: the scope's `js_level` in the knowledge
//      (`es_latest` → es2021; `helsinki_es5`, `traditional`, empty or unknown → es5). A scope the
//      current knowledge does not list is KB-UNKNOWN-SCOPE (usage error); without knowledge, or
//      with stale knowledge, the target stays es5.
//   3. Global: the capability probe's result while its build tag is still the instance's, else es5.
// Scoped execution is not available yet (B-220): a non-global target only feeds the analyzer.

import { DEFAULT_ES_LEVEL, type EsLevel } from "./types.js";

export const ES_LEVELS: readonly EsLevel[] = ["es5", "es2021"];

/** Where the target ES level came from. */
export type TargetSource = "flag" | "scope" | "probe" | "default";

export interface Target {
  /** "global", or the scope as the user named it. */
  scope: string;
  es: EsLevel;
  source: TargetSource;
}

/** A capability probe result for the instance's global scope that is still valid. */
export interface GlobalCapability {
  globalEs: EsLevel;
  /** The build tag the probe ran on. */
  build: string;
}

/** What the CLI knows about a scope from the knowledge build of the instance. */
export type ScopeLookup = { known: true; jsLevel: string } | { known: false; stale: boolean; suggestions?: string[]; built: string } | undefined;

export interface TargetInput {
  /** `--es`. */
  es?: string;
  /** `--scope`; global when absent. */
  scope?: string;
  /** The scope in the knowledge; undefined when there is no usable knowledge. */
  lookup?: ScopeLookup;
  capability?: GlobalCapability;
}

export type TargetResolution = { ok: true; target: Target } | { ok: false; rule?: "KB-UNKNOWN-SCOPE"; message: string; hint?: string };

/**
 * The harmless compile test of the global capability probe (§3.3): ES2015+ syntax only, no
 * table, no write. A platform that compiles it returns "1"; one that does not refuses it as a
 * compilation error, and nothing of it runs.
 */
export const ES_PROBE_SCRIPT = "let a = 1; const b = () => a; return `${b()}`;";

/** The value ES_PROBE_SCRIPT returns where it compiles. */
export const ES_PROBE_RESULT = "1";

export function isGlobalScope(scope: string | undefined): boolean {
  return scope === undefined || scope === "global";
}

/** scopes.tsv js_level → ES level: only `es_latest` (ES12 mode) is es2021. */
export function esForJsLevel(jsLevel: string): EsLevel {
  return jsLevel.trim().toLowerCase() === "es_latest" ? "es2021" : "es5";
}

export function resolveTarget(input: TargetInput): TargetResolution {
  const scope = input.scope ?? "global";
  if (!scope.trim()) return { ok: false, message: "--scope requires a non-empty value" };
  const global = isGlobalScope(input.scope);
  if (input.es !== undefined) {
    if (!(ES_LEVELS as readonly string[]).includes(input.es)) return { ok: false, message: `--es takes ${ES_LEVELS.join(" or ")}, not "${input.es}"` };
    const es = input.es as EsLevel;
    if (es !== DEFAULT_ES_LEVEL && global && input.capability?.globalEs !== es) {
      return {
        ok: false,
        message: `--es ${es} in the global scope needs a capability probe of this instance that proved it (R-22); the target stays ${DEFAULT_ES_LEVEL}`,
        hint: "write ES5, or ask the user whether to run: ai-4-snow probe --capabilities -i <name>",
      };
    }
    return { ok: true, target: { scope, es, source: "flag" } };
  }
  if (!global) {
    const lookup = input.lookup;
    if (lookup?.known) return { ok: true, target: { scope, es: esForJsLevel(lookup.jsLevel), source: "scope" } };
    if (lookup && !lookup.stale) {
      const near = lookup.suggestions?.length ? `; did you mean ${lookup.suggestions.join(", ")}?` : "";
      return {
        ok: false,
        rule: "KB-UNKNOWN-SCOPE",
        message: `KB-UNKNOWN-SCOPE: the scope ${scope} is not in the knowledge of this instance (${lookup.built})${near}`,
        hint: "pass a sys_id or namespace from scopes.tsv (ai-4-snow kb grep <name> --in scopes)",
      };
    }
    return { ok: true, target: { scope, es: DEFAULT_ES_LEVEL, source: "default" } };
  }
  if (input.capability) return { ok: true, target: { scope, es: input.capability.globalEs, source: "probe" } };
  return { ok: true, target: { scope, es: DEFAULT_ES_LEVEL, source: "default" } };
}

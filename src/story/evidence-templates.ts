// The evidence POSTs as golden templates (B-967; OD-53 I4-U20, OD-52 I4-Q7). Pure: no I/O.
//
// The preview, the apply, the CHECK and `history resolve` each post one script the CLI generates: a
// fixed template whose only parameters sit in the A4S.params literal that protocol.ts's wrapScript
// writes. Each registers its generator here in its own item (B-911, B-916, B-918, B-921), and
// test/story/evidence-templates.test.js holds every registered one to that: it reads none of its
// parameters, handing them to wrapScript whole, and 10,000 hostile parameter sets, each with a
// hostile value at every parameter it declares, leave the posted text byte-identical outside
// A4S.params, the run's literal included. Until they land the registry is empty, and the test runs
// its property over sample generators built on the same wrapper.

import { wrappedParts } from "../protocol.js";

export type EvidencePost = "preview" | "apply" | "check" | "history-resolve";

/** The evidence POSTs, each with the item that registers its template and the module it lives in. */
export const EVIDENCE_POSTS: ReadonlyArray<{ readonly post: EvidencePost; readonly item: string; readonly module: string }> = [
  { post: "preview", item: "B-911", module: "src/story/engine/preview.ts" },
  { post: "apply", item: "B-916", module: "src/story/engine/apply.ts" },
  { post: "check", item: "B-918", module: "src/story/engine/check.ts" },
  { post: "history-resolve", item: "B-921", module: "src/history-resolve.ts" },
];

/** What a generator gets besides the parameters: the run's own nonce and attribution trailer, which no parameter sets. */
export interface EvidenceRun {
  readonly nonce: string;
  readonly trailer: string;
}

export interface EvidenceTemplate {
  readonly post: EvidencePost;
  /**
   * The parameters it takes, each the path of keys under A4S.params (`["scope", "sysId"]` for a
   * nested one). The property test gives each a hostile value, so a generator that reads its own
   * posted text back and splices a declared parameter outside A4S.params fails; one it does not
   * declare is not filled, the check's limit (generators are reviewed repository code).
   */
  readonly params: ReadonlyArray<readonly string[]>;
  /**
   * The posted script: the template's fixed body, wrapped by wrapScript, with `params` only as
   * A4S.params. It hands `params` to wrapScript untouched, once, and reads none of them (no member,
   * copy, check or literal read back); its caller validates them first.
   */
  readonly generate: (params: Record<string, unknown>, run: EvidenceRun) => string;
}

const registry = new Map<EvidencePost, EvidenceTemplate>();

/** Registers an evidence POST's generator, once; an unknown POST, a second registration or parameters not declared as paths of keys throw. */
export function registerEvidenceTemplate(template: EvidenceTemplate): void {
  if (!EVIDENCE_POSTS.some((entry) => entry.post === template.post)) throw new Error(`evidence templates: ${String(template.post)} is no evidence POST`);
  if (registry.has(template.post)) throw new Error(`evidence templates: ${template.post} is registered twice`);
  const paths: unknown = template.params;
  const declared =
    Array.isArray(paths) &&
    paths.every((path: unknown) => Array.isArray(path) && path.length > 0 && path.every((key: unknown) => typeof key === "string" && key.length > 0));
  if (!declared) throw new Error(`evidence templates: ${template.post} declares its parameters as paths of keys`);
  if (new Set(paths.map((path: string[]) => JSON.stringify(path))).size !== paths.length)
    throw new Error(`evidence templates: ${template.post} declares a parameter twice`);
  registry.set(template.post, Object.freeze({ ...template, params: Object.freeze(paths.map((path: string[]) => Object.freeze([...path]))) }));
}

/** The registered generators, in the order they registered. */
export function evidenceTemplates(): readonly EvidenceTemplate[] {
  return [...registry.values()];
}

/** Stands for the parameters in a template's text: a NUL never occurs in a posted script, whose literal escapes it. */
export const PARAMS_MARKER = "\u0000A4S.params\u0000";

/** A posted script split at its parameters. */
export interface TemplateParts {
  /** The posted text with the A4S.params value replaced by {@link PARAMS_MARKER}: the part no parameter may change. */
  template: string;
  /** The A4S.params value as it was posted (JSON). */
  params: string;
}

/**
 * A posted script split at its parameters, located the way protocol.ts writes them: the value of
 * the run literal's `params` member (wrappedParts). Throws when the text is no wrapped script.
 */
export function splitAtParams(posted: string): TemplateParts {
  const parts = wrappedParts(posted);
  if (!parts) throw new Error("evidence templates: the text is no script wrapScript built, so its parameters cannot be located");
  const { before, literal, after, params } = parts;
  return {
    template: `${before}${literal.slice(0, params.start)}${PARAMS_MARKER}${literal.slice(params.end)}${after}`,
    params: literal.slice(params.start, params.end),
  };
}

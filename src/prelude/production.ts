import type { PreludeSlot } from "./types.js";

// The production slot (B-268, PROD-SIGNAL; OD-54 I4-Q14): one parse of `glide.installation.production`
// on every POST. Trimmed and in any case, `true` and `false` are themselves; missing, empty, `0`,
// unreadable or anything else is "unknown". `true` ends `before()` with `production` before the
// script's first line, whatever the run's flags, policy or frame; "unknown" runs, except with
// `inFrame`, which refuses it with `production-unknown` (B-969). `glide.email.smtp.active` is read
// the same way as SMTP for B-027.
const HELPERS = [
  "function prodFlag(text) { var v = text.replace(/^\\s+|\\s+$/g, '').toLowerCase(); return v === 'true' ? 'true' : v === 'false' ? 'false' : 'unknown'; }",
  "var PRODUCTION = prodFlag(prop('glide.installation.production')), SMTP = prodFlag(prop('glide.email.smtp.active'));",
];

/** The property every refusal below names. */
export const PRODUCTION_PROPERTY = "glide.installation.production";

// The two refusals' texts, which src/story/production.ts gives too. Each goes into a single-quoted ES5 literal: no quote, no backslash.
export const PRODUCTION_MESSAGE =
  "The instance says it is production (glide.installation.production is true). No flag unlocks this. Nothing ran; tell the user. The CLI never sets this property: the person sets it to false in the instance UI.";
export const PRODUCTION_UNKNOWN_MESSAGE =
  "The instance does not say whether it is production (glide.installation.production is missing, empty, unreadable or neither true nor false), and a story frame needs an explicit false. No flag unlocks this. Nothing ran; tell the user. The CLI never sets this property: the person sets it to false in the instance UI.";

const refuse = (kind: "production" | "production-unknown", message: string): string =>
  `refuse('${kind}', '{"message":' + q('${message}') + ',"property":"${PRODUCTION_PROPERTY}"}');`;

const REFUSE = `if (PRODUCTION === 'true') { ${refuse("production", PRODUCTION_MESSAGE)} }`;

// In a frame (B-969, PROD-IN-FRAME) only an explicit `false` passes: what REFUSE let through and is not `false` ends here.
const REFUSE_UNKNOWN = `if (PRODUCTION !== 'false') { ${refuse("production-unknown", PRODUCTION_UNKNOWN_MESSAGE)} }`;

// Both values travel in the meta marker when they are known, so a run that ran reports what its instance said; absent is unknown.
const META = ["if (PRODUCTION !== 'unknown') { o = field(o, 'production', q(PRODUCTION)); }", "if (SMTP !== 'unknown') { o = field(o, 'smtp', q(SMTP)); }"];

export const slot: PreludeSlot = ({ inFrame }) => ({ helpers: HELPERS, first: inFrame ? [REFUSE, REFUSE_UNKNOWN] : [REFUSE], meta: META });

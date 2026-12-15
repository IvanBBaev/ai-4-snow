import type { PreludeSlot } from "./types.js";

// The production slot (B-268, PROD-SIGNAL; OD-54 I4-Q14): one parse of `glide.installation.production`
// on every POST. Trimmed and in any case, `true` and `false` are themselves; missing, empty, `0`,
// unreadable or anything else is "unknown". `true` ends `before()` with `production` before the
// script's first line, whatever the run's flags, policy or frame; "unknown" runs here (B-969
// refuses it in a frame). `glide.email.smtp.active` is read the same way as SMTP for B-027.
const HELPERS = [
  "function prodFlag(text) { var v = text.replace(/^\\s+|\\s+$/g, '').toLowerCase(); return v === 'true' ? 'true' : v === 'false' ? 'false' : 'unknown'; }",
  "var PRODUCTION = prodFlag(prop('glide.installation.production')), SMTP = prodFlag(prop('glide.email.smtp.active'));",
];

const REFUSE =
  "if (PRODUCTION === 'true') { refuse('production', '{\"message\":' + q('The instance says it is production (glide.installation.production is true). No flag unlocks this. Nothing ran; tell the user. The CLI never sets this property: the person sets it to false in the instance UI.') + ',\"property\":\"glide.installation.production\"}'); }";

// Both values travel in the meta marker when they are known, so a run that ran reports what its instance said; absent is unknown.
const META = ["if (PRODUCTION !== 'unknown') { o = field(o, 'production', q(PRODUCTION)); }", "if (SMTP !== 'unknown') { o = field(o, 'smtp', q(SMTP)); }"];

export const slot: PreludeSlot = () => ({ helpers: HELPERS, first: [REFUSE], meta: META });

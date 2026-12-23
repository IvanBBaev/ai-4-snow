import {
  KEY_FP,
  LATER,
  NAMES_OFF,
  POLICY_MAX,
  POLICY_MESSAGES,
  POLICY_PROPERTY,
  POLICY_TAIL,
  STORY_ONLY,
  TABLE_PATTERN,
  WORD,
  type PolicyAsk,
} from "../instance-policy.js";
import type { PolicyReason } from "../story/types.js";
import type { PreludeSlot } from "./types.js";

// The policy slot (B-966, POLICY-KEYS): `ai4snow.policy` read once per POST, before the script compiles, and parsed and
// judged as src/instance-policy.ts does; test/prelude/policy.test.js holds the two to one table. A refusal is
// `policy` with its `reason`. A property the platform reports as null or empty is a missing one; whether it reports
// a missing property as null is `verified: false` until B-140. A read that throws, or an instance without
// `gs.getProperty`, is unreadable and stops the run.
//
// The policy's text never leaves the instance: the meta marker gets only what PolicySeen lists. The digest is written
// out here, as no register row says that the platform's own gives SHA-256; no check rests on it (a story POST is
// compared by the exact text).

/** A story POST's ask of the policy, in `A4S.params`: read only in a wrapper built with `inFrame`, where the CLI alone sets it. */
export const POLICY_PARAM = "instancePolicy";

// SHA-256's round constants.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
  0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0xfc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x6ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
  0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const START = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

const words = (list: readonly string[]): string => `{ ${list.map((value) => `'${value}': 1`).join(", ")} }`;

const HELPERS = [
  "function policyRead() { try { if (!PROPERTY) { return undefined; } var v = PROPERTY('" +
    POLICY_PROPERTY +
    "'); return v === null || v === undefined ? null : STRING(v); } catch (e) { return undefined; } }",
  "function policyTrim(s) { var a = 0, b = s.length; while (a < b && ' \\t\\r\\n'.indexOf(s.charAt(a)) >= 0) { a++; } while (b > a && ' \\t\\r\\n'.indexOf(s.charAt(b - 1)) >= 0) { b--; } return s.substring(a, b); }",
  `function policyWord(s) { return /${WORD.source}/.test(s) ? s.toLowerCase() : ''; }`,
  // UTF-8, a lone surrogate as U+FFFD, then SHA-256.
  [
    "function policyHash(s) {",
    "var b = [], h = [" + START.join(", ") + "], k = [" + K.join(", ") + "], w = [], out = '', i, j, c, d, x, y, v;",
    "function r(n, by) { return (n >>> by) | (n << (32 - by)); }",
    "for (i = 0; i < s.length; i++) {",
    "c = s.charCodeAt(i); d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;",
    "if (c >= 0xD800 && c <= 0xDBFF && d >= 0xDC00 && d <= 0xDFFF) { c = 0x10000 + (c - 0xD800) * 1024 + (d - 0xDC00); i++; } else if (c >= 0xD800 && c <= 0xDFFF) { c = 0xFFFD; }",
    "if (c < 0x80) { b.push(c); } else if (c < 0x800) { b.push(0xC0 | (c >> 6), 0x80 | (c & 63)); } else if (c < 0x10000) { b.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); } else { b.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }",
    "}",
    "x = b.length * 8; b.push(0x80); while (b.length % 64 !== 56) { b.push(0); } b.push(0, 0, 0, 0, x >>> 24, (x >>> 16) & 255, (x >>> 8) & 255, x & 255);",
    "for (i = 0; i < b.length; i += 64) {",
    "for (j = 0; j < 64; j++) { if (j < 16) { w[j] = (b[i + j * 4] << 24) | (b[i + j * 4 + 1] << 16) | (b[i + j * 4 + 2] << 8) | b[i + j * 4 + 3]; } else { x = w[j - 15]; y = w[j - 2]; w[j] = (w[j - 16] + (r(x, 7) ^ r(x, 18) ^ (x >>> 3)) + w[j - 7] + (r(y, 17) ^ r(y, 19) ^ (y >>> 10))) | 0; } }",
    "v = h.slice(0);",
    "for (j = 0; j < 64; j++) { x = (v[7] + (r(v[4], 6) ^ r(v[4], 11) ^ r(v[4], 25)) + ((v[4] & v[5]) ^ (~v[4] & v[6])) + k[j] + w[j]) | 0; y = ((r(v[0], 2) ^ r(v[0], 13) ^ r(v[0], 22)) + ((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]))) | 0; v = [(x + y) | 0, v[0], v[1], v[2], (v[3] + x) | 0, v[4], v[5], v[6]]; }",
    "for (j = 0; j < 8; j++) { h[j] = (h[j] + v[j]) | 0; }",
    "}",
    "for (i = 0; i < 8; i++) { for (j = 28; j >= 0; j -= 4) { out += '0123456789abcdef'.charAt((h[i] >>> j) & 15); } }",
    "return out;",
    "}",
  ].join(" "),
  // Fills p from the pairs of the text; false when any part is not one.
  [
    "function policyPairs(text, p) {",
    `var parts = text.split(';'), seen = {}, modes = ${words(LATER.mode)}, writes = ${words(LATER.writes)}, stories = ${words(LATER.stories)}, listed = {}, i, j, at, key, value, list, one;`,
    "for (i = 0; i < parts.length; i++) {",
    "at = parts[i].indexOf('='); if (at < 0) { return false; }",
    "key = policyWord(policyTrim(parts[i].substring(0, at))); if (key === '' || OWN(seen, key)) { return false; } seen[key] = 1;",
    "value = policyTrim(parts[i].substring(at + 1)); list = value.split(',');",
    "for (j = 0; j < list.length; j++) { list[j] = policyTrim(list[j]); }",
    `if (key === 'keys') { for (j = 0; j < list.length; j++) { if (!/${KEY_FP.source}/.test(list[j]) || OWN(listed, list[j])) { return false; } listed[list[j]] = 1; p.keys.push(list[j]); } }`,
    "else if (key === 'mode') { for (j = 0; j < list.length; j++) { one = policyWord(list[j]); if (one === 'off' || one === 'no-copy') { p.off = true; } else if (OWN(modes, one)) { p.later = true; } else { return false; } } }",
    `else if (key === 'writes') { one = policyWord(value); if (one === '${STORY_ONLY}') { p.writes = one; } else if (OWN(writes, one)) { p.later = true; } else { return false; } }`,
    "else if (key === 'stories') { if (!OWN(stories, policyWord(value))) { return false; } p.later = true; }",
    `else if (key === 'never') { for (j = 0; j < list.length; j++) { if (!/${TABLE_PATTERN.source}/.test(list[j])) { return false; } } p.later = true; }`,
    "else { return false; }",
    "}",
    "return true;",
    "}",
  ].join(" "),
  [
    "function policyParse(text) {",
    "var p = { present: true, sha256: null, keys: [], writes: null, mode: null, fault: null, off: false, later: false };",
    "if (text === undefined) { p.mode = 'off'; p.fault = 'malformed'; return p; }",
    "if (text === null || policyTrim(text) === '') { p.present = false; return p; }",
    `if (text.length <= ${POLICY_MAX}) { p.sha256 = policyHash(text); }`,
    `if (text.length > ${POLICY_MAX} || !policyPairs(text, p)) { p.keys = []; p.writes = null; p.mode = /${NAMES_OFF.source}/.test(text) || /no-copy/i.test(text) ? 'off' : 'read-only'; p.fault = 'malformed'; return p; }`,
    "if (p.off) { p.mode = 'off'; } else if (p.later) { p.mode = 'read-only'; p.fault = 'unsupported'; }",
    "return p;",
    "}",
  ].join(" "),
  [
    "function policyReason(p, text, ask) {",
    "var i, listed = false;",
    "if (p.mode === 'off') { return p.fault || 'mode'; }",
    "if (ask && ask.ask === 'read') { return null; }",
    "if (p.fault) { return p.fault; }",
    `if (ask && ask.ask === 'write') { return p.writes === '${STORY_ONLY}' ? 'writes' : null; }`,
    "if (!ask || (ask.ask !== 'story' && ask.ask !== 'open')) { return 'key'; }",
    "for (i = 0; i < p.keys.length; i++) { if (p.keys[i] === ask.keyFp) { listed = true; } }",
    "if (!listed) { return 'key'; }",
    `if (ask.ask === 'open') { return p.writes === '${STORY_ONLY}' && ask.profileWrites === '${STORY_ONLY}' ? null : 'story-only'; }`,
    "return ask.signed === text ? null : 'changed';",
    "}",
  ].join(" "),
  "function policyFrameAsk(ask) { return ask && (ask.ask === 'story' || ask.ask === 'open') ? ask : null; }",
  "var POLICY_TEXT = policyRead(), POLICY = policyParse(POLICY_TEXT);",
  "var POLICY_SEEN = '{\"present\":' + POLICY.present + ',\"sha256\":' + (POLICY.sha256 === null ? 'null' : q(POLICY.sha256)) + ',\"keys\":' + POLICY.keys.length + ',\"writes\":' + (POLICY.writes === null ? 'null' : q(POLICY.writes)) + ',\"mode\":' + (POLICY.mode === null ? 'null' : q(POLICY.mode)) + '}';",
];

/**
 * What `before()` asks. In a frame it is what the CLI passed, and only a story's ask: anything else is no key. Outside
 * one a run's own parameters are never read, as a `--file` may have the parameter's name.
 */
const askText = (inFrame: boolean | undefined, write: boolean | undefined): string =>
  inFrame ? `policyFrameAsk(P.params.${POLICY_PARAM})` : write ? "{ ask: 'write' }" : "{ ask: 'read' }";

/** The reasons each wrapper can give: only their texts are posted. */
const REASONS = {
  read: ["mode", "malformed"],
  write: ["mode", "malformed", "unsupported", "writes"],
  frame: ["mode", "malformed", "unsupported", "key", "story-only", "changed"],
} as const satisfies Record<string, readonly PolicyReason[]>;

const messages = (reasons: readonly PolicyReason[]): string =>
  reasons.map((reason) => `'${reason}': '${POLICY_MESSAGES[reason].slice(0, -POLICY_TAIL.length)}'`).join(", ");

const refuseText = (ask: string, reasons: readonly PolicyReason[]): string =>
  `var policyWhy = policyReason(POLICY, POLICY_TEXT, ${ask}); if (policyWhy) { refuse('policy', '{"message":' + q({ ${messages(reasons)} }[policyWhy] + '${POLICY_TAIL}') + ',"reason":' + q(policyWhy) + ',"property":"${POLICY_PROPERTY}"}'); }`;

export const slot: PreludeSlot = ({ inFrame, write }) => ({
  helpers: HELPERS,
  first: [refuseText(askText(inFrame, write), REASONS[inFrame ? "frame" : write ? "write" : "read"])],
  meta: ["o = field(o, 'policy', POLICY_SEEN);"],
});

/** What a run reports of the policy, `S.policy`: never its text or a listed key. */
export interface PolicySeen {
  /** False for a missing property and an empty one; true for one that could not be read. */
  present: boolean;
  /** SHA-256 of the exact text; null without one, and for one that is too long or could not be read. */
  sha256: string | null;
  /** How many keys it lists. */
  keys: number;
  writes: typeof STORY_ONLY | null;
  /** The mode in force: a malformed or unsupported policy counts as `read-only`, or as `off`. */
  mode: "off" | "read-only" | null;
}

/** The meta marker's `policy`, typed and checked: anything else than exactly a PolicySeen is dropped. */
export function policySeenOf(value: unknown): PolicySeen | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { present, sha256, keys, writes, mode } = value as Record<string, unknown>;
  if (typeof present !== "boolean" || !(sha256 === null || (typeof sha256 === "string" && /^[0-9a-f]{64}$/.test(sha256)))) return undefined;
  if (typeof keys !== "number" || !Number.isInteger(keys) || keys < 0 || keys > POLICY_MAX) return undefined;
  if ((writes !== null && writes !== STORY_ONLY) || (mode !== null && mode !== "off" && mode !== "read-only")) return undefined;
  return { present, sha256, keys, writes, mode };
}

/** Whether the policy listed the key a story POST asked with (`doctor`). */
export interface PolicyKey {
  keyFp: string;
  listed: boolean;
}

/**
 * What a story POST's outcome says of its own key: refused with `key`, it is not listed; past that check it is. A
 * refusal before the check, or a POST that asked with no key, says nothing.
 */
export function policyKeyOf(ask: unknown, refused: unknown): PolicyKey | undefined {
  const keyFp = (ask as Partial<Extract<PolicyAsk, { ask: "story" }>> | null | undefined)?.keyFp;
  if (typeof keyFp !== "string" || !KEY_FP.test(keyFp)) return undefined;
  const reason = refused as PolicyReason | null | undefined;
  if (reason === "key") return { keyFp, listed: false };
  return reason === null || reason === "changed" || reason === "story-only" ? { keyFp, listed: true } : undefined;
}

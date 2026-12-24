// The contract between a generated script and the runner. The runner wraps the
// script in a function, so the script can simply `return` a JSON-serialisable
// value; the wrapper prints it behind a marker, and catches any thrown error the
// same way. The wrapper prefix sits on the script's first line, so the line
// numbers the platform reports match the script as written.
//
// The markers carry a fresh random nonce per run. Printed instance data (a
// record value, a business rule's gs.print) cannot know it, so it cannot forge
// a result or an error.
//
// Wrapper v2 (B-217): a one-line ES5 prelude (the `A4S` object, parameters as one
// JSON literal, a replacer for Java/Glide values), result chunks above 500 KB, and
// a meta marker after the result with the build tag, capture context and
// platform messages. B-312 adds the instance's identity to the marker: cheap
// property and session reads only, never a database query (R-11, ARCH-20).
//
// B-613 (SAN-20) adds two hooks, both off unless the caller sets them: a result cap (a result
// whose JSON is longer than `maxResult` is replaced by a capped marker with its shape, so the
// data never crosses the wire) and a schema assertion (tables and fields the knowledge could
// not confirm, checked before the script's first line: a missing one throws A4S_SCHEMA, which
// comes back as `precondition.kind: "schema"` with the `missing` names, B-253).
//
// CONTRACT-V2 (B-279): `before()` ends with one marker. It first compiles the script's body (the
// body travels as a string, so a syntax error is the wrapper's to report), then runs the prelude
// registry's checks (src/prelude/), then prints `S` just before the script's first line. A check
// that fails prints `P` {kind, detail} instead and ends `before()`: the script never started,
// and only this marker proves it (`ran: "no"`). A `P` after an `S` is not read; neither marker
// decides an outcome under B-255's rule.
//
// B-020 (OD-56 I4-Q22): the trailer of a run, a probe and a story POST is the posted script's last
// line, right before the wrapper's suffix, and carries `n=`, the tag of the prelude's nonce. A
// reader of execution history finds it with `findTrailer` by the tag its journal kept, never by
// its text, so a line in the script that imitates it (META-TRAILER-FORGED refuses one) or a
// trailer copied from another run is never taken for it.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PRECONDITION_KINDS, type PreconditionKind } from "./errors.js";
import { isPlatformErrorLine, PRINT_PREFIX } from "./page.js";
import { instanceTimeOf, type InstanceTime } from "./prelude/clock.js";
import { preludeParts, type PreludeParams, type PreludeSlot, type SlotName } from "./prelude/index.js";
import { policySeenOf, type PolicySeen } from "./prelude/policy.js";
import type { WriteTargets } from "./prelude/types.js";
import { hasReasonText, sanitiseReason } from "./reason.js";
export { hasReasonText, sanitiseReason };
import { escapeHiddenInJson } from "./untrusted.js";
import { packageVersion } from "./version.js";

/** A table (or one of its fields) the wrapper's check before line 1 did not find (B-253). */
export interface SchemaMiss {
  table: string;
  field?: string;
  /** What the instance's knowledge has instead, as `table` or `table.field` (added by the CLI). */
  suggestions?: string[];
}

export interface ScriptError {
  /** "compile": the script did not compile (no line of it ran; `ran: "no"` when the wrapper proved it, B-279). */
  kind?: "compile";
  message: string;
  line?: number;
  stack?: string;
  /** Compile errors: the script lines around `line` (at most 5). */
  source?: string[];
}

/**
 * A check before the script's first line failed (B-279): the wrapper's `P` marker, read only
 * before any `S`. `compile` is the body's own syntax error, which the CLI reports as
 * `error.kind: "compile"`; every other kind is a `precondition`.
 */
export interface PreludeRefusal extends Omit<Precondition, "kind"> {
  kind: PreconditionKind | "compile";
  line?: number;
}

/** A proven precondition failure (B-279): the run did not start. Instance output, like the rest of a run's report. */
export interface Precondition {
  kind: PreconditionKind;
  message: string;
  /** `schema`: the names the instance does not have. */
  missing?: SchemaMiss[];
  /** The rest of the check's detail, from its slot. */
  detail?: Record<string, unknown>;
}

/** A record named by sys_id, with its name when it could be read. */
export interface RecordRef {
  sysId: string;
  name?: string;
}

/** Where metadata writes of the run were captured: read after the script ran. */
export interface CaptureContext {
  updateSet?: RecordRef;
  application?: RecordRef;
}

/**
 * The instance's identity as the meta marker read it (B-312): property and session reads,
 * no database query. Property names provisional (verify: PF-a-10, PF-b-3).
 */
export interface LiveIdentity {
  /** glide property instance_name. */
  instanceName?: string;
  /** glide property instance_id (the instance's sys_id). */
  instanceId?: string;
  /** The session's current domain (gs.getSession().getCurrentDomainID()), when it has one (ARCH-09). */
  sessionDomain?: string;
}

/** Session messages the platform queued during the run (e.g. a business rule's abort reason). */
export interface PlatformMessages {
  error?: string[];
  info?: string[];
}

/** A result above the cap: not transferred; its length and shape instead (B-613). */
export interface CappedResult {
  /** Length of the result's JSON in characters (UTF-16 code units). */
  chars: number;
  /** The result's shape, as resultShape describes it (two levels). */
  shape: unknown;
}

/** A boolean property as the wrapper parses it: trimmed, case-insensitive `true` or `false`; anything else is unknown, which a run reports by leaving it out. */
export type PropertyFlag = "true" | "false";

export interface ParsedOutput {
  /**
   * A marker of this run was read (result, error, capped or meta: the wrapper prints them only
   * once the script returned or threw), so the outcome is the wrapper's; a platform line never
   * decides it (B-255).
   */
  marked?: true;
  /** The wrapper's `P` marker was read before any `S` (B-279): nothing of the script ran. */
  refusal?: PreludeRefusal;
  /**
   * FIX-035 (OD-32): a result, error or capped marker of this run came back without the complete
   * meta marker after it, so the page may have ended early: the run's outcome is unknown, and what
   * the marker carried (in `result`, `capped` or `error`) is not its outcome.
   */
  unconfirmed?: "result" | "error" | "capped";
  /** Value the script returned, when it returned one. */
  result?: unknown;
  /** The script returned a value longer than the cap; it stayed on the instance. */
  capped?: CappedResult;
  /** Error the script threw, caught by the wrapper. */
  error?: ScriptError;
  /** Every other printed line (gs.print / gs.info / gs.log echo). */
  logs: string[];
  /** With a marker: the platform's own error lines (a business rule's `Evaluator: …`), kept out of `logs`. */
  platformLog?: string[];
  /** Anomalies in the output, e.g. more than one wrapper marker. */
  warnings?: string[];
  /** glide.installation.production and glide.email.smtp.active as the run read them (B-268); absent when the run could not tell: neither is then true or false. */
  production?: PropertyFlag;
  smtp?: PropertyFlag;
  /** What the run read of the instance policy, `ai4snow.policy` (B-966): never its text. */
  policy?: PolicySeen;
  /** The instance's glide.buildtag, from the meta marker. */
  build?: string;
  /** instance_name, instance_id and the session domain, from the meta marker. */
  live?: LiveIdentity;
  capture?: CaptureContext;
  platformMessages?: PlatformMessages;
  /** The instance's time at the start (`t0`) and end (`t1`) of the run, as the `clock` slot read it (B-350). */
  instanceTime?: Pick<InstanceTime, "t0" | "t1">;
}

export interface Markers {
  result: string;
  error: string;
  meta: string;
  capped: string;
  /** `before()` finished: the script's first line comes next (B-279). */
  start: string;
  /** A check of `before()` failed (B-279). */
  precondition: string;
}

/** A 128-bit random nonce, hex-encoded. One per run. */
export function newNonce(): string {
  return randomBytes(16).toString("hex");
}

export function markersFor(nonce: string): Markers {
  return {
    result: `@@A4S:${nonce}:R@@`,
    error: `@@A4S:${nonce}:E@@`,
    meta: `@@A4S:${nonce}:M@@`,
    capped: `@@A4S:${nonce}:T@@`,
    start: `@@A4S:${nonce}:S@@`,
    precondition: `@@A4S:${nonce}:P@@`,
  };
}

/** The fixed prefix of a nonce's tag (B-020): a domain of its own, so the tag is no other hash of the nonce. */
const TAG_PREFIX = "ai4snow/nonce-tag/v1\n";

/**
 * The tag of a run's nonce (B-020): the first 16 hex digits of SHA-256 over {@link TAG_PREFIX} and the
 * nonce. The trailer of a run, a probe and a story POST carries it as `n=`, and the command's journal
 * line keeps it as `nonceTag`: the journal never holds the nonce, and the tag does not give it back.
 */
export function nonceTag(nonce: string): string {
  return createHash("sha256").update(`${TAG_PREFIX}${nonce}`, "utf8").digest("hex").slice(0, 16);
}

/**
 * A trailer's reserved tag (B-020): `attributionTrailer` ends the free text of a `run`, `probe` or
 * `story` trailer with an empty `n=`, `wrapScript` fills it with the tag of the nonce it wraps with,
 * and `withTrailer` drops it, as a script posted without the wrapper has no nonce. The free text
 * holds no `n=` of its own (`unkeyed`), nor do B-273's fields before the tag, so the first is the reserved one.
 */
const TAG_SLOT = / n=(?= |$)/;

/** Results longer than this (UTF-16 code units, 500 KB) are printed as numbered chunks. */
export const CHUNK_SIZE = 500 * 1024;

/** `run --max-result` default, in KB (1024 characters) of the result's JSON (R-19). */
export const DEFAULT_MAX_RESULT_KB = 1024;

/** Optional prelude hooks (B-613). */
export interface WrapHooks {
  /** Cap on the result's JSON length in characters; above it only the capped marker is printed. */
  maxResult?: number;
  /** table → fields asserted to exist before the script runs (A4S.assertSchema). */
  schema?: Record<string, string[]>;
  /** The instance is protected, so read-only (OD-11, B-227): `A4S` has no write helpers. */
  readOnly?: boolean;
  /** A write-mode run (B-255): `before()` checks `targets` against its copy of the never list (B-034). */
  write?: boolean;
  /** The run's resolved write targets (B-034), carried in the run's literal as `P.targets` in write mode. */
  targets?: WriteTargets;
  /** With `write`: the run-time guard of the never list's tables (B-036). Off: no CLI path sets it until B-261's measurement. */
  tableGuard?: boolean;
  /** The run is inside a story frame, so an unknown production property refuses it (B-969); a `--raw` script has no wrapper to check it. No CLI path sets it until B-915 and B-917. */
  inFrame?: boolean;
  /** Replaces prelude slots (tests of the registry, B-279). */
  slots?: Partial<Record<SlotName, PreludeSlot>>;
}

/**
 * An ES5 literal for a JSON value: JSON plus escaped U+2028/U+2029, which are
 * line terminators in an ES5 string literal (SEC-R-20), and escaped hidden
 * characters, so the posted text shows them (FIX-072). Values reach a posted
 * script only through this, never by splicing strings.
 */
export function scriptLiteral(value: unknown): string {
  return escapeHiddenInJson(JSON.stringify(value) ?? "null")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// The prelude, one line in the posted script (so the user's line 1 stays line 1).
// ES5 only; no line comments, every statement ends in ";". Every platform call is
// feature-checked and inside try/catch, except in the helpers the script calls itself
// (A4S.mustInsert, mustUpdate, table, count: B-614), which throw on purpose so a failed
// write or an unknown table is an error, never ok:true. The wrapper of a protected instance
// has no mustInsert or mustUpdate at all (B-227). Global scope only: gs.print is the printer,
// since scoped runs are refused until B-220 (R-03). The replacer uses no Java
// reflection (R-03): host objects are told apart by their [[Class]] tag and by
// duck typing. Provisional (verify: PF-a-10, PF-b-3, PF-b-4): GlideUpdateSet.get(),
// gs.getCurrentApplicationId() and the instance_name/instance_id properties. Unobserved:
// B-138 observes Rhino's [[Class]] of Java/Glide objects ("JavaObject", "GlideRecord", ...),
// gs.getSession().getCurrentDomainID(), gs.getErrorMessages()/getInfoMessages() in global,
// and that a 500 KB gs.print line and a 2 MB page answer come back whole.
//
// B-227: what the script does to built-ins and globals must not change the wrapper's own
// markers (error, capped, meta, and the records a result converts). Before the script's first
// line the prelude captures JSON.stringify, String, the Object and String methods it calls
// (uncurried with Function.prototype.bind), gs.print and the platform calls of the meta marker
// (bound to gs, to a GlideUpdateSet and to the two records it reads names with, made then and
// read after the script), and reads the build and instance identity. The clock slot takes
// GlideDateTime and its prototype's getValue the same way (B-350). It writes the error,
// capped and meta markers by hand from strings, so no toJSON, setter or replaced global
// reaches them, and prints nothing for a non-string E or M (only its own epilogue calls emit).
// The script's result goes through the captured JSON.stringify, so a toJSON of its own still
// applies to it. Unobserved: B-138 observes Function.prototype.bind in the global scope
// (without it, the uncurried calls fall back to .call) and bound Java methods.
const PRELUDE_START = [
  "(function (P, COMPILER) {",
  "var NONCE = P.nonce, CHUNK = P.chunk, MAX = P.max, converted = 0;",
  "var STRINGIFY = JSON.stringify, STRING = String, BIND = Function.prototype.bind, CALL = Function.prototype.call;",
  "function uncurry(f) { if (typeof BIND === 'function') { return BIND.call(CALL, f); } return function (t, a, b) { return CALL.call(f, t, a, b); }; }",
  "function bound(o, name) { var f = null; try { f = o ? o[name] : null; } catch (e) {} if (typeof f !== 'function') { return null; } if (typeof BIND === 'function') { return BIND.call(f, o); } return function (a) { return CALL.call(f, o, a); }; }",
  "var TAG = uncurry(Object.prototype.toString), OWN = uncurry(Object.prototype.hasOwnProperty), SUBSTRING = uncurry(String.prototype.substring), CODE_AT = uncurry(String.prototype.charCodeAt);",
  "var G = typeof gs === 'undefined' ? null : gs, PRINT = bound(G, 'print'), PROPERTY = bound(G, 'getProperty'), PREFERENCE = bound(G, 'getPreference'), SESSION = bound(G, 'getSession'), APPLICATION = bound(G, 'getCurrentApplicationId'), ERRORS = bound(G, 'getErrorMessages'), INFO = bound(G, 'getInfoMessages');",
  "var US = null, US_RECORD = null, SCOPE_RECORD = null;",
  "try { if (typeof GlideUpdateSet !== 'undefined') { US = new GlideUpdateSet(); } } catch (e) {}",
  "try { if (typeof GlideRecord !== 'undefined') { US_RECORD = new GlideRecord('sys_update_set'); SCOPE_RECORD = new GlideRecord('sys_scope'); } } catch (e) {}",
  "var US_GET = bound(US, 'get'), US_RECORD_GET = bound(US_RECORD, 'get'), US_RECORD_VALUE = bound(US_RECORD, 'getValue'), SCOPE_GET = bound(SCOPE_RECORD, 'get'), SCOPE_VALUE = bound(SCOPE_RECORD, 'getValue');",
  "function has(x, name) { try { return x !== null && x !== undefined && typeof x[name] === 'function'; } catch (e) { return false; } }",
  "function str(x) { try { return STRING(x); } catch (e) { return '[unprintable]'; } }",
  "function q(x) { return STRINGIFY(str(x)); }",
  "function field(o, key, json) { return o + (o ? ',' : '') + q(key) + ':' + json; }",
  "function prop(name) { try { if (PROPERTY) { var v = PROPERTY(name); if (v) { return str(v); } } } catch (e) {} return ''; }",
  "var BUILD = prop('glide.buildtag'), INSTANCE_NAME = prop('instance_name'), INSTANCE_ID = prop('instance_id');",
  "function isRecord(x) { return has(x, 'getUniqueValue') && has(x, 'getTableName') && has(x, 'next'); }",
  "function isElement(x) { return has(x, 'getED') || (has(x, 'nil') && has(x, 'getDisplayValue')); }",
  "function jsTag(t) { return t === '[object Object]' || t === '[object Array]' || t === '[object String]' || t === '[object Number]' || t === '[object Boolean]' || t === '[object Date]' || t === '[object Error]' || t === '[object Arguments]' || t === '[object RegExp]' || t === '[object Math]' || t === '[object JSON]'; }",
  "function replacer(k, x) {",
  "if (x === null || typeof x !== 'object') { return x; }",
  "try {",
  "if (isRecord(x)) { converted++; return { table: str(x.getTableName()), sys_id: str(x.getUniqueValue()) }; }",
  "if (isElement(x) || !jsTag(TAG(x))) { converted++; return str(x); }",
  "} catch (e) { converted++; return str(x); }",
  "return x;",
  "}",
  "function isArray(x) { return TAG(x) === '[object Array]'; }",
  "function isPlain(x) { return x !== null && typeof x === 'object' && TAG(x) === '[object Object]'; }",
  "function plain(x) { var c = converted, v = replacer('', x); converted = c; return v; }",
  "function kindOf(x) { if (x === null) { return 'null'; } if (isArray(x)) { return 'array(' + x.length + ')'; } return TAG(x) === '[object Date]' ? 'string' : typeof x; }",
  "function clip(p) { p = str(p); if (p.length <= 64) { return p; } var e = CODE_AT(p, 63) >= 0xD800 && CODE_AT(p, 63) <= 0xDBFF ? 63 : 64; return SUBSTRING(p, 0, e) + '\\u2026'; }",
  "function keyList(o) { var k = '', n = 0, p; for (p in o) { if (OWN(o, p)) { n++; if (n <= 30) { k = k + (n > 1 ? ',' : '') + clip(p); } } } return '{' + k + (n > 30 ? ',\\u2026' : '') + '}'; }",
  "function describe(x) {",
  "x = plain(x);",
  "if (isArray(x)) { if (!x.length) { return 'array(0)'; } var f = plain(x[0]); return 'array(' + x.length + ') of ' + (isPlain(f) ? keyList(f) : kindOf(f)); }",
  "return isPlain(x) ? 'object ' + keyList(x) : kindOf(x);",
  "}",
  "function shape(x) { x = plain(x); if (!isPlain(x)) { return q(describe(x)); } var o = '', n = 0, p; for (p in x) { if (OWN(x, p)) { if (n < 30) { o = field(o, clip(p), q(describe(x[p]))); } n++; } } if (n > 30) { o = field(o, '\\u2026', q((n - 30) + ' more keys')); } return '{' + o + '}'; }",
  "function marker(kind, part) { return '@@A4S:' + NONCE + ':' + kind + part + '@@'; }",
  "function cut(s, i) { var end = i + CHUNK < s.length ? i + CHUNK : s.length, c = CODE_AT(s, end - 1); if (end < s.length && c >= 0xD800 && c <= 0xDBFF) { end--; } return end; }",
  "function out(kind, s) {",
  "if (s.length <= CHUNK) { PRINT(marker(kind, '') + s); return; }",
  "var total = 0, n = 0, i = 0, end;",
  "while (i < s.length) { i = cut(s, i); total++; }",
  "for (i = 0; i < s.length; i = end) { end = cut(s, i); n++; PRINT(marker(kind, '#' + n + '/' + total) + SUBSTRING(s, i, end)); }",
  "}",
  "var HALT = {}, BODY = null, API = null;",
  "function refuse(kind, detail) { out('P', '{\"kind\":' + q(kind) + ',\"detail\":' + detail + '}'); throw HALT; }",
  "function compileBody() {",
  "try { new Function('A4S', P.body); BODY = COMPILER('(function (A4S) {' + P.body + '\\n})'); }",
  "catch (e) { var d = '{\"message\":' + q((e && e.message) || e), l = e && e.lineNumber; if (typeof l === 'number' && l > 0 && l !== 1 / 0) { d = d + ',\"line\":' + l; } refuse('compile', d + '}'); }",
  "}",
  "function emit(kind, value) {",
  "if (kind !== 'R') { if (typeof value === 'string') { out(kind, value); } return; }",
  "var s;",
  "try { s = STRINGIFY(value, replacer); } catch (e) { out('E', '{\"message\":' + q('The returned value is not JSON-serialisable: ' + str((e && e.message) || e)) + '}'); return; }",
  "if (typeof s !== 'string') { s = 'null'; }",
  "if (MAX && s.length > MAX) { var sh; try { sh = shape(value); } catch (e) { sh = q('unknown'); } var t = '{\"truncated\":true,\"chars\":' + s.length + ',\"shape\":' + sh + '}'; if (t.length > 4096) { t = '{\"truncated\":true,\"chars\":' + s.length + ',\"shape\":\"unknown\"}'; } out('T', t); return; }",
  "out('R', s);",
  "}",
  "function strings(a) { var o = '', i; for (i = 0; i < a.length; i++) { o = o + (i ? ',' : '') + q(a[i]); } return '[' + o + ']'; }",
  "function err(e) {",
  "if (e === HALT) { return null; }",
  "if (e && e.a4sSchema) { return '{\"message\":' + q(e.message) + '}'; }",
  "var line = e && e.lineNumber, o = '{\"message\":' + q((e && e.message) || e);",
  "if (typeof line === 'number' && line === line && line !== 1 / 0 && line !== -1 / 0) { o = o + ',\"line\":' + line; }",
  "return o + ',\"stack\":' + q(e && e.stack ? str(e.stack) : '') + '}';",
  "}",
  "function list(get) {",
  "var o = '', n = 0, m, i;",
  "try {",
  "m = get ? get() : null;",
  "if (m === null || m === undefined) { return ''; }",
  "if (has(m, 'size') && has(m, 'get')) { for (i = 0; i < m.size(); i++) { o = o + (n++ ? ',' : '') + q(m.get(i)); } }",
  "else if (typeof m === 'object' && typeof m.length === 'number') { for (i = 0; i < m.length; i++) { o = o + (n++ ? ',' : '') + q(m[i]); } }",
  "else if (str(m) !== '') { o = q(m); n = 1; }",
  "} catch (e) {}",
  "return n ? '[' + o + ']' : '';",
  "}",
  "function named(id, get, value) {",
  "var o = field('', 'sysId', q(id));",
  "try { if (get && value && get(id)) { o = field(o, 'name', q(value('name'))); } } catch (e) {}",
  "return '{' + o + '}';",
  "}",
  "function updateSetId() {",
  "var id = '';",
  "try { if (US_GET) { id = str(US_GET() || ''); } } catch (e) {}",
  "try { if (!id && PREFERENCE) { id = str(PREFERENCE('sys_update_set') || ''); } } catch (e) {}",
  "return id;",
  "}",
  "function sessionDomain() { try { if (SESSION) { var s = SESSION(); if (has(s, 'getCurrentDomainID')) { return str(s.getCurrentDomainID() || ''); } } } catch (e) {} return ''; }",
  "function meta() {",
  "var c = '', o, id, mm = '', domain = sessionDomain(), errors, info;",
  "id = updateSetId(); if (id) { c = field(c, 'updateSet', named(id, US_RECORD_GET, US_RECORD_VALUE)); }",
  "try { if (APPLICATION) { id = str(APPLICATION() || ''); if (id) { c = field(c, 'application', named(id, SCOPE_GET, SCOPE_VALUE)); } } } catch (e) {}",
  "errors = list(ERRORS); info = list(INFO);",
  "o = field('', 'capture', '{' + c + '}');",
  "if (BUILD) { o = field(o, 'build', q(BUILD)); }",
  "if (INSTANCE_NAME) { o = field(o, 'instanceName', q(INSTANCE_NAME)); }",
  "if (INSTANCE_ID) { o = field(o, 'instanceId', q(INSTANCE_ID)); }",
  "if (domain) { o = field(o, 'sessionDomain', q(domain)); }",
  "if (errors) { mm = field(mm, 'error', errors); }",
  "if (info) { mm = field(mm, 'info', info); }",
  "if (mm) { o = field(o, 'messages', '{' + mm + '}'); }",
  "if (converted) { o = field(o, 'converted', '' + converted); }",
  "return '{' + o + '}';",
  "}",
];

// A4S.mustInsert and mustUpdate (B-614): the wrapper's own write path. The wrapper of a
// protected instance leaves them out, since it is read-only (OD-11, B-227).
const PRELUDE_WRITE_HELPERS = [
  "function tableOf(gr) { try { return str(gr.getTableName()); } catch (e) { return 'the record'; } }",
  "function messages(name) {",
  "var out = [];",
  "try {",
  "if (typeof gs === 'undefined' || !has(gs, name)) { return out; }",
  "var m = gs[name]();",
  "if (m === null || m === undefined) { return out; }",
  "if (has(m, 'size') && has(m, 'get')) { for (var i = 0; i < m.size(); i++) { out.push(str(m.get(i))); } }",
  "else if (typeof m === 'object' && typeof m.length === 'number') { for (var j = 0; j < m.length; j++) { out.push(str(m[j])); } }",
  "else if (str(m) !== '') { out.push(str(m)); }",
  "} catch (e) {}",
  "return out;",
  "}",
  "function failed(gr, what) {",
  "var m = [], last;",
  "try { if (has(gr, 'getLastErrorMessage')) { last = gr.getLastErrorMessage(); if (last) { m.push(str(last)); } } } catch (e) {}",
  "m = m.concat(messages('getErrorMessages'));",
  "return new Error(what + ' ' + tableOf(gr) + ' failed' + (m.length ? ': ' + m.join('; ') : ' (no platform message; a business rule, data policy or ACL may have stopped it)'));",
  "}",
  "function mustInsert(gr) { var id = gr.insert(); if (!id) { throw failed(gr, 'insert into'); } return str(id); }",
];

const PRELUDE_READ_HELPERS = [
  "function table(name) { var gr = new GlideRecord(name); if (!gr.isValid()) { throw new Error('unknown table: ' + name); } return gr; }",
  "function count(name, query) {",
  "var ga = new GlideAggregate(name);",
  "if (!ga.isValid()) { throw new Error('unknown table: ' + name); }",
  "if (query) { ga.addEncodedQuery(query); }",
  "ga.addAggregate('COUNT'); ga.query();",
  "return ga.next() ? Number(ga.getAggregate('COUNT')) : 0;",
  "}",
  "function missingSchema(spec) {",
  "var missing = [], t, f, i, gr;",
  "for (t in spec) {",
  "if (!OWN(spec, t)) { continue; }",
  "gr = new GlideRecord(t);",
  "if (!gr.isValid()) { missing.push(t); continue; }",
  "f = spec[t] || [];",
  "for (i = 0; i < f.length; i++) { if (!gr.isValidField(f[i])) { missing.push(t + '.' + f[i]); } }",
  "}",
  "return missing;",
  "}",
  "function schemaError(missing, note) { var e = new Error('A4S_SCHEMA: ' + missing.join(', ') + (missing.length > 1 ? ' do' : ' does') + ' not exist on this instance' + note); e.a4sSchema = true; return e; }",
  "function assertSchema(spec) { var m = missingSchema(spec); if (m.length) { throw schemaError(m, ''); } }",
];

const META_ANCHOR = "if (converted) { o = field(o, 'converted', '' + converted); }";

/**
 * The prelude of one run, built from the core and the registry's slots (src/prelude/): with the
 * write helpers, or (`readOnly`, a protected instance) without them.
 */
function prelude(params: PreludeParams, slots?: WrapHooks["slots"]): string {
  const part = preludeParts(params, slots);
  const start = [...PRELUDE_START];
  start.splice(start.indexOf(META_ANCHOR) + 1, 0, ...part.meta);
  const api = [
    "version: 2",
    "params: P.params",
    ...(params.readOnly ? [] : ["mustInsert: mustInsert"]),
    ...part.api,
    "table: table",
    "count: count",
    "assertSchema: assertSchema",
  ];
  return [
    ...start,
    ...(params.readOnly ? [] : PRELUDE_WRITE_HELPERS),
    ...part.helpers,
    ...PRELUDE_READ_HELPERS,
    "function before() {",
    ...part.first,
    "compileBody();",
    ...part.before,
    "out('S', ''); }",
    `API = { ${api.join(", ")} };`,
    `function run() { ${part.line1.join(" ")} return BODY(API); }`,
    "return { emit: emit, err: err, meta: meta, before: before, run: run, api: API };",
    "})",
  ].join(" ");
}

// The user's script travels as a string in the run's literal (P.body) and is compiled by
// `before()` with the global Function (a syntax check that cannot break out of the wrapper) and
// then with eval in this function's scope, so its line numbers are its own; the platform's
// first sight of it is the wrapper's, not a compile error of the page. Unobserved: FIX-051
// observes Function and eval in the global scope, and the lineNumber of a SyntaxError and of a
// thrown error from eval'd code.
const WRAPPER_START = "(function () { var __a4s = ";
const WRAPPER_COMPILER = "function (s) { return eval(s); }";
const WRAPPER_INNER = "; var A4S = __a4s.api; try { __a4s.before(); var __ai4snowResult = __a4s.run();";
const WRAPPER_SUFFIX_START = "if (typeof __ai4snowResult !== 'undefined')";
const WRAPPER_SUFFIX =
  WRAPPER_SUFFIX_START +
  " { __a4s.emit('R', __ai4snowResult); } } catch (e) { __a4s.emit('E', __a4s.err(e)); } try { __a4s.emit('M', __a4s.meta()); } catch (e) {} })();";

/**
 * Wraps a script for the global scope (wrapper v2, CONTRACT-V2). ES5 on purpose: the global
 * scope evaluates in ES5 mode ("Script ES Level: 0"). The epilogue prints the result (or the
 * error), then a meta marker: build tag, instance identity (instance_name,
 * instance_id, session domain), capture context (current update set and
 * application, read after the script ran) and platform messages. `params` reaches
 * the script as `A4S.params`, through one JSON literal; so does the script itself, compiled by
 * `before()` (B-279), and the attribution trailer stays a comment of the posted script: the line
 * right before the suffix, the posted script's last, with its reserved `n=` filled with the tag
 * of `nonce` (B-020).
 */
export function wrapScript(script: string, nonce: string, params: Record<string, unknown> = {}, trailer?: string, hooks: WrapHooks = {}): string {
  const schema = hooks.schema && Object.keys(hooks.schema).length ? hooks.schema : undefined;
  const targets = hooks.write && hooks.targets ? hooks.targets : undefined;
  const literal = scriptLiteral({
    nonce,
    chunk: CHUNK_SIZE,
    ...(hooks.maxResult ? { max: hooks.maxResult } : {}),
    ...(schema ? { schema } : {}),
    ...(targets ? { targets } : {}),
    params,
    body: script,
  });
  const built = prelude(
    {
      readOnly: Boolean(hooks.readOnly),
      ...(schema ? { schema } : {}),
      ...(hooks.maxResult ? { maxResult: hooks.maxResult } : {}),
      ...(hooks.write ? { write: true } : {}),
      ...(targets ? { targets } : {}),
      ...(hooks.write && hooks.tableGuard ? { tableGuard: true } : {}),
      ...(hooks.inFrame ? { inFrame: true } : {}),
      params,
    },
    hooks.slots,
  );
  const last = trailer ? `\n${trailer.replace(TAG_SLOT, ` n=${nonceTag(nonce)}`)}` : "";
  return `${WRAPPER_START}${built}(${literal}, ${WRAPPER_COMPILER})${WRAPPER_INNER}${last}\n${WRAPPER_SUFFIX}`;
}

/**
 * Appends the attribution comment on its own line after the script, so line numbers stay. A script
 * posted so (`--raw`) has no nonce: the reserved `n=` is dropped, and the trailer is B-257's.
 */
export function withTrailer(script: string, trailer?: string): string {
  return trailer ? `${script}\n${trailer.replace(TAG_SLOT, "")}` : script;
}

/** A script `wrapScript` built, split at its run's literal (B-967). */
export interface WrappedParts {
  /** The wrapper's start and the prelude, up to the literal. */
  before: string;
  /** The run's literal: `scriptLiteral` of the nonce, the hooks' values, the parameters and the body. */
  literal: string;
  /** The compiler, the epilogue and the attribution trailer, after the literal. */
  after: string;
  /** Where the value of the literal's `params` member, `A4S.params`, sits in `literal`. */
  params: { start: number; end: number };
}

/** The end of the JSON value at `at`, written as JSON.stringify writes it (no whitespace); -1 when none is there. */
function jsonValueEnd(text: string, at: number): number {
  const first = text[at];
  if (first === '"') {
    for (let i = at + 1; i < text.length; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === '"') return i + 1;
    }
    return -1;
  }
  if (first === "{" || first === "[") {
    let depth = 0;
    for (let i = at; i < text.length; i++) {
      const c = text[i];
      if (c === '"') {
        const end = jsonValueEnd(text, i);
        if (end < 0) return -1;
        i = end - 1;
      } else if (c === "{" || c === "[") {
        depth++;
      } else if ((c === "}" || c === "]") && --depth === 0) {
        return i + 1;
      }
    }
    return -1;
  }
  const primitive = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(text.slice(at, at + 64));
  return primitive ? at + primitive[0].length : -1;
}

/** Where the value of the one top-level member `key` of a JSON object text sits; undefined when it has none, or two. */
function memberSpan(json: string, key: string): { start: number; end: number } | undefined {
  let found: { start: number; end: number } | undefined;
  let at = 1;
  while (json[at] === '"') {
    const keyEnd = jsonValueEnd(json, at);
    if (keyEnd < 0 || json[keyEnd] !== ":") return undefined;
    const valueEnd = jsonValueEnd(json, keyEnd + 1);
    if (valueEnd < 0) return undefined;
    if (JSON.parse(json.slice(at, keyEnd)) === key) {
      if (found) return undefined;
      found = { start: keyEnd + 1, end: valueEnd };
    }
    at = json[valueEnd] === "," ? valueEnd + 1 : valueEnd;
  }
  return at === json.length - 1 && json[at] === "}" ? found : undefined;
}

/**
 * The run's literal of a script `wrapScript` built, located the way it writes it (B-967): the
 * JSON object right after the prelude, read as JSON to its end and followed by the compiler, in a
 * text that starts and ends as the wrapper does; and its `params` member, the one place a run's
 * parameters reach the posted text. Undefined for any other text.
 */
export function wrappedParts(posted: string): WrappedParts | undefined {
  if (!posted.startsWith(WRAPPER_START) || !posted.endsWith(`\n${WRAPPER_SUFFIX}`)) return undefined;
  const open = posted.indexOf('({"nonce":', WRAPPER_START.length);
  if (open < 0) return undefined;
  const start = open + 1;
  const end = jsonValueEnd(posted, start);
  if (end < 0 || !posted.startsWith(`, ${WRAPPER_COMPILER})${WRAPPER_INNER}`, end)) return undefined;
  const literal = posted.slice(start, end);
  const params = memberSpan(literal, "params");
  return params ? { before: posted.slice(0, start), literal, after: posted.slice(end), params } : undefined;
}

/** Who posts a script and why: the part of its attribution trailer that every script of one command shares. */
export interface Attribution {
  /** The CLI version. */
  version: string;
  command: "run" | "discover" | "probe" | "story";
  /** The command's local history id. */
  id: string;
  reason?: string;
  ticket?: string;
  /**
   * A discover that reads every domain (`discover --all-domains --reason`, B-340): every script it
   * posts ends with the field `domains=all`, after the free text, so the instance's execution
   * history shows the opt-in on each page.
   */
  domains?: "all";
  /** B-273: what the analyzer's policy let through, on a run's scripts. */
  policy?: PolicyTrail;
}

/**
 * B-273: the rules a run was sent with although the analyzer found them, as its trailer and its journal
 * line carry them: forced (`--force`), suppressed (an inline comment), allowed (`--allow`, with the
 * table of a `RULE:table`) and left as warnings. Sorted, each once; an empty list is absent.
 */
export interface PolicyTrail {
  forced?: string[];
  suppressed?: string[];
  allowed?: string[];
  warned?: string[];
}

const POLICY_TRAIL_FIELDS = ["forced", "suppressed", "allowed", "warned"] as const;

/** The policy trail of a verdict (B-273), or undefined when nothing was let through. */
export function policyTrail(verdict: {
  forced: readonly string[];
  suppressed: readonly { rule: string }[];
  allowed: readonly string[];
  warned: readonly string[];
}): PolicyTrail | undefined {
  const lists = { ...verdict, suppressed: verdict.suppressed.map((s) => s.rule) };
  const kept = POLICY_TRAIL_FIELDS.filter((field) => lists[field].length);
  return kept.length ? Object.fromEntries(kept.map((field) => [field, [...new Set(lists[field])].sort()])) : undefined;
}

/**
 * The story fields of a `story` trailer (B-919; OD-56 I4-Q22), in this order at the end of the
 * line, each `key=value` like B-020's `n=`. Reserved and empty until B-917 fills them in this
 * order (the story, its frame, the step, the card's hash, the journal's head and the key's
 * fingerprint); B-020's tag `n=` comes right before them and binds the trailer to the prelude's
 * nonce. The free text before it holds no `key=` (B-919's FIX-NEW-trailer-field-forgery, closed by
 * B-020), and `findTrailer` reads the fields from `n=` on only.
 */
export const STORY_TRAILER_FIELDS = ["story", "frame", "step", "cp", "jh", "kfp"] as const;

/** An attribution with an id of its own, for a caller that keeps no history line (tests and tools). */
export function freshAttribution(command: Attribution["command"]): Attribution {
  return { version: packageVersion(), command, id: randomUUID() };
}

/**
 * The attribution trailer (B-215; every posted script, B-257):
 * `// ai-4-snow <version> <command> <id> [<detail>…] reason: <text> ticket: <id>`, with reason
 * and ticket only when given. `detail` names the script within its command, such as a discover
 * page's `<dataset> p<n>`. Every part is flattened like the reason, so none can end the comment.
 * It carries no machine user name and no host (OD-04). A `story` trailer ends with the story
 * fields, after reason and ticket, so the CLI's own fields come after any free text and a reader
 * finds them at the end of the line: `… story= frame= step= cp= jh= kfp=` (B-919, empty until B-917).
 * B-020: the trailer of a `run`, `probe` or `story` then holds the tag `n=`, reserved empty here and
 * filled by `wrapScript` (`… ticket: <id> n=<tag> story= …`); a discover's have none, except
 * `domains=all` when it reads every domain (B-340). The free text holds no `key=` of its own
 * (`unkeyed`), so only the fields after it are the CLI's. B-273: a run's `forced= suppressed=
 * allowed= warned=`, each only when it lists a rule, stand right before `n=`, after the free text.
 */
export function attributionTrailer(attribution: Attribution, ...detail: string[]): string {
  const { version, command, id, reason, ticket, domains, policy } = attribution;
  const parts = ["// ai-4-snow", ...[version, command, id, ...detail].map(sanitiseReason)];
  const why = reason ? sanitiseReason(reason) : "";
  if (why) parts.push(`reason: ${why}`);
  const tag = ticket ? sanitiseReason(ticket) : "";
  if (tag) parts.push(`ticket: ${tag}`);
  const fields =
    command === "discover"
      ? domains === "all"
        ? ["domains=all"]
        : []
      : [...policyFields(policy), "n=", ...(command === "story" ? STORY_TRAILER_FIELDS.map((field) => `${field}=`) : [])];
  return [unkeyed(parts.join(" ")), ...fields].join(" ");
}

/** B-273: a trail's fields as the trailer carries them: `<field>=<rule>[,<rule>…]`, one token each. */
function policyFields(policy: PolicyTrail | undefined): string[] {
  return POLICY_TRAIL_FIELDS.flatMap((field) => {
    const rules = (policy?.[field] ?? []).map((rule) => rule.replace(/[^\w:-]/g, "_"));
    return rules.length ? [`${field}=${rules.join(",")}`] : [];
  });
}

/**
 * A trailer's free text, from `// ai-4-snow` to the ticket, with no `key=` of its own (B-020; B-919's
 * FIX-NEW-trailer-field-forgery): an `=` after a non-space reads `:`, so a reason, a ticket or a
 * detail that holds `n=…` or `story=…` never reads as one of the CLI's fields. Same length: the
 * 120-character cut of a reason stands.
 */
function unkeyed(text: string): string {
  return text.replace(/(?<=\S)=/g, ":");
}

/** A trailer's fields from its tag on (B-020): `n`, then a story trailer's fields in B-919's order. */
export type TrailerField = "n" | (typeof STORY_TRAILER_FIELDS)[number];

/** The CLI's own trailer of a posted text, as `findTrailer` found it (B-020). */
export interface FoundTrailer {
  /** The trailer line as posted. */
  line: string;
  /** Its fields from `n=` on: the tag and, on a story trailer, the story fields; nothing of the free text before. */
  fields: Partial<Record<TrailerField, string>>;
}

const TAG_SHAPE = /^[0-9a-f]{16}$/;
/** The nonce of a posted text's prelude: the first key of the literal the prelude is called with. */
const PRELUDE_NONCE = /\}\)\(\{"nonce":"([0-9a-f]{32})"/;

/**
 * The CLI's own trailer of a posted text (B-020; OD-56 I4-Q22): the posted script's last line, the
 * one right before the wrapper's suffix, and only when it is a trailer whose `n=` is `tag` and the
 * text's prelude has the nonce of that tag. Its fields are read from `n=` on, never from the free
 * text before it. A look-alike line, a copied trailer of another run (another tag), a trailer that
 * is not that line, or a text that is not a wrapped script (a `--raw` run has no nonce) give
 * undefined. Every reader of execution history matches a run with it, by the `nonceTag` its
 * journal kept, never by the trailer's text.
 */
export function findTrailer(posted: string, tag: string): FoundTrailer | undefined {
  if (!TAG_SHAPE.test(tag)) return undefined;
  const lines = posted.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const [first] = lines;
  const line = lines.at(-2);
  const nonce = first?.startsWith(WRAPPER_START) ? PRELUDE_NONCE.exec(first)?.[1] : undefined;
  if (lines.length < 3 || lines.at(-1) !== WRAPPER_SUFFIX || !nonce || nonceTag(nonce) !== tag || !line?.startsWith("// ai-4-snow ")) return undefined;
  const tokens = line.split(" ");
  let at = tokens.length - 1;
  while (at >= 0 && !tokens[at]!.startsWith("n=")) at--;
  if (at < 0 || tokens[at] !== `n=${tag}`) return undefined;
  const fields: FoundTrailer["fields"] = { n: tag };
  let next = 0;
  for (const token of tokens.slice(at + 1)) {
    const key = token.slice(0, Math.max(0, token.indexOf("=")));
    const index = (STORY_TRAILER_FIELDS as readonly string[]).indexOf(key, next);
    if (index < 0) return undefined;
    fields[STORY_TRAILER_FIELDS[index]!] = token.slice(key.length + 1);
    next = index + 1;
  }
  return { line, fields };
}

/** Strips the platform's "*** Script: " prefix from a printed line. */
function cleanLine(line: string): string {
  return line.startsWith(PRINT_PREFIX) ? line.slice(PRINT_PREFIX.length) : line;
}

type Kind = "result" | "error" | "meta" | "capped" | "start" | "refusal";
const KINDS: Record<string, Kind> = { R: "result", E: "error", M: "meta", T: "capped", S: "start", P: "refusal" };

/** An accepted marker: its JSON value, the raw text when it is not JSON, or why its chunks did not add up. */
type Marked = { kind: Kind; value?: unknown; bad?: string; incomplete?: string };

/**
 * Only a line printed by gs.print carries a marker. The platform echoes the
 * wrapped source on a compilation error, and that echo contains the marker text.
 * A chunked payload's lines read `@@A4S:<nonce>:R#<n>/<m>@@<part>`.
 */
function readMarker(line: string, nonce: string): { kind: Kind; part?: [number, number]; payload: string } | null {
  const start = `${PRINT_PREFIX}@@A4S:${nonce}:`;
  if (!line.startsWith(start)) return null;
  const head = /^([REMTSP])(?:#(\d{1,6})\/(\d{1,6}))?@@/.exec(line.slice(start.length));
  const kind = head?.[1] ? KINDS[head[1]] : undefined;
  if (!head || !kind) return null;
  const payload = line.slice(start.length + head[0].length);
  return head[2] ? { kind, part: [Number(head[2]), Number(head[3])], payload } : { kind, payload };
}

function decode(kind: Kind, json: string): Marked {
  try {
    return { kind, value: JSON.parse(json) };
  } catch {
    return { kind, bad: json };
  }
}

/** Reads every marker in order; chunked payloads are joined back into one marker. */
function collectMarkers(lines: string[], nonce: string): { marked: Marked[]; rest: string[] } {
  const marked: Marked[] = [];
  const rest: string[] = [];
  let open: { kind: Kind; total: number; parts: string[] } | undefined;
  const close = (): void => {
    if (open) marked.push({ kind: open.kind, incomplete: `${open.parts.length} of ${open.total} chunks arrived` });
    open = undefined;
  };
  for (const line of lines) {
    const found = readMarker(line, nonce);
    if (!found) {
      rest.push(line);
      continue;
    }
    if (!found.part) {
      close();
      marked.push(decode(found.kind, found.payload));
      continue;
    }
    const [index, total] = found.part;
    if (index === 1) {
      close();
      open = { kind: found.kind, total, parts: [] };
    }
    if (!open || open.kind !== found.kind || open.total !== total || open.parts.length !== index - 1) {
      close();
      marked.push({ kind: found.kind, incomplete: `chunk ${index} of ${total} arrived out of order` });
      continue;
    }
    open.parts.push(found.payload);
    if (open.parts.length === open.total) {
      marked.push(decode(open.kind, open.parts.join("")));
      open = undefined;
    }
  }
  close();
  return { marked, rest };
}

/**
 * Rhino reports lineNumber 0 for a thrown Error; the real line is the first
 * "script:<n>" frame of the stack.
 */
function errorLine(value: Pick<Partial<ScriptError>, "line" | "stack"> | undefined): number | undefined {
  if (typeof value?.line === "number" && value.line > 0) return value.line;
  const frame = typeof value?.stack === "string" ? value.stack.match(/\bscript:(\d+)/) : null;
  const line = frame?.[1] ? Number(frame[1]) : 0;
  return line > 0 ? line : undefined;
}

function applyMarked(parsed: ParsedOutput, marked: Marked): void {
  if (marked.incomplete) {
    const what = marked.kind === "result" ? "result" : "error report";
    parsed.error = { message: `The ${what} was cut short: ${marked.incomplete}` };
    return;
  }
  if (marked.kind === "capped") {
    const value = marked.value;
    if (isObject(value) && value.truncated === true && typeof value.chars === "number" && value.chars >= 0) {
      parsed.capped = { chars: value.chars, shape: value.shape ?? "unknown" };
    } else {
      parsed.error = { message: `Capped-result marker carried unexpected content: ${String(marked.bad ?? JSON.stringify(value)).slice(0, 200)}` };
    }
    return;
  }
  if (marked.kind === "result") {
    if (marked.bad !== undefined) {
      parsed.error = { message: `Result marker carried invalid JSON: ${marked.bad.slice(0, 200)}` };
    } else {
      parsed.result = marked.value;
    }
    return;
  }
  const value = marked.value as Partial<ScriptError> | undefined;
  const line = errorLine(value);
  parsed.error = {
    message: typeof value?.message === "string" ? value.message : String(marked.bad ?? "unknown error"),
    ...(line ? { line } : {}),
    ...(value?.stack ? { stack: value.stack } : {}),
  };
}

const PRELUDE_KINDS: ReadonlySet<string> = new Set<string>([...PRECONDITION_KINDS, "compile"]);

/** The refusal a `P` marker reports; undefined when its kind or shape is not one a slot can report. */
function readRefusal(marked: Marked): PreludeRefusal | undefined {
  const value = marked.value;
  if (!isObject(value) || typeof value.kind !== "string" || !PRELUDE_KINDS.has(value.kind) || !isObject(value.detail)) return undefined;
  const { message, line, missing, ...rest } = value.detail;
  const kind = value.kind as PreludeRefusal["kind"];
  const misses = kind === "schema" ? schemaMisses(missing) : undefined;
  if (kind === "schema" && !misses) return undefined;
  return {
    kind,
    message: typeof message === "string" ? message : `${kind}: a check before the script's first line failed`,
    ...(typeof line === "number" && Number.isInteger(line) && line > 0 ? { line } : {}),
    ...(misses ? { missing: misses } : {}),
    ...(Object.keys(rest).length ? { detail: rest } : {}),
  };
}

const SCHEMA_MISS = /^([A-Za-z0-9_]+)(?:\.([A-Za-z0-9_]+))?$/;

/** The `table` / `table.field` names of the wrapper's schema error; undefined unless there is at least one. */
function schemaMisses(value: unknown): SchemaMiss[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: SchemaMiss[] = [];
  for (const item of value) {
    const m = typeof item === "string" ? SCHEMA_MISS.exec(item) : null;
    if (m) out.push(m[2] === undefined ? { table: m[1]! } : { table: m[1]!, field: m[2] });
  }
  return out.length ? out : undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

function recordRef(value: unknown): RecordRef | undefined {
  if (!isObject(value) || typeof value.sysId !== "string" || !value.sysId) return undefined;
  return { sysId: value.sysId, ...(typeof value.name === "string" ? { name: value.name } : {}) };
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * B-232: the epilogue prints the meta marker last, after the result or error. A meta marker cut
 * short (across its chunks or inside its one line, so that it holds no JSON object) on a page with
 * no result, error or capped marker is a run that returned nothing, with this warning; after one
 * of those markers the outcome is unknown instead (FIX-035, `unconfirmed`).
 */
const META_MISSING =
  "the wrapper's closing marker did not come back complete, so the page may have been cut short: build, live, capture, " +
  "platformMessages and instanceTime are missing; if the script wrote, check its effects";

/** Copies the meta marker's known fields, typed; anything else in it is dropped. */
function applyMeta(parsed: ParsedOutput, value: unknown): void {
  if (!isObject(value)) return;
  if (typeof value.build === "string" && value.build) parsed.build = value.build;
  const live: LiveIdentity = {};
  for (const key of ["instanceName", "instanceId", "sessionDomain"] as const) {
    const text = value[key];
    if (typeof text === "string" && text) live[key] = text;
  }
  if (Object.keys(live).length) parsed.live = live;
  if (isObject(value.capture)) {
    const updateSet = recordRef(value.capture.updateSet);
    const application = recordRef(value.capture.application);
    if (updateSet || application) parsed.capture = { ...(updateSet ? { updateSet } : {}), ...(application ? { application } : {}) };
  }
  if (isObject(value.messages)) {
    const error = stringList(value.messages.error);
    const info = stringList(value.messages.info);
    if (error.length || info.length) parsed.platformMessages = { ...(error.length ? { error } : {}), ...(info.length ? { info } : {}) };
  }
  const instanceTime = instanceTimeOf(value.instanceTime);
  if (instanceTime) parsed.instanceTime = instanceTime;
  for (const key of ["production", "smtp"] as const) {
    const flag = value[key];
    if (flag === "true" || flag === "false") parsed[key] = flag;
  }
  const policy = policySeenOf(value.policy);
  if (policy) parsed.policy = policy;
  if (typeof value.converted === "number" && value.converted > 0) {
    parsed.warnings = [
      ...(parsed.warnings ?? []),
      `${value.converted} Java/Glide value(s) in the result were converted (records to {table, sys_id}, others to strings); ` +
        "return primitives instead: String(gr.field), gr.getValue('field')",
    ];
  }
}

/**
 * Reads the output of a run wrapped with `nonce`. The wrapper epilogue prints
 * exactly one result-or-error marker and then one meta marker, so the last of
 * each is the one accepted; any other marked line is ignored with a warning.
 * Once a marker was read, the platform's own error lines go to `platformLog`
 * instead of `logs`, and `printedOnly` no longer applies: a compile error leaves no marker.
 * A result, error or capped marker without the complete meta marker after it is `unconfirmed`
 * (FIX-035, OD-32: the runner makes it an unknown outcome); a page with no marker at all is the
 * runner's to judge.
 */
export function parseOutput(output: string, nonce: string, options: { printedOnly?: boolean } = {}): ParsedOutput {
  const parsed: ParsedOutput = { logs: [] };
  const { marked, rest } = collectMarkers(output.split("\n"), nonce);
  // An `S` or `P` is the wrapper's progress, not an outcome (B-279). Only a `P` before any `S` counts: the
  // script cannot have printed it, and one after an `S` is the script's own (or noise).
  const started = marked.findIndex((item) => item.kind === "start");
  const refusal = marked.slice(0, started === -1 ? undefined : started).find((item) => item.kind === "refusal");
  const refused = refusal ? readRefusal(refusal) : undefined;
  const outcome = marked.filter((item) => item.kind !== "meta" && item.kind !== "start" && item.kind !== "refusal");
  const meta = marked.filter((item) => item.kind === "meta");
  if (refused && outcome.length === 0) parsed.refusal = refused;
  if (outcome.length > 0 || meta.length > 0) parsed.marked = true;
  for (const raw of rest) {
    // The echoed wrapper (the platform may truncate it) is not the script's output.
    if (raw.startsWith(WRAPPER_SUFFIX_START.slice(0, 30)) || cleanLine(raw).startsWith(WRAPPER_START)) continue;
    // After a compile error everything not printed is the platform's echo of the script.
    if (options.printedOnly && !parsed.marked && !raw.startsWith(PRINT_PREFIX)) continue;
    if (parsed.marked && isPlatformErrorLine(raw)) {
      (parsed.platformLog ??= []).push(raw);
      continue;
    }
    if (raw.trim().length > 0) parsed.logs.push(cleanLine(raw));
  }
  const accepted = outcome.at(-1);
  if (accepted) applyMarked(parsed, accepted);
  const extra = outcome.length - 1 + Math.max(0, meta.length - 1);
  if (extra > 0) parsed.warnings = [`${extra} extra result/error marker(s) in the output were ignored`];
  const lastMeta = meta.at(-1);
  if (lastMeta && lastMeta.value !== undefined) applyMeta(parsed, lastMeta.value);
  const metaMissing = !lastMeta || lastMeta.incomplete !== undefined || !isObject(lastMeta.value);
  // The meta marker closes the run only after the outcome's marker (FIX-035).
  const closed = lastMeta !== undefined && !metaMissing && (!accepted || marked.indexOf(lastMeta) > marked.indexOf(accepted));
  if (accepted && !closed) parsed.unconfirmed = accepted.kind === "result" || accepted.kind === "capped" ? accepted.kind : "error";
  else if (parsed.marked && metaMissing) parsed.warnings = [...(parsed.warnings ?? []), META_MISSING];
  return parsed;
}

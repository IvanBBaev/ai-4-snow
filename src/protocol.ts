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
// comes back as `error.kind: "schema"` with the `missing` names, B-253).

import { randomBytes, randomUUID } from "node:crypto";
import { isPlatformErrorLine, PRINT_PREFIX } from "./page.js";
import { packageVersion } from "./version.js";

/** A table (or one of its fields) the wrapper's check before line 1 did not find (B-253). */
export interface SchemaMiss {
  table: string;
  field?: string;
  /** What the instance's knowledge has instead, as `table` or `table.field` (added by the CLI). */
  suggestions?: string[];
}

export interface ScriptError {
  /**
   * "compile": the platform refused to compile the script (no line of it ran). "schema": the
   * wrapper reports that its check before the script's first line found tables or fields
   * missing (`missing`), so none of the script's lines ran; instance output like the rest of
   * the error, since the script can print one itself (B-253).
   */
  kind?: "compile" | "schema";
  message: string;
  line?: number;
  stack?: string;
  /** Compile errors: the script lines around `line` (at most 5). */
  source?: string[];
  /** Schema errors: the names the instance does not have. */
  missing?: SchemaMiss[];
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
 * no database query. Property names provisional: verify with B-219.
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

export interface ParsedOutput {
  /**
   * A marker of this run was read (result, error, capped or meta: the wrapper prints them only
   * once the script returned or threw), so the outcome is the wrapper's; a platform line never
   * decides it (B-255).
   */
  marked?: true;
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
  /** The instance's glide.buildtag, from the meta marker. */
  build?: string;
  /** instance_name, instance_id and the session domain, from the meta marker. */
  live?: LiveIdentity;
  capture?: CaptureContext;
  platformMessages?: PlatformMessages;
}

export interface Markers {
  result: string;
  error: string;
  meta: string;
  capped: string;
}

/** A 128-bit random nonce, hex-encoded. One per run. */
export function newNonce(): string {
  return randomBytes(16).toString("hex");
}

export function markersFor(nonce: string): Markers {
  return { result: `@@A4S:${nonce}:R@@`, error: `@@A4S:${nonce}:E@@`, meta: `@@A4S:${nonce}:M@@`, capped: `@@A4S:${nonce}:T@@` };
}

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
}

/**
 * An ES5 literal for a JSON value: JSON plus escaped U+2028/U+2029, which are
 * line terminators in an ES5 string literal (SEC-R-20). Values reach a posted
 * script only through this, never by splicing strings.
 */
export function scriptLiteral(value: unknown): string {
  return (JSON.stringify(value) ?? "null").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

// The prelude, one line in the posted script (so the user's line 1 stays line 1).
// ES5 only; no line comments, every statement ends in ";". Every platform call is
// feature-checked and inside try/catch, except in the helpers the script calls itself
// (A4S.mustInsert, mustUpdate, table, count: B-614), which throw on purpose so a failed
// write or an unknown table is an error, never ok:true. Global scope only: gs.print is the printer,
// since scoped runs are refused until B-220 (R-03). The replacer uses no Java
// reflection (R-03): host objects are told apart by their [[Class]] tag and by
// duck typing. verify with B-219: Rhino's [[Class]] of Java/Glide objects
// ("JavaObject", "GlideRecord", ...), GlideUpdateSet.get(), gs.getCurrentApplicationId(),
// the instance_name/instance_id properties, gs.getSession().getCurrentDomainID(),
// gs.getErrorMessages()/getInfoMessages() in global, and that a 500 KB gs.print line
// and a 2 MB page answer come back whole.
const PRELUDE = [
  "(function (P) {",
  "var converted = 0;",
  "var JS_TAGS = { '[object Object]': 1, '[object Array]': 1, '[object String]': 1, '[object Number]': 1, '[object Boolean]': 1, '[object Date]': 1, '[object Error]': 1, '[object Arguments]': 1, '[object RegExp]': 1, '[object Math]': 1, '[object JSON]': 1 };",
  "function has(x, name) { try { return x !== null && x !== undefined && typeof x[name] === 'function'; } catch (e) { return false; } }",
  "function str(x) { try { return String(x); } catch (e) { return '[unprintable]'; } }",
  "function isRecord(x) { return has(x, 'getUniqueValue') && has(x, 'getTableName') && has(x, 'next'); }",
  "function isElement(x) { return has(x, 'getED') || (has(x, 'nil') && has(x, 'getDisplayValue')); }",
  "function replacer(k, x) {",
  "if (x === null || typeof x !== 'object') { return x; }",
  "try {",
  "if (isRecord(x)) { converted++; return { table: str(x.getTableName()), sys_id: str(x.getUniqueValue()) }; }",
  "if (isElement(x) || !JS_TAGS[Object.prototype.toString.call(x)]) { converted++; return str(x); }",
  "} catch (e) { converted++; return str(x); }",
  "return x;",
  "}",
  "var TAG = Object.prototype.toString, OWN = Object.prototype.hasOwnProperty;",
  "function isArray(x) { return TAG.call(x) === '[object Array]'; }",
  "function isPlain(x) { return x !== null && typeof x === 'object' && TAG.call(x) === '[object Object]'; }",
  "function plain(x) { var c = converted, v = replacer('', x); converted = c; return v; }",
  "function kindOf(x) { if (x === null) { return 'null'; } if (isArray(x)) { return 'array(' + x.length + ')'; } return TAG.call(x) === '[object Date]' ? 'string' : typeof x; }",
  "function keyList(o) { var k = [], n = 0, p; for (p in o) { if (OWN.call(o, p)) { n++; if (k.length < 30) { k.push(p); } } } return '{' + k.join(',') + (n > 30 ? ',\\u2026' : '') + '}'; }",
  "function describe(x) {",
  "x = plain(x);",
  "if (isArray(x)) { if (!x.length) { return 'array(0)'; } var f = plain(x[0]); return 'array(' + x.length + ') of ' + (isPlain(f) ? keyList(f) : kindOf(f)); }",
  "return isPlain(x) ? 'object ' + keyList(x) : kindOf(x);",
  "}",
  "function shape(x) { x = plain(x); if (!isPlain(x)) { return describe(x); } var out = {}, n = 0, p; for (p in x) { if (OWN.call(x, p)) { if (n < 30) { out[p] = describe(x[p]); } n++; } } if (n > 30) { out['\\u2026'] = (n - 30) + ' more keys'; } return out; }",
  "function marker(kind, part) { return '@@A4S:' + P.nonce + ':' + kind + part + '@@'; }",
  "function emit(kind, value) {",
  "var s;",
  "try { s = JSON.stringify(value, replacer); } catch (e) {",
  "if (kind !== 'R') { throw e; }",
  "kind = 'E'; s = JSON.stringify({ message: 'The returned value is not JSON-serialisable: ' + str((e && e.message) || e) });",
  "}",
  "if (typeof s !== 'string') { s = 'null'; }",
  "if (kind === 'R' && P.max && s.length > P.max) { var sh; try { sh = shape(value); } catch (e) { sh = 'unknown'; } kind = 'T'; s = JSON.stringify({ truncated: true, chars: s.length, shape: sh }); }",
  "if (s.length <= P.chunk) { gs.print(marker(kind, '') + s); return; }",
  "var parts = [], i = 0, end, c;",
  "while (i < s.length) {",
  "end = Math.min(i + P.chunk, s.length); c = s.charCodeAt(end - 1);",
  "if (end < s.length && c >= 0xD800 && c <= 0xDBFF) { end--; }",
  "parts.push(s.substring(i, end)); i = end;",
  "}",
  "for (var n = 0; n < parts.length; n++) { gs.print(marker(kind, '#' + (n + 1) + '/' + parts.length) + parts[n]); }",
  "}",
  "function err(e) { if (e && e === failedBefore) { return { kind: 'schema', message: str(e.message), missing: e.a4sMissing }; } if (e && e.a4sSchema) { return { message: str(e.message) }; } return { message: str((e && e.message) || e), line: e && e.lineNumber, stack: e && e.stack ? str(e.stack) : '' }; }",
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
  "function named(id, open) {",
  "var r = { sysId: id };",
  "try { if (typeof GlideRecord !== 'undefined') { var g = open(); if (g.get(id)) { r.name = str(g.getValue('name')); } } } catch (e) {}",
  "return r;",
  "}",
  "function updateSetId() {",
  "var id = '';",
  "try { if (typeof GlideUpdateSet !== 'undefined') { id = str(new GlideUpdateSet().get() || ''); } } catch (e) {}",
  "try { if (!id && has(gs, 'getPreference')) { id = str(gs.getPreference('sys_update_set') || ''); } } catch (e) {}",
  "return id;",
  "}",
  "function prop(name) { try { if (has(gs, 'getProperty')) { var v = gs.getProperty(name); if (v) { return str(v); } } } catch (e) {} return ''; }",
  "function sessionDomain() { try { if (has(gs, 'getSession')) { var s = gs.getSession(); if (has(s, 'getCurrentDomainID')) { return str(s.getCurrentDomainID() || ''); } } } catch (e) {} return ''; }",
  "function meta() {",
  "var m = { capture: {} }, id;",
  "id = prop('glide.buildtag'); if (id) { m.build = id; }",
  "id = prop('instance_name'); if (id) { m.instanceName = id; }",
  "id = prop('instance_id'); if (id) { m.instanceId = id; }",
  "id = sessionDomain(); if (id) { m.sessionDomain = id; }",
  "id = updateSetId(); if (id) { m.capture.updateSet = named(id, function () { return new GlideRecord('sys_update_set'); }); }",
  "try { if (has(gs, 'getCurrentApplicationId')) { id = str(gs.getCurrentApplicationId() || ''); if (id) { m.capture.application = named(id, function () { return new GlideRecord('sys_scope'); }); } } } catch (e) {}",
  "var errors = messages('getErrorMessages'), info = messages('getInfoMessages');",
  "if (errors.length || info.length) { m.messages = {}; if (errors.length) { m.messages.error = errors; } if (info.length) { m.messages.info = info; } }",
  "if (converted) { m.converted = converted; }",
  "return m;",
  "}",
  "function tableOf(gr) { try { return str(gr.getTableName()); } catch (e) { return 'the record'; } }",
  "function failed(gr, what) {",
  "var m = [], last;",
  "try { if (has(gr, 'getLastErrorMessage')) { last = gr.getLastErrorMessage(); if (last) { m.push(str(last)); } } } catch (e) {}",
  "m = m.concat(messages('getErrorMessages'));",
  "return new Error(what + ' ' + tableOf(gr) + ' failed' + (m.length ? ': ' + m.join('; ') : ' (no platform message; a business rule, data policy or ACL may have stopped it)'));",
  "}",
  "function mustInsert(gr) { var id = gr.insert(); if (!id) { throw failed(gr, 'insert into'); } return str(id); }",
  "function mustUpdate(gr) { var id = gr.update(); if (!id) { throw failed(gr, 'update of'); } return str(id); }",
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
  "if (!OWN.call(spec, t)) { continue; }",
  "gr = new GlideRecord(t);",
  "if (!gr.isValid()) { missing.push(t); continue; }",
  "f = spec[t] || [];",
  "for (i = 0; i < f.length; i++) { if (!gr.isValidField(f[i])) { missing.push(t + '.' + f[i]); } }",
  "}",
  "return missing;",
  "}",
  "function schemaError(missing, note) { var e = new Error('A4S_SCHEMA: ' + missing.join(', ') + (missing.length > 1 ? ' do' : ' does') + ' not exist on this instance' + note); e.a4sSchema = true; return e; }",
  "function assertSchema(spec) { var m = missingSchema(spec); if (m.length) { throw schemaError(m, ''); } }",
  "var failedBefore = null;",
  "function before() { if (P.schema) { var m = missingSchema(P.schema); if (m.length) { failedBefore = schemaError(m, ' (checked before the first line of the script, so none of it ran)'); failedBefore.a4sMissing = m; throw failedBefore; } } }",
  "return { emit: emit, err: err, meta: meta, before: before, api: { version: 2, params: P.params, mustInsert: mustInsert, mustUpdate: mustUpdate, table: table, count: count, assertSchema: assertSchema } };",
  "})",
].join(" ");

// The user's script sits between WRAPPER_INNER and the epilogue, inside its own
// function: a `var A4S` or `__a4s` in the script cannot reach the epilogue's copy.
const WRAPPER_START = "(function () { var __a4s = ";
const WRAPPER_INNER = "; var A4S = __a4s.api; try { __a4s.before(); var __ai4snowResult = (function () {";
const WRAPPER_SUFFIX_START = "})(); if (typeof __ai4snowResult !== 'undefined')";
const WRAPPER_SUFFIX =
  WRAPPER_SUFFIX_START +
  " { __a4s.emit('R', __ai4snowResult); } } catch (e) { __a4s.emit('E', __a4s.err(e)); } try { __a4s.emit('M', __a4s.meta()); } catch (e) {} })();";

/**
 * Wraps a script for the global scope (wrapper v2). ES5 on purpose: the global
 * scope evaluates in ES5 mode ("Script ES Level: 0"). Line 1 holds the prelude
 * and then the script's own first line. The epilogue prints the result (or the
 * error), then a meta marker: build tag, instance identity (instance_name,
 * instance_id, session domain), capture context (current update set and
 * application, read after the script ran) and platform messages. `params` reaches
 * the script as `A4S.params`, through one JSON literal.
 */
export function wrapScript(script: string, nonce: string, params: Record<string, unknown> = {}, trailer?: string, hooks: WrapHooks = {}): string {
  const schema = hooks.schema && Object.keys(hooks.schema).length ? hooks.schema : undefined;
  const literal = scriptLiteral({ nonce, chunk: CHUNK_SIZE, ...(hooks.maxResult ? { max: hooks.maxResult } : {}), ...(schema ? { schema } : {}), params });
  return `${WRAPPER_START}${PRELUDE}(${literal})${WRAPPER_INNER}${withTrailer(script, trailer)}\n${WRAPPER_SUFFIX}`;
}

/** Appends the attribution comment on its own line after the script, so line numbers stay. */
export function withTrailer(script: string, trailer?: string): string {
  return trailer ? `${script}\n${trailer}` : script;
}

const REASON_MAX = 120;

/** One line, no comment terminator, at most 120 characters (PRD-07, SEC-R-06). */
export function sanitiseReason(reason: string): string {
  const flat = reason
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\*\//g, "* /")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > REASON_MAX ? `${flat.slice(0, REASON_MAX - 1)}…` : flat;
}

/** Who posts a script and why: the part of its attribution trailer that every script of one command shares. */
export interface Attribution {
  /** The CLI version. */
  version: string;
  command: "run" | "discover" | "probe";
  /** The command's local history id. */
  id: string;
  reason?: string;
  ticket?: string;
}

/** An attribution with an id of its own, for a caller that keeps no history line (tests and tools). */
export function freshAttribution(command: Attribution["command"]): Attribution {
  return { version: packageVersion(), command, id: randomUUID() };
}

/**
 * The attribution trailer (B-215; every posted script, B-257):
 * `// ai-4-snow <version> <command> <id> [<detail>…] reason: <text> ticket: <id>`, with reason
 * and ticket only when given. `detail` names the script within its command, such as a discover
 * page's `<dataset> p<n>`. Every part is flattened like the reason, so none can end the comment.
 * It carries no machine user name and no host (OD-04).
 */
export function attributionTrailer(attribution: Attribution, ...detail: string[]): string {
  const { version, command, id, reason, ticket } = attribution;
  const parts = ["// ai-4-snow", ...[version, command, id, ...detail].map(sanitiseReason)];
  const why = reason ? sanitiseReason(reason) : "";
  if (why) parts.push(`reason: ${why}`);
  const tag = ticket ? sanitiseReason(ticket) : "";
  if (tag) parts.push(`ticket: ${tag}`);
  return parts.join(" ");
}

/**
 * Strips the platform's "*** Script: " prefix from a printed line, and the
 * wrapper prelude from the source the platform echoes on a compilation error.
 */
function cleanLine(line: string): string {
  const printed = line.startsWith(PRINT_PREFIX) ? line.slice(PRINT_PREFIX.length) : line;
  if (!printed.startsWith(WRAPPER_START)) return printed;
  const inner = printed.indexOf(WRAPPER_INNER);
  return inner === -1 ? printed : printed.slice(inner + WRAPPER_INNER.length);
}

type Kind = "result" | "error" | "meta" | "capped";
const KINDS: Record<string, Kind> = { R: "result", E: "error", M: "meta", T: "capped" };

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
  const head = /^([REMT])(?:#(\d{1,6})\/(\d{1,6}))?@@/.exec(line.slice(start.length));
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
  const value = marked.value as (Omit<Partial<ScriptError>, "missing"> & { missing?: unknown }) | undefined;
  const line = errorLine(value);
  const missing = value?.kind === "schema" ? schemaMisses(value.missing) : undefined;
  parsed.error = {
    ...(missing ? { kind: "schema" as const } : {}),
    message: typeof value?.message === "string" ? value.message : String(marked.bad ?? "unknown error"),
    ...(line ? { line } : {}),
    ...(value?.stack ? { stack: value.stack } : {}),
    ...(missing ? { missing } : {}),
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
 * B-232: the epilogue prints the meta marker last, after the result or error. Without it (or with
 * it cut short, across its chunks or inside its one line, so that it holds no JSON object) the
 * outcome still stands, but the page may have ended early, and what the meta marker reports is
 * missing: a business rule's abort message, where metadata writes went.
 */
const META_MISSING =
  "the wrapper's closing marker did not come back complete, so the page may have been cut short: build, live, capture and " +
  "platformMessages are missing. The outcome stands; if the script wrote, check its effects";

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
 * A marker without the complete meta marker after it keeps its outcome, with a warning (B-232);
 * a page with no marker at all is the runner's to judge.
 */
export function parseOutput(output: string, nonce: string, options: { printedOnly?: boolean } = {}): ParsedOutput {
  const parsed: ParsedOutput = { logs: [] };
  const { marked, rest } = collectMarkers(output.split("\n"), nonce);
  if (marked.length > 0) parsed.marked = true;
  for (const raw of rest) {
    // The echoed wrapper (the platform may truncate it) is not the script's output.
    if (raw.startsWith(WRAPPER_SUFFIX_START.slice(0, 30))) continue;
    // After a compile error everything not printed is the platform's echo of the script.
    if (options.printedOnly && !parsed.marked && !raw.startsWith(PRINT_PREFIX)) continue;
    if (parsed.marked && isPlatformErrorLine(raw)) {
      (parsed.platformLog ??= []).push(raw);
      continue;
    }
    if (raw.trim().length > 0) parsed.logs.push(cleanLine(raw));
  }
  const outcome = marked.filter((item) => item.kind !== "meta");
  const meta = marked.filter((item) => item.kind === "meta");
  const accepted = outcome.at(-1);
  if (accepted) applyMarked(parsed, accepted);
  const extra = outcome.length - 1 + Math.max(0, meta.length - 1);
  if (extra > 0) parsed.warnings = [`${extra} extra result/error marker(s) in the output were ignored`];
  const lastMeta = meta.at(-1);
  if (lastMeta && lastMeta.value !== undefined) applyMeta(parsed, lastMeta.value);
  if (parsed.marked && (!lastMeta || lastMeta.incomplete || !isObject(lastMeta.value))) parsed.warnings = [...(parsed.warnings ?? []), META_MISSING];
  return parsed;
}

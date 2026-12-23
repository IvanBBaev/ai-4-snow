import { neverRecordKeyFieldsCopy, neverRows, NEVER_LIST, type NeverList, type NeverRow } from "../never/index.js";
import type { PreludeSlot } from "./types.js";

/**
 * The never list as `before()` holds it (B-034; OD-53 I4-U3): the rows that apply outside a
 * frame, each matcher without its `source` and `verified`, and the file's version. Generated from
 * src/never/never-v1.json when the wrapper is built; test/prelude/never.test.js parses the copy
 * back out of a posted script and compares it with the file's rows, and the write-mode golden
 * wrapper (test/golden/wrapper-v2-write.js) pins its bytes.
 */
export function neverCopy(list: Pick<NeverList, "version"> & { rows: readonly NeverRow[] } = { version: NEVER_LIST.version, rows: neverRows() }): unknown {
  return {
    version: list.version,
    rows: list.rows.map((row) => ({
      id: row.id,
      match: row.match.map(({ source: _source, verified: _verified, ...matcher }) => matcher),
    })),
  };
}

// The check, ES5 on one line each. A name is compared trimmed and in lower case, a pattern's
// trailing `*` matches by prefix, as src/never/index.ts does. A table target matches a matcher
// when the table and one of its ops do, and none of the matcher's `except` (FIX-154), and, for a
// matcher narrowed to fields, when the run sets one of them, or a field whose name holds one of
// its `fieldsContaining` as a part (FIX-274), or, with `fieldNamedAtRunTime`, a field the analysis
// could not name. A matcher with `extensions` (FIX-287) also matches a target whose ancestors, by
// the run's knowledge, hold one of its tables, as it matches that table; a target whose ancestors
// hold none of them it does not match; and a target without ancestors, whose hierarchy the run does
// not know, it matches where the run sets a field whose name holds one of its parts.
// A matcher with `knownExtensions` (B-946) matches a target whose ancestors hold one of its tables
// the same way, and none without ancestors. One with `fieldTypes` (B-946) matches a target the
// analysis gives a field of those types it may set (`secretFields`), as the run's knowledge has them.
// A target without ops counts as every op (fail closed); a TableUtils drop's
// target has every op and a field the analysis could not name (FIX-154). A property is taken by
// the first matcher, in file order, that matches it, so `ai4snow.policy` is
// WRITE-POLICY-PROPERTY. B-259's calls, preferences and class words,
// and B-946's namespaces, are copied but not read here.
// The record matchers (FIX-154) are read for the run's sys_ids (FIX-273): where the analysis hands
// it the sys_ids the script and its --file texts may hold (`recordKeys`, in a run that writes a
// table of a control's named records, one the analysis cannot resolve, or runs a scheduled job),
// `before()` loads each of them from each table of a records matcher, with the run's own reads (no
// business rule that hides a record from a query, as a script that turns them off reads), and
// refuses one that is a named record (its display value, or that of one of its references, holds
// one of the matcher's names, in any case, white space as one space), and refuses the run where a
// read fails (fail closed: it cannot tell the sys_id from a named record's).
const RECORD_CHECK = [
  "function neverRecordText(x) { return neverName(x).replace(/\\s+/g, ' '); }",
  "function neverKeyHit(m, texts) { var i, j, x; for (i = 0; i < texts.length; i++) { x = neverRecordText(texts[i]); for (j = 0; j < m.records.length; j++) { if (x.indexOf(m.records[j]) >= 0) { return texts[i]; } } } return null; }",
  "function neverKeys(t) { var keys = (t && t.recordKeys) || [], rows = NEVER_LIST.rows, r, k, m, j, i, f, p, tb, gr, texts, fields, named; if (!keys.length) { return null; } for (r = 0; r < rows.length; r++) { for (k = 0; k < rows[r].match.length; k++) { m = rows[r].match[k]; if (!m.records) { continue; } for (j = 0; j < m.recordTables.length; j++) { p = m.recordTables[j]; tb = p.charAt(p.length - 1) === '*' ? p.substring(0, p.length - 1) : p; fields = NEVER_RECORD_FIELDS[p] || []; for (i = 0; i < keys.length; i++) { try { gr = new GlideRecord(tb); if (!gr.isValid()) { break; } gr.setWorkflow(false); if (!gr.get(str(keys[i]).toLowerCase())) { continue; } texts = [gr.getDisplayValue()]; for (f = 0; f < fields.length; f++) { if (gr.isValidField(fields[f])) { texts.push(gr.getDisplayValue(fields[f])); } } } catch (e) { return { row: rows[r].id, table: tb, failed: str(e && e.message ? e.message : e) }; } named = neverKeyHit(m, texts); if (named !== null) { return { row: rows[r].id, table: tb, key: str(keys[i]).toLowerCase(), record: str(named) }; } } } } } return null; }",
  "function neverSay(h) { var listed = ' is on the never list (version ' + NEVER_LIST.version + '). No flag unlocks this. Nothing ran; tell the user.'; if (h.failed !== undefined) { return h.row + ': the script or a --file holds a sys_id, and reading which record of ' + h.table + ' it is failed (' + h.failed + '); a write by it may be of a control of the instance, which' + listed; } if (h.key !== undefined) { return h.row + ': the script or a --file holds ' + h.key + ', the sys_id of the ' + h.table + ' record \"' + h.record + '\", a record of a control of the instance: a write of it' + listed; } return h.row + ': ' + (h.op ? (h.op === 'delete' ? 'a ' : 'an ') + h.op + ' of ' + h.target : 'a write of the property ' + h.target) + listed; }",
];
const CHECK = [
  "function neverName(x) { return str(x).replace(/^\\s+|\\s+$/g, '').toLowerCase(); }",
  "function neverIn(list, n) { var i, p; for (i = 0; i < list.length; i++) { p = list[i]; if (p.charAt(p.length - 1) === '*' ? n.indexOf(p.substring(0, p.length - 1)) === 0 : n === p) { return true; } } return false; }",
  "function neverHas(list, n) { var i; for (i = 0; i < list.length; i++) { if (n.indexOf(list[i]) !== -1) { return true; } } return false; }",
  "function neverField(w, m) { var f = w.fields || [], i, n; if (!m.fields && !m.fieldsContaining) { return ''; } for (i = 0; i < f.length; i++) { n = neverName(f[i]); if ((m.fields && neverIn(m.fields, n)) || (m.fieldsContaining && neverHas(m.fieldsContaining, n))) { return '.' + n; } } return m.fieldNamedAtRunTime && w.fieldsUnknown === true ? '.<a field named at run time>' : null; }",
  "function neverPart(w, m) { var f = w.fields || [], i, n; for (i = 0; i < f.length; i++) { n = neverName(f[i]); if (neverHas(m.fieldsContaining || [], n)) { return '.' + n; } } return null; }",
  "function neverOn(w, m, n) { var a = w.ancestors, i; if (m.fieldTypes) { return w.secretFields && w.secretFields.length ? '.' + neverName(w.secretFields[0]) : null; } if (!m.tables) { return null; } if (neverIn(m.tables, n)) { return m.except && neverIn(m.except, n) ? null : neverField(w, m); } if (!m.extensions && !m.knownExtensions) { return null; } if (!a) { return m.extensions ? neverPart(w, m) : null; } for (i = 0; i < a.length; i++) { if (neverIn(m.tables, neverName(a[i]))) { return neverField(w, m); } } return null; }",
  "function neverTable(w) { var n = neverName(w.table), ops = w.ops && w.ops.length ? w.ops : ['insert', 'update', 'delete'], rows = NEVER_LIST.rows, r, k, j, m, f; for (r = 0; r < rows.length; r++) { for (k = 0; k < rows[r].match.length; k++) { m = rows[r].match[k]; f = neverOn(w, m, n); if (f === null) { continue; } for (j = 0; j < ops.length; j++) { if (neverIn(m.ops, neverName(ops[j]))) { return { row: rows[r].id, target: n + f, op: neverName(ops[j]) }; } } } } return null; }",
  "function neverProperty(name) { var n = neverName(name), rows = NEVER_LIST.rows, r, k, m; for (r = 0; r < rows.length; r++) { for (k = 0; k < rows[r].match.length; k++) { m = rows[r].match[k]; if (m.properties && neverIn(m.properties, n)) { return { row: rows[r].id, target: n }; } } } return null; }",
  "function neverCheck(t) { var tables = (t && t.tables) || [], props = (t && t.properties) || [], hit = null, i; for (i = 0; i < tables.length && !hit; i++) { hit = neverTable(tables[i]); } for (i = 0; i < props.length && !hit; i++) { hit = neverProperty(props[i]); } return hit; }",
];

const REFUSE =
  "var neverHit = neverCheck(P.targets) || neverKeys(P.targets); if (neverHit) { refuse('never', '{\"message\":' + q(neverSay(neverHit)) + ',\"row\":' + q(neverHit.row) + ',\"target\":' + q(neverHit.key !== undefined ? neverHit.table + ' ' + neverHit.key : neverHit.failed !== undefined ? neverHit.table : neverHit.target) + (neverHit.op ? ',\"op\":' + q(neverHit.op) : '') + (neverHit.key !== undefined ? ',\"key\":' + q(neverHit.key) : '') + (neverHit.failed !== undefined ? ',\"failed\":' + q(neverHit.failed) : '') + ',\"version\":' + NEVER_LIST.version + '}'); }";

/**
 * The never slot (B-034): in a write-mode run only, an ES5 literal of the never list's table,
 * field and property rows with its version, and the `before()` check of the run's targets
 * (`P.targets`), in `before()` after the clock, production and policy checks and ahead of the
 * body's compile: a match ends with `P` `never`
 * before line 1. A read run carries none. The story
 * targets (B-917) and the engine's operations (B-916) join in their own items.
 */
export const slot: PreludeSlot = ({ write }) =>
  write
    ? {
        helpers: [
          `var NEVER_LIST = ${JSON.stringify(neverCopy())
            .replace(/\u2028/g, "\\u2028")
            .replace(/\u2029/g, "\\u2029")};`,
          `var NEVER_RECORD_FIELDS = ${JSON.stringify(neverRecordKeyFieldsCopy())};`,
          ...CHECK,
          ...RECORD_CHECK,
        ],
        first: [REFUSE],
      }
    : {};

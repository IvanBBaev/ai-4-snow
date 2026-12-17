import { neverRows, NEVER_LIST, type NeverList, type NeverRow } from "../never/index.js";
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
// A target without ops counts as every op (fail closed); a TableUtils drop's
// target has every op and a field the analysis could not name (FIX-154). A property is taken by
// the first matcher, in file order, that matches it, so `ai4snow.policy` is
// WRITE-POLICY-PROPERTY. The record matchers (FIX-154), like B-259's calls, preferences and class
// words, are copied but not read here: a target names its table, not its records.
const CHECK = [
  "function neverName(x) { return str(x).replace(/^\\s+|\\s+$/g, '').toLowerCase(); }",
  "function neverIn(list, n) { var i, p; for (i = 0; i < list.length; i++) { p = list[i]; if (p.charAt(p.length - 1) === '*' ? n.indexOf(p.substring(0, p.length - 1)) === 0 : n === p) { return true; } } return false; }",
  "function neverHas(list, n) { var i; for (i = 0; i < list.length; i++) { if (n.indexOf(list[i]) !== -1) { return true; } } return false; }",
  "function neverField(w, m) { var f = w.fields || [], i, n; if (!m.fields && !m.fieldsContaining) { return ''; } for (i = 0; i < f.length; i++) { n = neverName(f[i]); if ((m.fields && neverIn(m.fields, n)) || (m.fieldsContaining && neverHas(m.fieldsContaining, n))) { return '.' + n; } } return m.fieldNamedAtRunTime && w.fieldsUnknown === true ? '.<a field named at run time>' : null; }",
  "function neverPart(w, m) { var f = w.fields || [], i, n; for (i = 0; i < f.length; i++) { n = neverName(f[i]); if (neverHas(m.fieldsContaining || [], n)) { return '.' + n; } } return null; }",
  "function neverOn(w, m, n) { var a = w.ancestors, i; if (!m.tables) { return null; } if (neverIn(m.tables, n)) { return m.except && neverIn(m.except, n) ? null : neverField(w, m); } if (!m.extensions) { return null; } if (!a) { return neverPart(w, m); } for (i = 0; i < a.length; i++) { if (neverIn(m.tables, neverName(a[i]))) { return neverField(w, m); } } return null; }",
  "function neverTable(w) { var n = neverName(w.table), ops = w.ops && w.ops.length ? w.ops : ['insert', 'update', 'delete'], rows = NEVER_LIST.rows, r, k, j, m, f; for (r = 0; r < rows.length; r++) { for (k = 0; k < rows[r].match.length; k++) { m = rows[r].match[k]; f = neverOn(w, m, n); if (f === null) { continue; } for (j = 0; j < ops.length; j++) { if (neverIn(m.ops, neverName(ops[j]))) { return { row: rows[r].id, target: n + f, op: neverName(ops[j]) }; } } } } return null; }",
  "function neverProperty(name) { var n = neverName(name), rows = NEVER_LIST.rows, r, k, m; for (r = 0; r < rows.length; r++) { for (k = 0; k < rows[r].match.length; k++) { m = rows[r].match[k]; if (m.properties && neverIn(m.properties, n)) { return { row: rows[r].id, target: n }; } } } return null; }",
  "function neverCheck(t) { var tables = (t && t.tables) || [], props = (t && t.properties) || [], hit = null, i; for (i = 0; i < tables.length && !hit; i++) { hit = neverTable(tables[i]); } for (i = 0; i < props.length && !hit; i++) { hit = neverProperty(props[i]); } return hit; }",
];

const REFUSE =
  "var neverHit = neverCheck(P.targets); if (neverHit) { refuse('never', '{\"message\":' + q(neverHit.row + ': ' + (neverHit.op ? (neverHit.op === 'delete' ? 'a ' : 'an ') + neverHit.op + ' of ' + neverHit.target : 'a write of the property ' + neverHit.target) + \" is on the never list (version \" + NEVER_LIST.version + '). No flag unlocks this. Nothing ran; tell the user.') + ',\"row\":' + q(neverHit.row) + ',\"target\":' + q(neverHit.target) + (neverHit.op ? ',\"op\":' + q(neverHit.op) : '') + ',\"version\":' + NEVER_LIST.version + '}'); }";

/**
 * The never slot (B-034): in a write-mode run only, an ES5 literal of the never list's table,
 * field and property rows with its version, and the `before()` check of the run's targets
 * (`P.targets`), first in `before()`, ahead of the body's compile: a match ends with `P` `never`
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
          ...CHECK,
        ],
        first: [REFUSE],
      }
    : {};

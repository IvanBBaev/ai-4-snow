import type { PreludeSlot } from "./types.js";

// The run-time table guard (B-036; OD-53 I4-Q13), built OFF: no CLI path sets `tableGuard`. A
// later commit switches it on once B-261 has measured at most 1 % false blocks.
//
// On, and in write mode only, the agent's script is compiled a second time inside a function whose
// parameters shadow GlideRecord, GlideRecordSecure and GlideQuery: each takes the table's name,
// throws when one of the never list's table rows matches it (the copy and the comparison are the
// never slot's, B-034), and passes every other call on to the platform's class. It stops a table
// named at run time, which the analyzer cannot see. It cannot tell a read from a write, so a write
// run may not read those tables either, and the script may catch the error and go on.
//
// It is a second line, not a boundary. These bypass it, as SECURITY.md says: `global.GlideRecord`,
// script includes and `Packages.*`, code of `new Function` and of the evaluators, `gr.constructor`, GlideAggregate
// and the GlideMultiple* globals, the wrapper's `A4S.table`, a record reached without naming its
// table (`getRefRecord()`), and String methods the script replaced.
//
// Every string is ES5 on one line. The name is read once and passed on as that string, so an object
// cannot give the check one name and the platform another. The prototype is the platform's own, so
// `instanceof` and methods added to it work; the static members are copied.
const GUARD = [
  "function guardTable(t) { var n = neverName(t), rows = NEVER_LIST.rows, r, k; for (r = 0; r < rows.length; r++) { for (k = 0; k < rows[r].match.length; k++) { if (rows[r].match[k].tables && neverIn(rows[r].match[k].tables, n)) { throw new Error(rows[r].id + ': a write run may not open ' + n + ': its table is on the never list (version ' + NEVER_LIST.version + '). No flag unlocks this. A run without writes can read it.'); } } } }",
  "function guardName(t) { if (t === null || t === undefined) { return t; } t = str(t); guardTable(t); return t; }",
  "function guardStatics(C, W) { var names = [], i, k; try { if (typeof Object.getOwnPropertyNames === 'function') { names = Object.getOwnPropertyNames(C); } else { for (k in C) { names.push(k); } } } catch (e) {} for (i = 0; i < names.length; i++) { k = names[i]; if (k !== 'prototype' && k !== 'length' && k !== 'name' && k !== 'arguments' && k !== 'caller') { try { W[k] = C[k]; } catch (e) {} } } }",
  "function guardClass(C) { if (C === undefined || C === null) { return C; } function W(t, a, b) { var n = arguments.length; if (!n) { return new C(); } t = guardName(t); return n === 1 ? new C(t) : n === 2 ? new C(t, a) : new C(t, a, b); } guardStatics(C, W); try { W.prototype = C.prototype; } catch (e) {} if (has(C, 'parse')) { W.parse = function (t, query) { return C.parse(guardName(t), query); }; } return W; }",
];

const COMPILE =
  "BODY = COMPILER('(function (GlideRecord, GlideRecordSecure, GlideQuery) { return function (A4S) {' + P.body + '\\n}; })')(guardClass(typeof GlideRecord === 'undefined' ? undefined : GlideRecord), guardClass(typeof GlideRecordSecure === 'undefined' ? undefined : GlideRecordSecure), guardClass(typeof GlideQuery === 'undefined' ? undefined : GlideQuery));";

/** The table-guard slot (B-036): nothing unless the switch is on in a write-mode run. */
export const slot: PreludeSlot = ({ write, tableGuard }) => (write && tableGuard ? { helpers: GUARD, before: [COMPILE] } : {});

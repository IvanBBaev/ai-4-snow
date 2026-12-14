// target: es5 global
// The parse model: `^^` is an escaped caret, so a trailing `^` does not end a script that text
// after it may continue; `@` ends a script only in the value of an @ operator; nothing may follow
// the call, not even `;`; javascript: is found as Java's case-insensitive comparison may read it.
var x_kg = new GlideRecord('x_kg_table');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=javascript:gs.getUserID()^' + A4S.params.x_kg);
var q = 'x_kg_field=javascript:gs.getUserID()^';
q += '^kgfix()';
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(q);
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_dateBETWEENjavascript:gs.getUserID();@[kgfix()]');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=javascript:gs.getUserID()@[kgfix()]');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addQuery('x_kg_date', 'javascript:gs.daysAgoStart(7)@javascript:gs.daysAgoEnd(0)');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=java\u017fcript:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=javascr\u0131pt:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=JAVASCR\u0130PT:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=java script:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=javascript\u0000:kgfix()');
x_kg.query();

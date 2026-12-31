// target: es5 global
// The exemptions of the query that the count belongs to, and no other's (FIX-027).
var late = new GlideRecord('incident');
late.query();
late.setLimit(10);
// expect: PERF-GETROWCOUNT@+1
var n = late.getRowCount();
var either = new GlideRecord('incident');
either.addQuery('sys_id', A4S.params.id).addOrCondition('active', true);
either.query();
// expect: PERF-GETROWCOUNT@+1
n += either.getRowCount();
// A filter the analyzer cannot read says nothing of the rows.
var unread = new GlideRecord('incident');
unread.addEncodedQuery(A4S.params.query);
unread.query();
// expect: PERF-GETROWCOUNT@+1
n += unread.getRowCount();
// A get() before the query reads one row; the query does not.
var again = new GlideRecord('incident');
again.get(A4S.params.id);
again.initialize();
again.query();
// expect: PERF-GETROWCOUNT@+1
return n + again.getRowCount();

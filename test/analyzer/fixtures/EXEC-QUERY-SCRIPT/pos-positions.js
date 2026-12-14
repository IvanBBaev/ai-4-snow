// target: es5 global
var gr = new GlideRecord('x_acme_ticket');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addQuery('sys_id', 'javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addQuery('sys_id', 'IN', 'javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addQuery('active=true^sys_id=javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addQuery('active', true).addOrCondition('sys_id', 'javascript:x_acme_purge()');
gr.query();
var one = new GlideRecord('x_acme_ticket');
// expect: EXEC-QUERY-SCRIPT@+1
one.get('sys_id', 'javascript:x_acme_purge()');
var ga = new GlideAggregate('x_acme_ticket');
// expect: EXEC-QUERY-SCRIPT@+1
ga.addEncodedQuery('sys_id=javascript:x_acme_purge()');
ga.addAggregate('COUNT');
ga.query();
// expect: EXEC-QUERY-SCRIPT@+1
var count = A4S.count('x_acme_ticket', 'sys_id=javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
var rows = new GlideQuery('x_acme_ticket').where('sys_id', 'javascript:x_acme_purge()').select('number');
// expect: EXEC-QUERY-SCRIPT@+1
var parsed = GlideQuery.parse('x_acme_ticket', 'sys_id=javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
var matches = GlideFilter.checkRecord(gr, 'sys_id=javascript:x_acme_purge()');
return [count, rows, parsed, matches];

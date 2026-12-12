// target: es5 global
var audit = new GlideRecord('sys_audit');
audit.addQuery('documentkey', A4S.params.id);
audit.setLimit(50);
// expect: PERF-HUGE-TABLE@+1
audit.query();
var ga = new GlideAggregate('syslog_transaction');
ga.addAggregate('COUNT');
ga.groupBy('url');
// expect: PERF-HUGE-TABLE@+1
ga.query();
var errors = new GlideRecord('syslog');
errors.addEncodedQuery('level=2^ORDERBYDESCsys_created_on');
errors.setLimit(20);
// expect: PERF-HUGE-TABLE@+1
errors.query();
// expect: PERF-HUGE-TABLE@+1
var queued = new GlideQuery('ecc_queue').where('state', 'ready').limit(10).select('name');
// A4S.count(table, query) is a GlideAggregate COUNT with the query as its encoded query.
// expect: PERF-HUGE-TABLE@+1
var audits = A4S.count('sys_audit');
// expect: PERF-HUGE-TABLE@+1
var failures = A4S.count('syslog', 'messageLIKEerror^level=2');
// expect: PERF-HUGE-TABLE@+1
var changes = A4S.count('sys_audit', 'tablename=incident');
// An empty encoded query is no condition at all.
// expect: PERF-HUGE-TABLE@+1
var all = A4S.count('syslog', '');
var events = new GlideRecord('sysevent');
events.addEncodedQuery('');
events.setLimit(10);
// expect: PERF-HUGE-TABLE@+1
events.query();
return [audit.next(), ga.next(), errors.next(), queued, audits, failures, changes, all, events.next()];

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
return [audit.next(), ga.next(), errors.next(), queued];

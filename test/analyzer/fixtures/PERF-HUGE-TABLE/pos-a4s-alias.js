// target: es5 global
// FIX-089: a record of A4S.table through an alias of A4S is on its table.
var api = A4S;
var log = api.table('syslog');
log.addQuery('level', 2);
// expect: PERF-HUGE-TABLE@+1
log.query();
var wrapper = api;
var audit = wrapper.table('sys_audit');
// expect: PERF-HUGE-TABLE@+1
audit.query();
// expect: PERF-HUGE-TABLE@+1
return [log.hasNext(), audit.hasNext(), wrapper.count('sys_email')];

// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var log = new GlideRecord('SysLog_Transaction');
log.addQuery('url', 'x');
log.setLimit(10);
// expect: PERF-HUGE-TABLE@+1
log.query();
// expect: PERF-HUGE-TABLE@+1
var n = A4S.count('SYS_AUDIT');
// The start of a name is enough where every table with that start is huge (FIX-124).
var rotated = new GlideRecord(' SysLog_' + gs.getProperty('x_kg.suffix'));
// expect: PERF-HUGE-TABLE@+1
rotated.query();
return [log.next(), n, rotated.next()];

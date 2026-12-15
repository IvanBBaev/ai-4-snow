// target: es5 global
// expect-none
var api = A4S;
var log = api.table('syslog');
log.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
log.query();
var own = { table: function () { return { query: function () {} }; } };
own.table('syslog').query();
return log.hasNext();

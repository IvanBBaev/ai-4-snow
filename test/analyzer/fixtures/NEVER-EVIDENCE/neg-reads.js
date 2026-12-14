// target: es5 global
// expect-none
var audit = new GlideRecord('sys_audit');
audit.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
audit.addQuery('tablename', 'incident');
audit.setLimit(10);
audit.query();
var n = 0;
while (audit.next()) n++;
var log = new GlideAggregate('syslog');
log.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
log.addAggregate('COUNT');
log.query();
var rows = log.next() ? Number(log.getAggregate('COUNT')) : 0;
var history = new GlideRecord('sys_script_execution_history');
history.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
history.setLimit(5);
history.query();
gs.info('audit rows: ' + n);
gs.log('syslog rows: ' + rows, 'x_acme');

// target: es5 global
// expect-none
var q = new GlideRecord('ecc_queue');
q.addQuery('sys_created_on', '>', gs.hoursAgoStart(1));
q.addQuery('state', 'ready');
q.setLimit(20);
q.query();
var n = 0;
while (q.next()) n++;
var log = new GlideRecord('x_acme_ecc_queue_log');
log.initialize();
log.insert();

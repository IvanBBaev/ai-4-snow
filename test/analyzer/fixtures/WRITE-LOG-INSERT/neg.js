// target: es5 global
// expect-none
gs.info('x');
gs.warn('x');
gs.error('x');
var log = new GlideRecord('syslog');
log.setLimit(10);
log.query();
while (log.next()) gs.info(log.getValue('message'));
var row = new GlideRecord('x_acme_syslog');
row.initialize();
row.insert();
var mail = new GlideRecord('sys_email_log');
mail.initialize();
mail.insert();

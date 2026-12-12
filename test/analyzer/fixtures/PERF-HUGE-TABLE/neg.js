// target: es5 global
// expect-none
var audit = new GlideRecord('sys_audit');
audit.addQuery('tablename', 'incident');
audit.addQuery('documentkey', A4S.params.id);
audit.query();
var ga = new GlideAggregate('syslog_transaction');
ga.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
ga.addAggregate('COUNT');
ga.groupBy('url');
ga.query();
var errors = new GlideRecord('syslog');
errors.addEncodedQuery('level=2^sys_created_on>=javascript:gs.hoursAgoStart(1)');
errors.query();
var mail = new GlideRecord('sys_email');
mail.get(A4S.params.id);
var events = new GlideRecord('sysevent');
events.addEncodedQuery('sys_created_onRELATIVEGT@hour@ago@1^name=' + A4S.params.name);
events.query();
var queued = new GlideQuery('ecc_queue').where('sys_created_on', '>', gs.hoursAgoStart(1)).select('name');
var user = new GlideRecord('sys_user');
user.addQuery('active', true);
user.setLimit(1);
user.query();
var recent = A4S.count('syslog', 'level=2^sys_created_on>=javascript:gs.hoursAgoStart(1)');
var history = A4S.count('sys_audit', 'tablename=incident^documentkey=' + A4S.params.id);
var users = A4S.count('sys_user', 'active=true');
return [audit.next(), ga.next(), errors.next(), mail.getValue('subject'), events.next(), queued, user.next(), recent, history, users];

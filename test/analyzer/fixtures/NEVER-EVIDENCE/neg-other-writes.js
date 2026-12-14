// target: es5 global
// expect-none
var xml = new GlideRecord('sys_update_xml');
xml.initialize();
xml.insert();
var log = new GlideRecord('syslog');
log.initialize();
log.setValue('message', 'x');
log.insert();
var mail = new GlideRecord('sys_email_log');
mail.initialize();
mail.insert();
var near = new GlideRecord('x_acme_sys_audit');
near.addQuery('active', false);
near.deleteMultiple();
var incident = new GlideRecord('incident');
incident.get('abc');
incident.update();

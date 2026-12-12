// target: es5 global
// expect-none
gs.eventQueue('x_acme.record.closed', current);
var sent = new GlideRecord('sys_email');
sent.addQuery('type', 'sent');
sent.query();

// target: es2021 global
// expect-none
// FIX-006: a window added on the record through an optional chain still runs before the query.
var logs = new GlideRecord('syslog');
logs?.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
logs.query();
var events = new GlideRecord('sysevent');
events.addQuery?.('sys_created_on', '>=', gs.hoursAgoStart(1));
events.query();
var queue = new GlideRecord('ecc_queue');
queue?.addQuery('sys_created_on>=javascript:gs.hoursAgoStart(1)');
queue.query();
return [logs.next(), events.next(), queue.next()];

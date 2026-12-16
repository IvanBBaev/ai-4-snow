// target: es5 global
// expect-none
// FIX-128: the reads of pos-bounds.js, each with a lower bound on sys_created_on in every
// alternative: a slice of older rows, as a cleanup reads them, and OR-ed lower bounds.
var bounded1 = new GlideRecord('syslog');
bounded1.addQuery('sys_created_on', '>=', gs.daysAgoStart(2));
bounded1.addQuery('sys_created_on', '<', gs.hoursAgoStart(1));
bounded1.query();
var bounded2 = new GlideRecord('syslog');
bounded2.addQuery('sys_created_on', '<=', gs.hoursAgoStart(1));
bounded2.addQuery('sys_created_on', '>', gs.daysAgoStart(2));
bounded2.query();
var before = new GlideRecord('syslog');
before.addQuery('sys_created_on', 'RELATIVELT', '@day@ago@30');
before.addQuery('sys_created_on', 'RELATIVEGT', '@day@ago@31');
before.query();
var upTo = new GlideRecord('sysevent');
upTo.addEncodedQuery('sys_created_onRELATIVEGE@day@ago@31^sys_created_onRELATIVELE@day@ago@30');
upTo.query();
var same = new GlideRecord('syslog');
same.addEncodedQuery('sys_created_onRELATIVEEE@day@ago@1^sys_created_on>=2026-01-01');
same.query();
var union = new GlideRecord('syslog');
union.addEncodedQuery('sys_created_on>=2026-02-01^ORsys_created_onBETWEEN2026-01-01@2026-01-02');
union.query();
var either = new GlideRecord('ecc_queue');
either.addQuery('sys_created_on', '>=', gs.daysAgoStart(1)).addOrCondition('sys_created_on', 'ON', 'Today@2026-01-01 00:00:00@2026-01-01 23:59:59');
either.query();
var kept = new GlideRecord('sys_email');
var keptWindow = kept.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
keptWindow.addOrCondition('sys_created_on', 'IN', '2026-01-01 00:00:00,2026-01-02 00:00:00');
kept.query();
// OR-ed alternatives without a lower bound, beside one that holds for every row.
var anded = new GlideRecord('syslog');
anded.addEncodedQuery('sys_created_on<2025-01-01^ORlevel=2^sys_created_on>=2024-01-01');
anded.query();
var groups = new GlideRecord('syslog');
groups.addEncodedQuery('sys_created_on>=2026-01-01^NQsys_created_on<2025-01-01^sys_created_on=2024-06-01');
groups.query();
var old = new GlideQuery('syslog').where('sys_created_on', '<', gs.daysAgoStart(30)).where('sys_created_on', '>=', gs.daysAgoStart(31)).limit(10).select('message');
var anyLevel = new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1)).orWhere('sys_created_on', 'RELATIVEGE', '@day@ago@2').limit(10).select('message');
var parsed = GlideQuery.parse('sysevent', 'sys_created_on<=2026-01-01^sys_created_on>2025-12-01').limit(10).select('name');
var stale = A4S.count('syslog', 'sys_created_onRELATIVELT@day@ago@30^sys_created_onRELATIVEGE@day@ago@31');
return [bounded1.next(), bounded2.next(), before.next(), upTo.next(), same.next(), union.next(), either.next(), kept.next(), anded.next(), groups.next(), old, anyLevel, parsed, stale];

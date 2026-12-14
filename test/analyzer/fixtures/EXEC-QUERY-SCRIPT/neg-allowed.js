// target: es5 global
// expect-none
// One call of an allow-listed read-only helper with literal arguments passes, in every position.
var gr = new GlideRecord('x_acme_ticket');
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)');
gr.addEncodedQuery('sys_created_on>=javascript:gs.hoursAgoStart(1)^ORsys_updated_on>=JavaScript: gs.minutesAgo(-15) ');
gr.addEncodedQuery('active=true^NQassigned_to=javascript:gs.getUserID()^assignment_groupINjavascript:getMyGroups()');
gr.addEncodedQuery('sys_created_onBETWEENjavascript:gs.daysAgoStart(30)@javascript:gs.daysAgoEnd(0)');
gr.addEncodedQuery("sys_created_onBETWEENjavascript:gs.dateGenerate('2026-01-01','00:00:00')@javascript:gs.dateGenerate('2026-01-31','23:59:59')");
gr.addEncodedQuery('sys_created_onONToday@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()');
gr.addEncodedQuery('sys_created_on>=javascript:gs.beginningOfLast30Days()^short_description=a^^b');
gr.addEncodedQuery('sys_idINabc,javascript:gs.getUserID()');
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)^active=' + A4S.params.active);
gr.addQuery('assigned_to', 'javascript:gs.getUserID()');
gr.addQuery('sys_created_on', '>=', 'javascript:gs.hoursAgoStart(1)');
gr.query();
var recent = A4S.count('x_acme_ticket', 'sys_created_on>=javascript:gs.daysAgoStart(0)');
var mine = new GlideQuery('x_acme_ticket').where('assigned_to', 'javascript:gs.getUserID()').select('number');
var since = 'sys_created_on>=javascript:gs.monthsAgoStart(3)';
var ga = new GlideAggregate('x_acme_ticket');
ga.addEncodedQuery(since);
ga.addAggregate('COUNT');
ga.query();
return [gr.getRowCount(), recent, mine, ga.next() ? ga.getAggregate('COUNT') : 0];

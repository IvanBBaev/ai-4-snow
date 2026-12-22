// Reads that no PERF rule may block, on any profile (B-272; test/analyzer/perf-corpus.test.js).
// Each `// === <name>` line starts one script.
// === open incidents, first 50
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.addQuery('priority', 1);
gr.setLimit(50);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === one incident by number
var gr = new GlideRecord('incident');
gr.addQuery('number', 'INC0010001');
gr.setLimit(1);
gr.query();
return gr.next() ? gr.getUniqueValue() : null;
// === my group's tasks, newest first
var gr = new GlideRecord('task');
gr.addQuery('assignment_group', A4S.params.group);
gr.orderByDesc('sys_updated_on');
gr.setLimit(100);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === a sample of tasks in a state
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setLimit(20);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === the largest limit that bounds
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setLimit(10000);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === a page of tasks
var gr = new GlideRecord('task');
gr.addQuery('active', true);
gr.orderBy('number');
gr.setNoCount();
gr.chooseWindow(0, 5000);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === a page after a limit
var gr = new GlideRecord('sys_attachment');
gr.addQuery('table_name', 'incident');
gr.setLimit(20000);
gr.chooseWindow(100, 200);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === an unordered page
var gr = new GlideRecord('sys_journal_field');
gr.addQuery('element', 'comments');
gr.setNoCount();
gr.chooseWindow(0, 5000);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === the comments of a record
var gr = new GlideRecord('sys_journal_field');
gr.addQuery('element_id', A4S.params.id);
gr.addQuery('element', 'comments');
gr.orderBy('sys_created_on');
gr.setLimit(200);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === the attachments of a record
var gr = new GlideRecord('sys_attachment');
gr.addQuery('table_sys_id', A4S.params.id);
gr.setLimit(50);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PDF attachments of today
var gr = new GlideRecord('sys_attachment');
gr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
gr.addQuery('file_name', 'ENDSWITH', '.pdf');
gr.setLimit(50);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === the children of a CI
var gr = new GlideRecord('cmdb_rel_ci');
gr.addQuery('parent', A4S.params.ci);
gr.setLimit(200);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === either side of a CI relation
var gr = new GlideRecord('cmdb_rel_ci');
gr.addQuery('parent', A4S.params.ci).addOrCondition('child', A4S.params.ci);
gr.setLimit(200);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === a CI by name prefix
var gr = new GlideRecord('cmdb_ci');
gr.addQuery('name', 'STARTSWITH', 'web');
gr.setLimit(25);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === a server by serial number
var gr = new GlideRecord('cmdb_ci_server');
gr.addQuery('serial_number', A4S.params.serial);
gr.setLimit(5);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === tasks found by the text index
var gr = new GlideRecord('task');
gr.addQuery('123TEXTQUERY321', 'vpn');
gr.setLimit(20);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === tasks whose text matches, among the open ones
var gr = new GlideRecord('task');
gr.addQuery('active', true);
gr.addQuery('short_description', 'CONTAINS', 'vpn');
gr.setLimit(20);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === errors of the last hour
var gr = new GlideRecord('syslog');
gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr.addQuery('level', 2);
gr.setLimit(100);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === errors of the last hour that name a word
var gr = new GlideRecord('syslog');
gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
gr.addQuery('message', 'CONTAINS', 'timeout');
gr.setLimit(100);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === the audit of a record
var gr = new GlideRecord('sys_audit');
gr.addQuery('tablename', 'incident');
gr.addQuery('documentkey', A4S.params.id);
gr.setLimit(100);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === today's failed events
var gr = new GlideRecord('sysevent');
gr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
gr.addQuery('state', 'error');
gr.setLimit(100);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === today's outgoing mail
var gr = new GlideRecord('sys_email');
gr.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
gr.addQuery('type', 'send-failed');
gr.setLimit(100);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === today's ECC errors
var gr = new GlideRecord('ecc_queue');
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(0)^state=error');
gr.setLimit(100);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === the updates of an update set
var gr = new GlideRecord('sys_update_xml');
gr.addQuery('update_set', A4S.params.set);
gr.orderBy('name');
gr.setLimit(500);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === users of a department
var gr = new GlideRecord('sys_user');
gr.addQuery('department', A4S.params.department);
gr.setLimit(500);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === script includes that name a table
var gr = new GlideRecord('sys_script_include');
gr.addQuery('script', 'CONTAINS', 'incident');
gr.setLimit(50);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === open incidents by priority
var ga = new GlideAggregate('incident');
ga.addQuery('active', true);
ga.addAggregate('COUNT');
ga.groupBy('priority');
ga.query();
var out = [];
while (ga.next()) out.push(ga.getAggregate('COUNT'));
return out;
// === a week's errors by source
var ga = new GlideAggregate('syslog');
ga.addQuery('sys_created_on', '>=', gs.daysAgoStart(7));
ga.addQuery('level', 2);
ga.addAggregate('COUNT');
ga.groupBy('source');
ga.query();
var out = [];
while (ga.next()) out.push(ga.getAggregate('COUNT'));
return out;
// === comments of one record, counted
return A4S.count('sys_journal_field', 'element_id=' + 'abc' + '^element=comments');
// === today's attachments, counted
return A4S.count('sys_attachment', 'sys_created_on>=javascript:gs.daysAgoStart(0)');
// === GlideQuery: my open tasks
return new GlideQuery('task').where('assigned_to', gs.getUserID()).limit(20).select('number').toArray(20);
// === GlideQuery: a sample
return new GlideQuery('sys_attachment').where('content_type', 'application/pdf').limit(20).select('file_name').toArray(20);
// === GlideQuery: a count on a selective field
return new GlideQuery('task').where('active', true).count();
// === a small table, then a sample of tasks, in one variable
var out = { groups: [], tasks: [] };
var gr = new GlideRecord('sys_user_group');
gr.setLimit(500);
gr.query();
while (gr.next()) out.groups.push(gr.getValue('name'));
gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setLimit(20);
gr.query();
while (gr.next()) out.tasks.push(gr.getValue('number'));
return out;
// === one property, then a sample of tasks, in one variable
var gr = new GlideRecord('sys_properties');
gr.addQuery('name', 'instance_name');
gr.query();
var name = gr.next() ? gr.getValue('value') : '';
gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setLimit(20);
gr.query();
var n = [];
while (gr.next()) n.push(gr.getValue('number'));
return [name, n];
// === a small table in one branch, a sample of tasks in the other
var gr;
var o = [];
if (A4S.params.groups) {
  gr = new GlideRecord('sys_user_group');
  gr.setLimit(500);
  gr.query();
} else {
  gr = new GlideRecord('task');
  gr.addQuery('state', 3);
  gr.setLimit(20);
  gr.query();
}
while (gr.next()) o.push(gr.getUniqueValue());
return o;

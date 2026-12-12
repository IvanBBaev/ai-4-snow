// target: es5 global
// expect-none
var journal = new GlideRecord('sys_journal_field');
journal.addQuery('element_id', A4S.params.id);
journal.setLimit(10);
journal.query();
var att = new GlideRecord('sys_attachment');
att.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
att.setLimit(10);
att.query();
var rel = new GlideRecord('cmdb_rel_ci');
rel.addQuery('parent', A4S.params.id).addOrCondition('child', A4S.params.id);
rel.setLimit(10);
rel.query();
var task = new GlideRecord('task');
task.get(A4S.params.id);
var small = new GlideRecord('sys_user_group');
small.addQuery('active', true);
small.setLimit(10);
small.query();
var first = new GlideRecord('sys_attachment');
first.addQuery('file_name', 'ENDSWITH', '.pdf');
first.setLimit(10);
first.query();
var open = A4S.count('task', 'active=true^priority=1');
var today = A4S.count('sys_attachment', 'table_name=incident^sys_created_on>=javascript:gs.daysAgoStart(0)');
return [journal.next(), att.next(), rel.next(), task.getValue('number'), small.next(), first.next(), open, today];

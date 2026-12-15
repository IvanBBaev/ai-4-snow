// target: es2021 global
// expect-none
// FIX-006: a window added before the query, on its path, still limits it.
var logs = new GlideRecord('syslog');
logs.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
logs.query();
logs = new GlideRecord('incident');
logs.addQuery('active', true);
logs.query();
var recent = new GlideRecord('syslog');
if (A4S.params.recent) {
  recent.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  recent.query();
}
var both = new GlideRecord('sysevent');
both.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
both.query();
both = new GlideRecord('sysevent');
both.addQuery('sys_created_on', '>=', gs.hoursAgoStart(2));
both.query();
switch (A4S.params.mode) {
  case 'errors':
    var errors = new GlideRecord('syslog');
    errors.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
    errors.query();
    break;
}
for (var turn = 0; turn < 3; turn++) {
  var each = new GlideRecord('ecc_queue');
  each.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  each.query();
}
var first = new GlideQuery('sysevent').where('sys_created_on', '>', gs.hoursAgoStart(1)).getBy({ name: 'x' });
// A helper that reuses the variable and is called only after the query has not run yet.
var reused = new GlideRecord('syslog');
reused.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
reused.query();
function other() {
  reused = new GlideRecord('incident');
  reused.addQuery('active', true);
  reused.query();
}
other();
var concatenated = new GlideRecord('syslog');
concatenated.addEncodedQuery('level=2^sys_created_on>' + A4S.params.since);
concatenated.query();
var audit = new GlideRecord('sys_audit');
audit.get('sys_id', A4S.params.id);
var mail = new GlideRecord('sys_email');
mail.get(A4S.params.id);
['incident', 'problem'].forEach(function (table) {
  var rows = new GlideRecord(table);
  rows.setLimit(5);
  rows.query();
});
function scan(table) {
  var gr = new GlideRecord(table);
  gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  gr.query();
  return gr.next();
}
scan('syslog');
var parsed = GlideQuery.parse('sysevent', 'sys_created_on>javascript:gs.hoursAgoStart(1)').select('name');
return [errors, each, first, logs.next(), recent.next(), both.next(), concatenated.next(), audit.getValue('tablename'), mail.getValue('subject'), parsed];

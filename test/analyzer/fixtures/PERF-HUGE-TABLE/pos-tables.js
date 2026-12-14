// target: es2021 global
// FIX-006: every literal table a constructor argument can take is checked (RETRO-7ba8d03, finding 4).
// The elements of an array literal, in a callback and by index.
['incident', 'syslog'].forEach(function (table) {
  var rows = new GlideRecord(table);
  rows.setLimit(5);
  // expect: PERF-HUGE-TABLE@+1
  rows.query();
});
var tables = ['sysevent'];
for (var i = 0; i < tables.length; i++) {
  var each = new GlideRecord(tables[i]);
  // expect: PERF-HUGE-TABLE@+1
  each.query();
}
for (const name of ['ecc_queue']) {
  const row = new GlideRecord(name);
  // expect: PERF-HUGE-TABLE@+1
  row.query();
}
// A named callback, reduce's element and a parameter's default value.
function scanEach(table) {
  var named = new GlideRecord(table);
  // expect: PERF-HUGE-TABLE@+1
  named.query();
}
['sys_email'].forEach(scanEach);
var counted = ['syslog'].reduce(function (n, table) {
  // expect: PERF-HUGE-TABLE@+1
  return n + A4S.count(table);
}, 0);
function byDefault(table = 'sysevent') {
  var gr = new GlideRecord(table);
  // expect: PERF-HUGE-TABLE@+1
  gr.query();
  return gr.next();
}
byDefault();
// A helper's literal call arguments.
function scan(table) {
  var gr = new GlideRecord(table);
  // expect: PERF-HUGE-TABLE@+1
  gr.query();
  return gr.next();
}
scan('sys_email');
// Each definition of a GlideQuery variable.
var gq = new GlideQuery('incident');
gq = new GlideQuery('syslog');
// expect: PERF-HUGE-TABLE@+1
var messages = gq.where('level', 2).select('message');
// GlideQuery.parse(table, query).
// expect: PERF-HUGE-TABLE@+1
var parsed = GlideQuery.parse('sysevent', 'state=ready').select('name');
// get(field, value) on another field than sys_id is a condition with a limit of 1.
var one = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
one.get('source', 'x');
// A4S.count of a table a helper receives.
function count(table) {
  // expect: PERF-HUGE-TABLE@+1
  return A4S.count(table, 'level=2');
}
// getBy({field: value}) is conditions with a limit of 1.
// expect: PERF-HUGE-TABLE@+1
var first = new GlideQuery('syslog').getBy({ source: 'x' });
return [messages, parsed, one.getValue('message'), count('syslog'), counted, first];

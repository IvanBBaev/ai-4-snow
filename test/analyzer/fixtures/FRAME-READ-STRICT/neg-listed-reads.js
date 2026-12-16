// options: frame
// expect-none
// Every kind of API on FRAME-READ-STRICT's list, with literal queries: nothing is refused.
var LIMIT = 50;
var TABLE = 'x_acme_task';
function rowOf(record) {
  return { number: record.getValue('number'), state: record.getDisplayValue('state'), owner: record.assigned_to.getDisplayValue() };
}
var rows = [];
var gr = new GlideRecord(TABLE);
gr.addQuery('active', true);
gr.addQuery('priority', '<=', 2);
gr.addQuery('short_description', 'CONTAINS', 'disk').addOrCondition('description', 'CONTAINS', 'disk');
gr.addNotNullQuery('assigned_to');
gr.addEncodedQuery('stateIN1,2,3^ORDERBYDESCsys_updated_on');
gr.orderBy('number');
gr.setLimit(LIMIT);
gr.query();
while (gr.next()) {
  rows.push({ row: rowOf(gr), empty: gr.assigned_to.nil() || gr.number.toString() === '' });
}
var secure = new GlideRecordSecure('x_acme_task');
var found = secure.get('62826bf03710200044e0bfc8bcbe5df1') ? secure.getUniqueValue() : null;
var ga = new GlideAggregate('x_acme_task');
ga.addAggregate('COUNT');
ga.groupBy('state');
ga.query();
var byState = {};
while (ga.next()) byState[ga.getValue('state')] = Number(ga.getAggregate('COUNT'));
var now = new GlideDateTime();
var weekAgo = new GlideDateTime();
weekAgo.addDaysUTC(-7);
var days = Math.floor((now.getNumericValue() - weekAgo.getNumericValue()) / 86400000);
var keys = Object.keys(byState)
  .filter(function (key) {
    return Boolean(key);
  })
  .sort(function (a, b) {
    return a < b ? -1 : 1;
  });
var has = byState.hasOwnProperty('1');
var max = Math.max(1, 2, 3);
var parsed = JSON.parse(JSON.stringify({ names: keys }));
var wanted = (A4S.params.fields || 'number').split(',');
var stamp = new Date().getTime();
var label = typeof wanted === 'string' ? 'one' : wanted instanceof Array ? 'many' : String(wanted);
var sameTable = A4S.table('x_acme_task');
sameTable.addEncodedQuery('');
sameTable.setLimit(1);
sameTable.query();
return {
  rows: rows,
  found: found,
  byState: byState,
  days: days,
  has: has,
  max: max,
  parsed: parsed.names.length,
  open: A4S.count('x_acme_task', 'active=true'),
  wanted: wanted,
  stamp: stamp > 0,
  label: label,
  first: sameTable.hasNext(),
  name: gs.getProperty('instance_name', ''),
  args: (function () {
    return arguments.length;
  })(1, 2),
  ok: /^[a-z]+$/.test('abc'),
  limit: parseInt('10', 10),
  undef: undefined === null,
};

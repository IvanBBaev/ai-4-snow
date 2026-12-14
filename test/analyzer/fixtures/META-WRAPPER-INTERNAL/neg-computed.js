// target: es5 global
// expect-none
// FIX-041: a computed index on an array or a record by a loop variable, a number, the for-in key
// of the same object, a name that folds to a string, and a value the analyzer types (in a script
// that cannot forge the type; a member named like what a type rests on, written on a literal of
// the script's own, forges nothing) read no scope member.
var gr = new GlideRecord('incident');
gr.setLimit(10);
gr.query();
var fields = ['number', 'short_description'];
var rows = [];
while (gr.next()) {
  var row = {};
  for (var i = 0; i < fields.length; i++) {
    row[fields[i]] = gr[fields[i]].toString();
  }
  rows.push(row);
}
var counts = {};
var ga = new GlideAggregate('incident');
ga.addAggregate('COUNT');
ga.groupBy('priority');
ga.query();
while (ga.next()) {
  var priority = ga.getValue('priority');
  counts[priority] = (counts[priority] || 0) + Number(ga.getAggregate('COUNT'));
}
function sum(list) {
  var total = 0;
  for (var j = 0; j < list.length; j++) total += list[j];
  var step = 1;
  step *= 2;
  return total + list[list.length - 1] + list[j - step] + arguments[0][0] + arguments[step - 2][j % 2];
}
function copy(source) {
  var out = {};
  for (var k in source) out[k] = source[k];
  return out;
}
function last() {
  var all = [];
  for (var n = 0; n < arguments.length; n++) all.push(arguments[n]);
  return all[all.length - 1];
}
var params = {};
for (var p in A4S.params) params[p] = A4S.params[p];
var length = 'length';
var size = sum[length] + last.name.length;
var first = new GlideRecord('incident');
first.setLimit(1);
first.query();
var value = first.next() ? first[fields[1]].getDisplayValue() : '';
var summary = { kind: 'rows' };
summary.table = 'incident';
summary.prototype = null;
return [rows, counts, sum([1, 2, 3]), copy(params), last(1, 2), size, value, summary];

// options: frame
// expect-none
// The script's own values: ECMAScript's methods called on its literals and on its functions'
// arguments, listed statics called directly, changes to its own arrays (members of its own literals
// too), fresh results, and its own functions under members a built-in calls.
var rows = [];
var more = ['a', 'b'];
var byId = {};
var rels = { parents: [], children: [] };
function rowOf(record) {
  return { number: record.getValue('number'), state: record.getDisplayValue('state') };
}
function list() {
  var out = [];
  for (var i = 0; i < arguments.length; i++) out.push(arguments[i]);
  return out;
}
var gr = new GlideRecord('x_acme_task');
gr.addQuery('active', true);
gr.setLimit(10);
gr.query();
while (gr.next()) {
  rows.push(rowOf(gr));
  byId[gr.getUniqueValue()] = rowOf(gr);
  rels.children.push(gr.getValue('number'));
}
for (var m = 0; m < more.length; m++) rows.push(more[m]);
var has = byId.hasOwnProperty('x');
var top = Math.max(rows.length, 1);
var sorted = Object.keys(byId).sort();
var firstThree = sorted.slice(0, 3);
byId.first = firstThree.slice(0, 1);
var copy = Object.create(null);
var child = Object.create(rels);
var joined = [].concat(more, list(1, 2));
joined.reverse();
var out = {
  toJSON: function () {
    return { rows: rows.length, sorted: sorted, has: has, top: top, joined: joined.length };
  },
};
var lazy = { get toJSON() { return { rows: rows.length }; } };
var box = {};
box.valueOf = function () {
  return 1;
};
return JSON.stringify([out, lazy, copy, box, child.parents.length, rels]);

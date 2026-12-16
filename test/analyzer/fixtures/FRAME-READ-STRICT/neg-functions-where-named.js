// options: frame
// expect-none
// Functions the script did not write, used where they are named: called, tested, read through
// typeof; the script's own functions, called through .call too, given to a built-in that calls them,
// and its own methods under ECMAScript's names, on its own object or handed to a helper; members
// named like methods that hold the script's own data; data a reviver returns, tested by its type; a
// write by a key the analyzer cannot tell that holds data or the script's own value; and record
// reads kept by key or by index.
var gr = new GlideRecord('x_acme_task');
gr.addQuery('active', true);
gr.setLimit(5);
gr.query();
var byId = {};
var numbers = [];
var copies = [];
function numberOf(record) {
  return record.getDisplayValue && record.getDisplayValue('number');
}
while (gr.next()) {
  byId[gr.getUniqueValue()] = numberOf(gr);
  numbers.push(gr.getValue('number'));
}
for (var i = 0; i < numbers.length; i++) {
  copies[i] = numbers[i];
}
var tools = {
  join: function (value) {
    return String(value).toUpperCase();
  },
};
function apply(target, value) {
  return target.join(value);
}
var stats = { keys: Object.keys(byId), values: numbers };
function twice(value) {
  return value * 2;
}
var revived = JSON.parse('{"a":"1"}', function (key, value) {
  return key === 'a' ? Number(value) : value;
});
var box = {};
box[A4S.params.kgfix_key] = { a: 1 };
var canCount = typeof A4S.count === 'function' && !!gs.getProperty;
if (gr.getValue) {
  canCount = canCount && numbers.length > 0;
}
return {
  ids: stats.keys,
  values: stats.values,
  upper: tools.join('a'),
  helped: apply(tools, 'b'),
  abs: [-1, 2].map(function (n) {
    return Math.abs(n);
  }),
  present: numbers.filter(function (n) {
    return Boolean(n);
  }).length,
  copies: copies.length,
  order: A4S.params.sort || 'number',
  ok: canCount,
  doubled: twice.call(null, 2),
  revived: typeof revived.a === 'number',
  boxed: box.hasOwnProperty('a'),
};

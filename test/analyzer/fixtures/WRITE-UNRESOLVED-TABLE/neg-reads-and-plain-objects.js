// target: es5 global
// expect-none
var gr = new GlideRecord(A4S.params.t);
gr.setLimit(5);
gr.query();
var rows = [];
while (gr.next()) rows.push(gr.getUniqueValue());
var n = A4S.count(A4S.params.t, 'active=false');
var opts = JSON.parse(A4S.params.options);
if (opts.update) gs.info('update requested');
var flag = opts.insert;
var store = { insert: function (x) { rows.push(x); } };
store.insert(n);

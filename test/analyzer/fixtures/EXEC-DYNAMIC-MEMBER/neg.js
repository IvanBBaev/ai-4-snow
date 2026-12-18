// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.get(id);
var fields = ['short_description', 'state'];
for (var i = 0; i < fields.length; i++) {
  var value = gr[fields[i]];
  gs.info(gr[fields[i]].getDisplayValue());
}
var ops = { add: function (a, b) { return a + b; } };
var sum = ops[op](1, 2);
var max = Math[fn](1, 2);
var opts = JSON.parse(body);
if (opts.update) gs.info('update requested');
var doUpdate = opts.update;
function helper(x) { return x; }
helper.call(this, gr);
var args = Array.prototype.slice.call(arguments);
[1].forEach(function (x) { gs.info(x); }, gr);
[1].forEach(handler, ops);

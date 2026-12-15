// target: es2021 global
// expect-none
// Methods run without their call that write nothing: the language's own, the script's own, a read.
var helper = { update: function (row) { return row; }, insert: [] };
var update = helper.update;
var list = helper.insert;
list.push(update.call(helper, 1), update(2), Reflect.apply(helper.update, helper, [3]));
var gr = new GlideRecord('incident');
gr.get('abc');
return [Array.prototype.slice.call(list), Reflect.apply(Math.max, null, list), gr.getValue.call(gr, 'number')];

// target: es5 global
// expect-none
var list = [];
list.deleteMultiple = function () {};
list.deleteMultiple();
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.query();

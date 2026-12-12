// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.setLimit(1);
gr.query();
if (gr.next()) gs.info(gr.getValue('number'));

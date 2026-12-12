// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.setLimit(5000);
gr.query();
var paged = new GlideRecord('incident');
paged.setLimit(50000);
paged.chooseWindow(0, 1000);
paged.query();
return [gr.hasNext(), paged.hasNext()];

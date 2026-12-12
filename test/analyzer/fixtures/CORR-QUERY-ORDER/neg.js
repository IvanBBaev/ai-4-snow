// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.setLimit(5);
gr.query();
var first = gr.next() ? gr.getValue('number') : null;
gr.initialize();
gr.addQuery('active', false);
gr.query();
return first;

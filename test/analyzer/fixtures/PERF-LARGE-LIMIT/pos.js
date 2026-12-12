// target: es5 global
var gr = new GlideRecord('incident');
// expect: PERF-LARGE-LIMIT@+1
gr.setLimit(50000);
gr.query();
return gr.hasNext();

// target: es5 global
var gr = new GlideRecord('incident');
gr.setLimit(1);
gr.query();
// expect: CORR-NO-OUTPUT@+1
var found = gr.next();

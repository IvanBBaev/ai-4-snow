// target: es5 global
var gr = new GlideRecord('incident');
gr.get(id);
gr.state = 2;
// expect: WRITE-NO-ROLLBACK@+1
gr.update();
gr.update();

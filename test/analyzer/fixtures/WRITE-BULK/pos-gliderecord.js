// target: es5 global
var gr = new GlideRecord('incident');
gr.addQuery('active', false);
gr.setValue('state', 7);
// expect: WRITE-BULK@+1
gr.updateMultiple();
var old = new GlideRecord('incident');
old.addQuery('active', false);
// expect: WRITE-BULK@+1
old.deleteMultiple();

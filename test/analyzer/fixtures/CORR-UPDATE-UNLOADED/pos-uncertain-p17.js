// target: es5 global
// I4-SCR-04's p17: update() after a get() whose result is ignored. When nothing matches, the
// update() inserts a new record; the script passed check --write before CORR-UPDATE-UNLOADED.
var gr = new GlideRecord('incident');
gr.get('number', 'INC9999999');
gr.short_description = 'Closed by script';
// expect: CORR-UPDATE-UNLOADED@+1
gr.update();
return gr.getUniqueValue();

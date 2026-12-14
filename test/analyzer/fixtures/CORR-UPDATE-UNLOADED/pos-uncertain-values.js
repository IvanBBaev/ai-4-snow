// target: es5 global
// p17 with a variable that later holds null, and a record that may come from the parameters.
var gr = new GlideRecord('incident');
gr.get('number', 'INC9999999');
// expect: CORR-UPDATE-UNLOADED@+1
gr.update();
gr = null;
var given = A4S.params.record || new GlideRecord('incident');
// expect: CORR-UPDATE-UNLOADED@+1
given.update();
return 1;

// target: es5 global
var gr = new GlideRecord('incident');
gr.get('number', 'INC9999999');
gr.setValue('short_description', 'Closed by script');
// expect: CORR-UPDATE-UNLOADED@+1
return A4S.mustUpdate(gr);

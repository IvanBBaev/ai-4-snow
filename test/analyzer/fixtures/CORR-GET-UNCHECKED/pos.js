// target: es5 global
var gr = new GlideRecord('incident');
// expect: CORR-GET-UNCHECKED@+1
gr.get('number', 'INC0010001');
return gr.getValue('short_description');

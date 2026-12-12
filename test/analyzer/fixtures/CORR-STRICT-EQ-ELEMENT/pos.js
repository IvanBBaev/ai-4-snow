// target: es5 global
var gr = new GlideRecord('incident');
gr.get('number', 'INC0010001');
// expect: CORR-STRICT-EQ-ELEMENT@+1
if (gr.state === '7') gs.info('closed');
// expect: CORR-STRICT-EQ-ELEMENT@+1
return gr.active !== true;

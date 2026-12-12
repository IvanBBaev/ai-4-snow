// target: es5 global
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.query();
// expect: CORR-QUERY-ORDER@+1
gr.setLimit(5);
// expect: CORR-QUERY-ORDER@+1
gr.orderByDesc('sys_created_on');
return gr.next() ? gr.getValue('number') : null;

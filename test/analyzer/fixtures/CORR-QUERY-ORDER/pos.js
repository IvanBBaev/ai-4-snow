// target: es5 global
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.query();
// expect: CORR-QUERY-ORDER@+1
gr.setLimit(5);
// expect: CORR-QUERY-ORDER@+1
gr.orderByDesc('sys_created_on');
var ga = new GlideAggregate('incident');
ga.addAggregate('COUNT');
ga.query();
// expect: CORR-QUERY-ORDER@+1
ga.setGroup(false);
var count = ga.next() ? Number(ga.getAggregate('COUNT')) : 0;
return gr.next() ? gr.getValue('number') : count;

// target: es5 global
var ga = new GlideAggregate('incident');
ga.addAggregate('COUNT');
ga.groupBy('priority');
ga.query();
var out = {};
while (ga.next()) {
  // expect: CORR-AGG-NO-AGGREGATE@+1
  out[ga.getValue('priority')] = ga.getAggregate('COUNT', 'priority') + ga.getAggregate('COUNT');
}
// expect: CORR-AGG-NO-AGGREGATE@+1
return ga.getAggregate('MAX', 'sys_updated_on') || out;

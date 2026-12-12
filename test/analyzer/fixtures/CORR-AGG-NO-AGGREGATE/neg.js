// target: es5 global
// expect-none
var ga = new GlideAggregate('incident');
ga.addAggregate('count');
ga.addAggregate('MAX', 'sys_updated_on');
ga.query();
var n = ga.next() ? ga.getAggregate('COUNT') + ga.getAggregate('MAX', 'sys_updated_on') : 0;
var dyn = new GlideAggregate('problem');
dyn.addAggregate(A4S.params.kind, 'priority');
dyn.query();
return [n, dyn.next() && dyn.getAggregate('SUM', 'priority')];

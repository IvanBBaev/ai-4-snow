// target: es5 global
// expect-none
var ga = new GlideAggregate('incident');
ga.addQuery('active', true);
ga.addAggregate('COUNT');
ga.query();
var open = ga.next() ? Number(ga.getAggregate('COUNT')) : 0;
var groups = new GlideAggregate('incident');
groups.groupBy('priority');
groups.query();
var list = [];
list.getRowCount = function () { return 0; };
return open + groups.getRowCount() + list.getRowCount();

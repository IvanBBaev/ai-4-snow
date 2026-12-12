// How many open incidents are there per priority?
var counts = {};
var ga = new GlideAggregate('incident');
ga.addQuery('active', true);
ga.addAggregate('COUNT');
ga.groupBy('priority');
ga.query();
while (ga.next()) {
  counts[ga.getValue('priority')] = Number(ga.getAggregate('COUNT'));
}
return counts;

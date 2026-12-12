var ga = new GlideAggregate('incident');
ga.addQuery('active', true);
ga.addAggregate('COUNT');
ga.query();
return ga.next() ? Number(ga.getAggregate('COUNT')) : 0;

// target: es5 global
// expect-none
// GlideAggregate, GlideQuery and the bulk writes are other rules'; current is a business rule's.
var ga = new GlideAggregate('incident');
ga.update();
new GlideQuery('incident').where('active', false).update({ state: 7 });
var bulk = new GlideRecord('incident');
bulk.addQuery('active', false);
bulk.setValue('state', 7);
bulk.updateMultiple();
bulk.deleteMultiple();
current.update();
return 1;

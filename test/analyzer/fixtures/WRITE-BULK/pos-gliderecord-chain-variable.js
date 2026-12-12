// target: es5 global
var q = new GlideQuery('incident');
var active = q.where('active', true);
// expect: WRITE-BULK@+1
active.updateMultiple({ state: 2 });
new GlideQuery('incident')
  .where('active', false)
  // expect: WRITE-BULK@+1
  .deleteMultiple();

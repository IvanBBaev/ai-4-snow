// target: es5 global
new GlideQuery('incident')
  .disableWorkflow()
  // expect: WRITE-UNFILTERED-BULK@+1
  .deleteMultiple();
// GlideQuery is immutable: the where() result is dropped.
var q = new GlideQuery('incident');
q.where('active', false);
// expect: WRITE-UNFILTERED-BULK@+1
q.updateMultiple({ state: 7 });

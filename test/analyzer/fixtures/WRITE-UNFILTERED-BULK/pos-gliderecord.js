// target: es5 global
var gr = new GlideRecord('incident');
// expect: WRITE-UNFILTERED-BULK@+1
gr.deleteMultiple();
var all = new GlideRecord('incident');
all.setValue('state', 7);
// expect: WRITE-UNFILTERED-BULK@+1
all.updateMultiple();
// expect: WRITE-UNFILTERED-BULK@+1
new GlideRecord('problem').deleteMultiple();
function wipe(rec) {
  // expect: WRITE-UNFILTERED-BULK@+1
  rec.deleteMultiple();
}

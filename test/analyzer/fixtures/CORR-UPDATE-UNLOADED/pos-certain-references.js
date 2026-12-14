// target: es5 global
// Reading, testing or printing the record, or writing a field, hands it to no code that could load it.
var gr = new GlideRecord('incident');
gs.info('saving ' + gr);
if (gr) {
  var field = A4S.params.field;
  gr[field] = 'x';
  // expect: CORR-UPDATE-UNLOADED@+1
  (0, gr).update();
}
var copy = new GlideRecord('incident');
var label = typeof copy + String(!copy) + `${copy}`;
// expect: CORR-UPDATE-UNLOADED@+1
copy.update();
return label;

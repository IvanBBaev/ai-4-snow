// target: es5 global
// The record's table is not in sight: returned by a function, behind a reference, in an array, given to a callback.
function find(id) {
  var r = new GlideRecord('x_acme_request');
  r.get(id);
  return r;
}
var found = find(A4S.params.id);
// expect: WRITE-UNRESOLVED-TABLE@+1
found.update();
var parent = new GlideRecord('x_acme_request');
if (parent.get(A4S.params.id)) {
  var ref = parent.parent.getRefRecord();
  // expect: WRITE-UNRESOLVED-TABLE@+1
  if (ref.isValidRecord()) ref.update();
}
var list = [parent];
// expect: WRITE-UNRESOLVED-TABLE@+1
list[0].update();
list.forEach(function (r) {
  // expect: WRITE-UNRESOLVED-TABLE@+1
  r.deleteRecord();
});

// target: es5 global
// One call gives a record whose table is not known; the other helper is also handed out as a value.
function close(r) {
  // expect: WRITE-UNRESOLVED-TABLE@+1
  r.update();
}
var gr = new GlideRecord('x_acme_request');
if (gr.get(A4S.params.id)) close(gr);
close(new GlideRecord(A4S.params.t));
function remove(r) {
  // expect: WRITE-UNRESOLVED-TABLE@+1
  r.deleteRecord();
}
remove(gr);
A4S.params.run(remove);

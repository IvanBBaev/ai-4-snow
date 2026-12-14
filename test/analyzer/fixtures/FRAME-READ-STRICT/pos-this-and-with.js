// options: frame
// this may be the global object; with hides which object a name belongs to.
// expect: FRAME-READ-STRICT@+1
var self = this;
var gr = new GlideRecord('x_acme_task');
gr.setLimit(1);
// expect: FRAME-READ-STRICT@+1
with (gr) {
  // expect: FRAME-READ-STRICT@+1
  query();
}
return self === null;

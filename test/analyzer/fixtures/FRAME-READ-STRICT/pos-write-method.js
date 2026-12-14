// options: frame
// A write method of a record: only the change set writes in a frame. Also after query(), and in a
// helper that gets the record as an argument.
var gr = new GlideRecord('x_acme_task');
if (gr.get('62826bf03710200044e0bfc8bcbe5df1')) {
  // expect: FRAME-READ-STRICT@+1
  gr.deleteRecord();
}
var other = new GlideRecord('x_acme_task');
other.addQuery('active', false);
other.query();
while (other.next()) {
  // expect: FRAME-READ-STRICT@+1
  other.setValue('state', 7);
}
function close(record) {
  // expect: FRAME-READ-STRICT@+1
  record.update();
}
close(other);
return 1;

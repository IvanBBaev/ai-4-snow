// FIX-155: on a record the script writes, a condition that negates nothing is not known to narrow
// the write where the analyzer cannot read its field, or cannot tell its record's table: the
// platform ignores a condition on a field the table does not have.
var a = new GlideRecord('incident');
// expect: KB-UNREAD-CONDITION@+1
a.addQuery(A4S.params.field, false);
a.deleteMultiple();
var fields = ['active'];
var b = new GlideRecord('incident');
// expect: KB-UNREAD-CONDITION@+1
b.addQuery(fields[0], false);
b.query();
while (b.next()) b.deleteRecord();
var c = new GlideRecord(A4S.params.table);
// expect: KB-UNREAD-CONDITION@+1
c.addQuery('active', false);
c.deleteMultiple();
var d = new GlideMultipleDelete('incident');
// expect: KB-UNREAD-CONDITION@+1
d.addQuery(String('active'), false);
d.execute();
// FIX-198: on a write of one row, in a condition that compares no value, and in a query run with one
// on a record handed to a function.
var e = new GlideRecord('incident');
// expect: KB-UNREAD-CONDITION@+1
e.addQuery(A4S.params.field, false);
e.query();
if (e.next()) e.deleteRecord();
var f = new GlideRecord('incident');
// expect: KB-UNREAD-CONDITION@+1
f.addNullQuery(A4S.params.field);
f.deleteMultiple();
function wipe(gr) {
  // expect: KB-UNREAD-CONDITION@+1
  gr.query('active', false);
  while (gr.next()) gr.deleteRecord();
}
wipe(new GlideRecord('incident'));

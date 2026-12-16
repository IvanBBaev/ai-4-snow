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

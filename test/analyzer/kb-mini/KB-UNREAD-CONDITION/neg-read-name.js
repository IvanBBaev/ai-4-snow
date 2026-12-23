// expect-none
// FIX-155, FIX-198: a condition's field the analyzer cannot read on a query that is only read, and the
// fields it reads on a written record, of one row too.
var fields = ['active'];
var a = new GlideRecord('incident');
a.addQuery(A4S.params.field, false);
a.addQuery(fields[0], true);
a.setLimit(5);
a.query();
var count = a.getRowCount();
var b = new GlideRecord('incident');
b.addQuery(fields[0], false);
b.addNullQuery('assigned_to');
b.query();
if (b.next()) b.deleteRecord();
var c = new GlideRecord('incident');
c.addQuery('active', false).addOrCondition('state', 7);
c.addEncodedQuery('priority=1^ORpriority=2');
c.deleteMultiple();
return count;

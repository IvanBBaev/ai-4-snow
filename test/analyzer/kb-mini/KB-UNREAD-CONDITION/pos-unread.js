// FIX-120: on a query the script writes in bulk, a negated condition the analyzer cannot read is
// not known to narrow the write: its value, its operator, its field, the table of its record, an
// encoded query it cannot read as a whole, a condition method taken without a call.
var a = new GlideRecord('incident');
// expect: KB-UNREAD-CONDITION@+1
a.addQuery('assigned_to', '!=', A4S.params.user);
// expect: KB-UNREAD-CONDITION@+1
a.addQuery('caller_id', A4S.params.operator, '0123456789abcdef0123456789abcdef');
// expect: KB-UNREAD-CONDITION@+1
a.addQuery(A4S.params.field, 'NOT IN', 'x');
// expect: KB-UNREAD-CONDITION@+1
a.addQuery('active', true).addOrCondition('state', '!=', A4S.params.state);
a.deleteMultiple();
var b = new GlideRecord('incident');
// expect: KB-UNREAD-CONDITION@+1
b.addEncodedQuery(A4S.params.query);
// expect: KB-UNREAD-CONDITION@+1
b.addEncodedQuery('active=true^assigned_to!=' + A4S.params.user);
b.deleteMultiple();
var c = new GlideRecord(A4S.params.table);
// expect: KB-UNREAD-CONDITION@+1
c.addQuery('state', '!=', '7');
c.deleteMultiple();
var d = new GlideRecord('incident');
// expect: KB-UNREAD-CONDITION@+1
var add = d.addQuery;
add.call(d, 'state', '!=', '7');
d.deleteMultiple();
var e = new GlideRecord('incident');
// expect: KB-UNREAD-CONDITION@+1
e.addEncodedQuery('active=true^assigned_to=' + A4S.params.user);
e.deleteMultiple();

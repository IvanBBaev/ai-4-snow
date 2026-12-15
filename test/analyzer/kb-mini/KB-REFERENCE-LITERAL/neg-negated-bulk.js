// expect-none
// FIX-095: what a bulk write's negated condition may compare a reference with: a sys_id, a value
// the analyzer cannot read, an empty or a script value, text that may be part of a sys_id, a
// dot-walk to the display field. A text match, or a record's own sys_id, on a query that is only
// read keeps its verdict.
var a = new GlideRecord('incident');
a.addQuery('assigned_to', '!=', '0123456789abcdef0123456789abcdef');
a.deleteMultiple();
var b = new GlideRecord('incident');
b.addQuery('assigned_to', 'NOT IN', ['0123456789abcdef0123456789abcdef', '']);
b.addQuery('caller_id', '!=', A4S.params.caller);
b.updateMultiple();
var c = new GlideRecord('incident');
c.addQuery('assigned_to', 'NOT LIKE', 'abc');
c.addQuery('caller_id', 'DOES NOT CONTAIN', '5F');
c.addQuery('assigned_to.name', 'NOT LIKE', 'admin');
c.deleteMultiple();
new GlideQuery('incident').where('assigned_to', 'NOT IN', [gs.getUserID()]).deleteMultiple();
var d = new GlideRecord('incident');
d.addQuery('assigned_to', 'NOT LIKE', 'admin');
d.setLimit(10);
d.query();
var e = new GlideRecord('task');
e.addQuery('sys_id', 'NOT IN', 'kgfix_keep_a,kgfix_keep_b');
e.setLimit(10);
e.query();
return [d.getRowCount(), e.getRowCount(), new GlideQuery('incident').where('caller_id', 'DOES NOT CONTAIN', 'kgfix_name').select('number').toArray(5)];

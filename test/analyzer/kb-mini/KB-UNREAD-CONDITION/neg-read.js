// expect-none
// FIX-120: conditions the analyzer reads on a bulk write's query, and those it cannot read on a
// query that is only read: values in variables, a list nothing changes, join, a query built step by
// step or copied, an alternative, a value that does not negate.
var CLOSED = 7;
var keep = ['0123456789abcdef0123456789abcdef'];
var a = new GlideRecord('incident');
a.addQuery('state', '!=', CLOSED);
a.addQuery('assigned_to', 'NOT IN', keep.join(','));
a.addQuery('caller_id', 'NOT IN', keep);
a.addQuery('caller_id', A4S.params.caller);
a.addQuery('active', true).addOrCondition('state', '!=', '6');
a.deleteMultiple();
var query = 'active=true';
query += '^state!=7';
if (A4S.params.user) query += '^assigned_to=' + A4S.params.user;
var b = null;
b = new GlideRecord('incident');
b.addEncodedQuery(query);
b.deleteMultiple();
var source = new GlideRecord('incident');
source.addQuery('active', '!=', false);
var c = new GlideRecord('incident');
c.addEncodedQuery(source.getEncodedQuery());
c.deleteMultiple();
var d = new GlideRecord('incident');
d.addQuery('assigned_to', '!=', A4S.params.user);
d.addEncodedQuery(A4S.params.query);
d.setLimit(5);
d.query();
return d.getRowCount();

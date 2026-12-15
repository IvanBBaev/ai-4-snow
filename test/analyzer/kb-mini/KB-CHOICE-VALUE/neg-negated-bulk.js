// expect-none
// FIX-095: what a bulk write's negated condition may compare a choice field with: stored values,
// numbers, text a stored value contains (in any letter case), a list in a variable.
// A text match on a query that is only read keeps its verdict.
var a = new GlideRecord('incident');
a.addQuery('state', '!=', 7);
a.addQuery('category', 'NOT IN', ['software', 'hardware']);
a.deleteMultiple();
var b = new GlideRecord('incident');
b.addQuery('category', 'NOT LIKE', 'SOFT');
b.addQuery('category', 'DOES NOT CONTAIN', 'TWOR');
var states = ['6', 7];
b.addQuery('state', 'NOT IN', states);
b.updateMultiple();
new GlideQuery('incident').where('state', '!=', '6').deleteMultiple();
var c = new GlideRecord('incident');
c.addQuery('state', 'DOES NOT CONTAIN', 'Closed');
c.setLimit(10);
c.query();
return c.getRowCount();

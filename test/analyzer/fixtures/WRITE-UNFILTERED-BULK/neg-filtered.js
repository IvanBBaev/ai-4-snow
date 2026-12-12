// target: es5 global
// expect-none
var a = new GlideRecord('incident');
a.addQuery('active', false);
a.deleteMultiple();
var b = new GlideRecord('incident');
b.addEncodedQuery('active=false^priority=5');
b.updateMultiple();
var query = 'state=7';
var c = new GlideRecord('incident');
c.addEncodedQuery(query);
c.deleteMultiple();
var d = new GlideRecord('incident');
d.addActiveQuery();
d.updateMultiple();
var e = new GlideRecord('incident');
e.addNullQuery('assigned_to');
var copy = e;
copy.updateMultiple();
new GlideQuery('incident').where('active', false).deleteMultiple();
var mu = new GlideMultipleUpdate('incident');
mu.addQuery('active', false);
mu.execute();

// target: es5 global
// expect-none
var a = new GlideRecord('incident');
a.addQuery('active', true);
a.query();
while (a.next()) a.update();
var b = new GlideRecord('incident');
b.addQuery('active', true);
b.query();
while (b.next()) {
  if (b.getValue('state') === '7') continue;
  b.state = 7;
  b.update();
}
var c = new GlideRecord('incident');
c.addQuery('active', false);
for (c.query(); c.next(); ) {
  c.deleteRecord();
}
var d = new GlideRecord('incident');
d.addQuery('active', true);
d.query();
if (d.next()) {
  d.state = 2;
  d.update();
}
var ids = ['a', 'b'];
for (var i = 0; i < ids.length; i++) {
  var e = new GlideRecord('incident');
  if (!e.get(ids[i])) continue;
  e.state = 7;
  e.update();
}
return 1;

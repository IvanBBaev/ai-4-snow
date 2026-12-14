// target: es5 global
// An insert that runs only sometimes, a body that runs before a for loop's update clause, and
// unloads through (0, gr), gr || x and a method whose name the analyzer cannot read.
var a = new GlideRecord('incident');
var id;
id ||= a.insert();
// expect: CORR-UPDATE-UNLOADED@+1
a.update();
var b = new GlideRecord('incident');
// expect: CORR-UPDATE-UNLOADED@+1
for (b.query(); b.next(); b.update()) {
  b.initialize();
}
var c = new GlideRecord('incident');
if (c.get('abc')) {
  (0, c).initialize();
  // expect: CORR-UPDATE-UNLOADED@+1
  c.update();
}
var d = new GlideRecord('incident');
if (d.get('abc')) {
  (d || 0).get('zzz');
  // expect: CORR-UPDATE-UNLOADED@+1
  d.update();
}
var e = new GlideRecord('incident');
var method = A4S.params.method;
if (e.get('abc')) {
  e[method]();
  // expect: CORR-UPDATE-UNLOADED@+1
  e.update();
}
var f = new GlideRecord('incident');
var found = false;
for (var i = 0; i < 2; i++) {
  if (f.get('abc' + i)) found = true;
  // expect: CORR-UPDATE-UNLOADED@+1
  if (found) f.update();
}
return id;

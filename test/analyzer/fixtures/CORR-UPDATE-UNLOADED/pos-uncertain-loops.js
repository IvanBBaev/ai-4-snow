// target: es5 global
var a = new GlideRecord('incident');
a.query();
do {
  // expect: CORR-UPDATE-UNLOADED@+1
  a.update();
} while (a.next());
var b = new GlideRecord('incident');
b.query();
while (b.next()) {
  b.state = 2;
}
// expect: CORR-UPDATE-UNLOADED@+1
b.update();
var c = new GlideRecord('incident');
c.query();
c.next();
// expect: CORR-UPDATE-UNLOADED@+1
c.update();
var d = new GlideRecord('incident');
d.query();
while (d.next()) {
  d.get('number', d.getValue('parent'));
  // expect: CORR-UPDATE-UNLOADED@+1
  d.update();
}
var e = new GlideRecord('incident');
if (!e.get('abc')) return null;
for (var i = 0; i < 3; i++) {
  e.state = i;
  // expect: CORR-UPDATE-UNLOADED@+1
  e.update();
  e.initialize();
}
var f = new GlideRecord('incident');
f.query();
while (f.next()) {
  [1, 2].forEach(function (n) {
    f.priority = n;
    // expect: CORR-UPDATE-UNLOADED@+1
    f.update();
  });
}
return 1;

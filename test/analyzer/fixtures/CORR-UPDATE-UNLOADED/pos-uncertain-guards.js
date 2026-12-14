// target: es5 global
var a = new GlideRecord('incident');
if (a.get('abc')) {
  a.state = 2;
}
// expect: CORR-UPDATE-UNLOADED@+1
a.update();
var b = new GlideRecord('incident');
if (b.get('abc')) {
  gs.info('found');
} else {
  // expect: CORR-UPDATE-UNLOADED@+1
  b.update();
}
var c = new GlideRecord('incident');
if (!c.get('abc')) gs.error('not found');
// expect: CORR-UPDATE-UNLOADED@+1
c.update();
var d = new GlideRecord('incident');
if (d.get('abc')) {
  d.get('number', 'INC0000002');
  // expect: CORR-UPDATE-UNLOADED@+1
  d.update();
}
var e = new GlideRecord('incident');
if (!e.get('abc')) return null;
e.deleteRecord();
// expect: CORR-UPDATE-UNLOADED@+1
e.update();
var f = new GlideRecord('incident');
var found = f.get('abc');
f.get('def');
if (!found) return null;
// expect: CORR-UPDATE-UNLOADED@+1
f.update();
var g = new GlideRecord('incident');
// expect: CORR-UPDATE-UNLOADED@+1
g.get('abc') || g.update();
// A getUniqueValue() test is not read as a load: a newRecord() has an id too.
var h = new GlideRecord('incident');
h.get('abc');
// expect: CORR-UPDATE-UNLOADED@+1
if (h.getUniqueValue()) h.update();
return 1;

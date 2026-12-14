// target: es5 global
// expect-none
var a = new GlideRecord('incident');
if (a.get('abc')) a.update();
var b = new GlideRecord('incident');
if (!b.get('number', 'INC0000002')) {
  return 'not found';
}
b.state = 7;
b.update();
var c = new GlideRecord('incident');
if (!c.get('abc')) throw new Error('INC not found');
c.deleteRecord();
var d = new GlideRecord('incident');
if (d.get('abc')) {
  gs.info('found');
} else {
  return null;
}
d.update();
var e = new GlideRecord('incident');
var found = e.get('abc');
if (!found) return null;
e.update();
var f = new GlideRecord('incident');
f.get('abc') && f.update();
var g = new GlideRecord('incident');
var updated = g.get('abc') ? g.update() : null;
var h = new GlideRecord('incident');
!h.get('abc') || h.update();
var k = new GlideRecord('incident');
k.get('abc');
if (k.isValidRecord() && !k.isNewRecord()) k.update();
var m = new GlideRecord('incident');
if (m.get('abc') === false) return null;
m.update();
var n = new GlideRecord('incident');
switch (updated) {
  case 1:
    if (!n.get('abc')) break;
    n.update();
}
try {
  var t = new GlideRecord('incident');
  if (!t.get('abc')) return null;
  t.update();
} catch (err) {
  gs.error(String(err));
}
return 1;

// target: es5 global
// expect-none
var a = new GlideRecord('incident');
a.initialize();
a.short_description = 'x';
a.insert();
a.state = 2;
a.update();
var b = A4S.table('incident');
b.initialize();
A4S.mustInsert(b);
b.state = 2;
A4S.mustUpdate(b);
var c = new GlideRecord('incident');
c.initialize();
if (!c.insert()) return null;
c.update();
var d = new GlideRecord('incident');
if (!d.get('abc')) return null;
d.state = 2;
d.update();
d.state = 3;
d.update();
return 1;

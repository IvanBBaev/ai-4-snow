// target: es5 global
// FIX-048: each name is shown, or starts with a part that no listed name starts with.
// expect: WRITE-PROPERTY@+1
gs.setProperty('x_acme.' + A4S.params.area, 'x');
var p = new GlideRecord('sys_properties');
if (p.get('name', 'x_acme.flag')) {
  p.setValue('value', 'x');
  // expect: WRITE-PROPERTY@+1 WRITE-SECURITY-TABLE@+1
  p.update();
} else {
  p.initialize();
  p.name = 'x_acme.flag';
  p.value = 'x';
  // expect: WRITE-PROPERTY@+1 WRITE-SECURITY-TABLE@+1
  p.insert();
}

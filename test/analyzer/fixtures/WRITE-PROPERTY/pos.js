// target: es5 global
// expect: WRITE-PROPERTY@+1
gs.setProperty('x_acme.flag', 'true');
var p = new GlideRecord('sys_properties');
p.get('name', 'x_acme.flag');
p.value = 'false';
// expect: WRITE-PROPERTY@+1 WRITE-SECURITY-TABLE@+1
p.update();

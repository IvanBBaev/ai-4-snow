// target: es5 global
var p = new GlideRecord('sys_properties');
p.get('name', 'ai4snow.policy');
p.value = 'x';
// expect: WRITE-POLICY-PROPERTY@+1 WRITE-PROPERTY@+1 WRITE-SECURITY-TABLE@+1
p.update();

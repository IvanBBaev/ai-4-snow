// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var p = new GlideRecord('Sys_Properties');
p.get('name', 'x_acme.flag');
p.value = 'on';
// expect: WRITE-PROPERTY@+1 WRITE-SECURITY-TABLE@+1
p.update();

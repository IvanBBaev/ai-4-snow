// target: es5 global
var si = new GlideRecord('sys_script_include');
si.name = 'x_acme_util';
// expect: WRITE-UPDATESET@+1
si.insert();
// expect: WRITE-UPDATESET@+1
new GlideQuery('sys_properties').where('name', 'x_acme.flag').update({ value: 'true' });

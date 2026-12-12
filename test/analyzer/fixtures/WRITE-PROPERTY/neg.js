// target: es5 global
// expect-none
var flag = gs.getProperty('x_acme.flag', 'false');
var p = new GlideRecord('sys_properties');
p.addQuery('name', 'STARTSWITH', 'x_acme');
p.query();

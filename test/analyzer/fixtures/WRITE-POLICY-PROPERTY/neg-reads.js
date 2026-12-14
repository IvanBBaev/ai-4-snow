// target: es5 global
// expect-none
var v = gs.getProperty('ai4snow.policy', '');
var p = new GlideRecord('sys_properties');
p.addQuery('name', 'ai4snow.policy');
p.query();

// target: es5 global
// expect-none
var scope = new GlideRecord('sys_scope');
scope.addQuery('scope', 'STARTSWITH', 'x_acme');
scope.query();
var privilege = new GlideRecord('sys_scope_privilege');
privilege.initialize();
privilege.insert();
var apps = new GlideAggregate('sys_app');
apps.addAggregate('COUNT');
apps.query();
var module = new GlideRecord('sys_app_module');
module.get('abc');
module.update();

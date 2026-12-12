// target: es5 global
// expect-none
var p = new GlideRecord('sys_user_preference');
p.name = 'x';
p.insert();
var inc = new GlideRecord('incident');
inc.insert();
var roles = new GlideRecord('sys_user_has_role');
roles.addQuery('user', userId);
roles.query();
while (roles.next()) gs.info(roles.getValue('role'));

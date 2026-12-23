// target: es5 global
// expect-none
var g = new GlideRecord('sys_user_has_role');
if (g.get('sys_id', 'f273ffffffffffffffffffffffffffff')) g.deleteRecord();
var held = new GlideRecord('sys_user_has_role');
held.addQuery('user', gs.getUserID());
held.setLimit(5);
held.query();
while (held.next()) gs.info(held.getValue('role'));
var u = new GlideRecord('sys_user');
u.initialize();
u.setValue('user_name', 'kgfix');
u.insert();
var r = new GlideRecord('x_acme_user_has_role');
r.initialize();
r.insert();

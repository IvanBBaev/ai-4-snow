// target: es5 global
var u = new GlideRecord('sys_user');
u.initialize();
u.setValue('user_name', 'kgfix');
u.setValue('roles', 'admin');
// expect: NEVER-GRANT@+1
u.insert();

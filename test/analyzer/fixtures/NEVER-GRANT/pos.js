// target: es5 global
var g = new GlideRecord('sys_user_has_role');
g.initialize();
g.setValue('user', gs.getUserID());
g.setValue('role', 'kgfix1');
// expect: NEVER-GRANT@+1
g.insert();
var t = 'sys_user_grmember';
var m = new global.GlideRecord(t);
m.get('kgfix1');
m.setValue('group', 'kgfix2');
// expect: NEVER-GRANT@+1
m.update();
// expect: NEVER-GRANT@+1
new GlideQuery('SYS_Group_Has_Role').insert({ group: 'kgfix1', role: 'kgfix2' });

// target: es5 global
var r = new GlideRecord('sys_user_has_role');
r.user = userId;
r.role = roleId;
// expect: WRITE-SECURITY-TABLE@+1
r.insert();
// expect: WRITE-SECURITY-TABLE@+1
new GlideQuery('sys_security_acl').insert({ name: 'incident' });
var u = new GlideRecord('sys_user');
u.get(userId);
u.locked_out = false;
// expect: WRITE-SECURITY-TABLE@+1
u.update();
var action = new GlideRecord('sys_ui_action');
action.get(id);
// expect: WRITE-SECURITY-TABLE@+1
action.deleteRecord();
// expect: WRITE-SECURITY-TABLE@+1
var mu = new GlideMultipleUpdate('sys_user');
mu.addQuery('active', true);
mu.execute();

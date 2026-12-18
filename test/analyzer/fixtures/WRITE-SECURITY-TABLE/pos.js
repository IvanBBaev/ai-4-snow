// target: es5 global
var r = new GlideRecord('sys_user_has_role');
// FIX-285 review round 3: a field set to a name the script does not declare (CORR-UNDEFINED-VAR) may put code the analyzer does not see on the record.
// expect: WRITE-SECURITY-TABLE@+1 WRITE-SECURITY-TABLE@+2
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
// A code table is WRITE-CODE, a named group (B-259), not the sys_* catch-all.
var action = new GlideRecord('sys_ui_action');
action.get(id);
// expect: WRITE-CODE@+1
action.deleteRecord();
// Another sys_* table stays X under the catch-all.
var section = new GlideRecord('sys_ui_section');
section.get(id);
// expect: WRITE-SECURITY-TABLE@+1
section.deleteRecord();
// expect: WRITE-SECURITY-TABLE@+1
var mu = new GlideMultipleUpdate('sys_user');
mu.addQuery('active', true);
mu.execute();

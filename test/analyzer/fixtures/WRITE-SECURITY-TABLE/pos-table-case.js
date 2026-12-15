// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var r = new GlideRecord('SYS_USER_HAS_ROLE');
r.user = userId;
r.role = roleId;
// expect: WRITE-SECURITY-TABLE@+1
r.insert();
// expect: WRITE-SECURITY-TABLE@+1
new GlideQuery('Sys_Security_Acl').insert({ name: 'incident' });
// expect: WRITE-SECURITY-TABLE@+1
var mu = new GlideMultipleUpdate(' sys_User ');
mu.addQuery('active', true);
mu.execute();
// An exception of the catalogue holds only for the name as it is spelled: it lifts the rule.
var p = new GlideRecord('SYS_USER_PREFERENCE');
p.get(prefId);
// expect: WRITE-SECURITY-TABLE@+1
p.deleteRecord();

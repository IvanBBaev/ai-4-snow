// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var r = new GlideRecord('SYS_USER_HAS_ROLE');
// FIX-285 review round 3: a field set to a name the script does not declare (CORR-UNDEFINED-VAR) may put code the analyzer does not see on the record.
// expect: WRITE-SECURITY-TABLE@+1 WRITE-SECURITY-TABLE@+2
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

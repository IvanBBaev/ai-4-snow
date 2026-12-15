// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var d = new GlideRecord('SYS_DICTIONARY');
d.name = 'incident';
// expect: WRITE-SCHEMA@+1 WRITE-SECURITY-TABLE@+1
d.insert();
var l = new GlideRecord('Sys_Db_Object');
l.get(id);
l.label = 'Case';
// expect: WRITE-SCHEMA@+1 WRITE-SECURITY-TABLE@+1
l.update();

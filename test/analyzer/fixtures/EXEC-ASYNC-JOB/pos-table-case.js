// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var t = new GlideRecord('SYS_TRIGGER');
// expect: EXEC-ASYNC-JOB@+1 WRITE-SECURITY-TABLE@+1
t.insert();
var j = new GlideRecord('SysAuto_Script');
// expect: EXEC-ASYNC-JOB@+1
j.insert();

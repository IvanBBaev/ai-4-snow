// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var e = new GlideRecord('Sys_Email');
// expect: SIDE-EMAIL@+1 WRITE-SECURITY-TABLE@+1
e.insert();

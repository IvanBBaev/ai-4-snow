// target: es5 global
// expect: WRITE-UPDATESET-ADD@+1
new GlideUpdateManager2().saveRecord(rec);
var um = new GlideUpdateManager2();
// expect: WRITE-UPDATESET-ADD@+1
um.saveRecord(rec);

// target: es5 global
var us = new GlideUpdateSet();
// expect: WRITE-UPDATESET@+1
us.set(updateSetId);
// expect: WRITE-UPDATESET@+1
us.create('x_acme_fix');
// expect: WRITE-UPDATESET@+1
new GlideUpdateManager2().saveRecord(rec);

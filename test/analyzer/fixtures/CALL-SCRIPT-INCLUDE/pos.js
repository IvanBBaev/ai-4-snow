// target: es5 global
// expect: CALL-SCRIPT-INCLUDE@+1
var cleanup = new x_acme_app.Cleanup();
// expect: CALL-SCRIPT-INCLUDE@+1
x_acme_app.Util.normalize(value);
// expect: CALL-SCRIPT-INCLUDE@+1
var util = new CleanupUtil();

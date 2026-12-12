// target: es5 global
// expect: WRITE-PREFERENCE@+1
gs.getUser().savePreference('rowcount', '50');
var u = gs.getUser();
// expect: WRITE-PREFERENCE@+1
u.setPreference('rowcount', '50');

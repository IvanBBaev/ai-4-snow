// target: es5 global
// expect: SEC-IMPERSONATE@+1
gs.getSession().impersonate(userId);
var session = gs.getSession();
// expect: SEC-IMPERSONATE@+1
session.loadUserByID(userId);
// expect: SEC-IMPERSONATE@+1
var imp = new GlideImpersonate();

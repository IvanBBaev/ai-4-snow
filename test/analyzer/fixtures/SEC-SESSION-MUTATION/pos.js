// target: es5 global
var s = gs.getSession();
// expect: SEC-SESSION-MUTATION@+1
s.putProperty('k', 'v');
// expect: SEC-SESSION-MUTATION@+1
gs.getSession().putClientData('k', 'v');
// expect: SEC-SESSION-MUTATION@+1
gs.getSession().clearClientData('k');
// expect: SEC-SESSION-MUTATION@+1
gs.getSession().setStrictQuery(false);
// expect: SEC-SESSION-MUTATION@+1
gs.getSession().setLanguage('de');

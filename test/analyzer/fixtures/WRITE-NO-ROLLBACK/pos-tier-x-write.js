// target: es5 global
// A tier-X write needs --rollback too.
// expect: WRITE-NO-ROLLBACK@+1
gs.setProperty('x_acme.flag', 'true');

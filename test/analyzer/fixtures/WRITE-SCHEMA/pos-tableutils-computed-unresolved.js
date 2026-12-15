// target: es5 global
// B-035: a method name the analyzer cannot resolve fails closed, as a tier-X member it cannot follow.
var u = new TableUtils('x_acme_tmp');
// expect: EXEC-DYNAMIC-MEMBER@+1
u[gs.getProperty('x_acme.method')]();

// target: es5 global
// expect: WRITE-PROPERTY@+2
var name = gs.getProperty('x_acme.n');
gs.setProperty(name, 'x');

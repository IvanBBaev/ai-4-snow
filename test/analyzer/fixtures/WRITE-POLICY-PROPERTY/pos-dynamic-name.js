// target: es5 global
// FIX-048: a name the analyzer cannot resolve may be the reserved property.
// expect: WRITE-POLICY-PROPERTY@+2 WRITE-PROPERTY@+2
var name = gs.getProperty('x_acme.n');
gs.setProperty(name, 'x');
// expect: WRITE-POLICY-PROPERTY@+1 WRITE-PROPERTY@+1
GlideProperties.set(['x_acme', 'flag'].join('.'), 'x');

// target: es5 global
var n = 0;
try {
  n = Number(gs.getProperty('x_acme.limit'));
// expect: CORR-EMPTY-CATCH@+1
} catch (e) {}
return n;

// target: es5 scoped
// expect: CORR-GS-PRINT-SCOPED@+1
gs.print('hello');
// expect: CORR-GS-PRINT-SCOPED@+1
gs.log('x', 'source');
// expect: CORR-GS-PRINT-SCOPED@+1
var f = new Packages.java.io.File('x');
return f;

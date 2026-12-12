// target: es5 global
// expect: EXEC-DYNAMIC@+1
eval(code);
// expect: EXEC-DYNAMIC@+1
var f = new Function('a', 'return a');
// expect: EXEC-DYNAMIC@+1
GlideEvaluator.evaluateString(code);
// expect: EXEC-DYNAMIC@+1
var ev = new GlideScopedEvaluator();
// expect: EXEC-DYNAMIC@+1
gs.include(libraryName);
// expect: EXEC-DYNAMIC@+1
setTimeout('run()', 10);
// expect: EXEC-DYNAMIC@+1
var g = (function () {}).constructor('return this')();

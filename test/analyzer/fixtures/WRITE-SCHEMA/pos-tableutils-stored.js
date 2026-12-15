// target: es5 global
// B-035: a drop of a value the analyzer cannot type, taken into a variable without a call, is a
// method taken without a call (tier X) once the variable is used: passed on, aliased, handed to a
// callback. A run of it the analyzer follows from the variable is the drop too (FIX-106).
function kgfixPassOn(tu) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  var d = tu.drop;
  // expect: WRITE-SCHEMA@+1
  return Reflect.apply(d, tu, ['x_acme_tmp']);
}
kgfixPassOn(new TableUtils());
function kgfixAlias(tu) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  var d = tu.dropAndClean;
  var run = d;
  // expect: WRITE-SCHEMA@+1
  return run.call(tu, 'x_acme_tmp');
}
kgfixAlias(new TableUtils());
function kgfixCallback(tu) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  var d = tu.dropTableAndExtensions;
  ['x_acme_tmp'].forEach(d, tu);
}
kgfixCallback(new TableUtils());

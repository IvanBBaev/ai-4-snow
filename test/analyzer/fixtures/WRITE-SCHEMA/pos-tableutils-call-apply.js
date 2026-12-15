// target: es5 global
// B-035: a drop run through .call, .apply or Reflect.apply is judged as its call (FIX-106), with the
// table it is given, and is a method the analyzer cannot follow (tier X both).
var u = new TableUtils();
// expect: WRITE-SCHEMA@+1 EXEC-DYNAMIC-MEMBER@+1
u.drop.call(u, 'x_acme_tmp');
// expect: WRITE-SCHEMA@+1 EXEC-DYNAMIC-MEMBER@+1
TableUtils.prototype.dropAndClean.apply(u, ['x_acme_tmp']);
// expect: WRITE-SCHEMA@+1 EXEC-DYNAMIC-MEMBER@+1
Reflect.apply(u.dropTableAndExtensions, u, ['x_acme_tmp']);

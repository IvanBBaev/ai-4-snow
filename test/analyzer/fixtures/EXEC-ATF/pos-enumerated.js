// target: es2021 global
// Object's, Reflect's and JSON's functions that hand out the members of an sn_atf object (its class,
// its prototype, an instance, getPrototypeOf of one), as a rest element does: EXEC-ATF where they
// hand them out, and where such a function is used other than called at once. Object reached
// through a named global's constructor or a nested pattern is Object too.
var kgfixT = new sn_atf.TestHelper();
var kgfixOut = [];
// expect: EXEC-ATF@+1
kgfixOut.push(Object.values(kgfixT));
// expect: EXEC-ATF@+1
kgfixOut.push(Object.entries(sn_atf.TestHelper));
// expect: EXEC-ATF@+1
kgfixOut.push(Object.getOwnPropertyDescriptors(sn_atf.TestHelper.prototype));
// expect: EXEC-ATF@+1
kgfixOut.push(Object.values(Object.getPrototypeOf(kgfixT)));
// expect: EXEC-ATF@+1
kgfixOut.push(Reflect.get(kgfixT, 'runAll'));
// expect: EXEC-ATF@+1
kgfixOut.push(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(kgfixT), 'runAll'));
// expect: EXEC-ATF@+1
kgfixOut.push(Object.values.call(null, kgfixT));
// expect: EXEC-ATF@+1
var kgfixVals = Object.values;
// expect: EXEC-ATF@+1
kgfixOut.push(kgfixVals(kgfixT));
// expect: EXEC-ATF@+1
var { entries: kgfixEntries } = Object;
function kgfixEach(o) {
  // expect: EXEC-ATF@+1
  return Object.values(o);
}
kgfixOut.push(kgfixEach(kgfixT), kgfixEntries);
// expect: EXEC-ATF@+1
JSON.stringify(sn_atf.TestHelper.prototype, function (k, v) { return typeof v === 'function' ? v() : v; });
// expect: EXEC-ATF@+1
kgfixOut.push(Math.constructor.values(kgfixT));
// expect: EXEC-ATF@+1
kgfixOut.push(Object.prototype.constructor.entries(sn_atf.TestHelper.prototype));
// expect: EXEC-ATF@+1
kgfixOut.push(Reflect.constructor.getOwnPropertyDescriptor(Object.getPrototypeOf(kgfixT), 'runAll'));
// expect: EXEC-ATF@+1
var { Object: { values: kgfixNested } } = global;
gs.info(kgfixOut.length, kgfixNested);

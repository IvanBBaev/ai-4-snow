// target: es2021 global
// B-035: a drop taken by destructuring from a value the analyzer types is a method taken without a
// call (tier X) where the pattern takes it: by its name, renamed, with a default, by an assignment,
// into a member, under a key the analyzer reads or one it cannot, and by a rest element.
function kgfixWipe(t) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  const { drop } = new TableUtils(t);
  drop();
}
kgfixWipe('x_acme_tmp');
var u = new TableUtils();
// expect: EXEC-DYNAMIC-MEMBER@+1
var { dropAndClean: kgfixClean } = u;
kgfixClean('x_acme_tmp');
// expect: EXEC-DYNAMIC-MEMBER@+1
var { dropTableAndExtensions: kgfixAll = null } = new global.TableUtils('x_acme_tmp');
kgfixAll();
var kgfixDrop;
// expect: EXEC-DYNAMIC-MEMBER@+1
({ drop: kgfixDrop } = new TableUtils('x_acme_tmp'));
kgfixDrop();
var kgfixBox = {};
// expect: EXEC-DYNAMIC-MEMBER@+1
({ dropAndClean: kgfixBox.run } = u);
kgfixBox.run('x_acme_tmp');
// expect: EXEC-DYNAMIC-MEMBER@+1
var { ['dro' + 'p']: kgfixJoined } = new TableUtils('x_acme_tmp');
kgfixJoined();
function kgfixPick(k) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  var { [k]: kgfixAny } = new TableUtils('x_acme_tmp');
  return kgfixAny;
}
// FIX-285: Reflect.apply runs what it is given with the instance as its receiver.
// expect: EXEC-DYNAMIC-MEMBER@+1
Reflect.apply(kgfixPick('drop'), u, []);
// expect: EXEC-DYNAMIC-MEMBER@+1
var { ...kgfixCopy } = new TableUtils('x_acme_tmp');
// FIX-112: the values of what is no data, enumerated, are read by a name the analyzer cannot resolve.
// expect: EXEC-DYNAMIC-MEMBER@+1
Reflect.apply(Object.values(kgfixCopy)[0], kgfixCopy, []);

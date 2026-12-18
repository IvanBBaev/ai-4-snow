// target: es2021 global
// B-035: a drop taken by destructuring from a value the analyzer does not see (a parameter, its
// default, a loop head, a catch clause, a member or element of another pattern's value) is a method
// taken without a call (tier X) once its variable is used: called, passed on, stored or returned.
// Reflect.apply running it with an instance as its receiver runs a function the analyzer cannot type on a
// platform object, as call does (FIX-285).
// expect: EXEC-DYNAMIC-MEMBER@+1
function kgfixWipe({ dropAndClean }) {
  dropAndClean('x_acme_tmp');
}
kgfixWipe(new TableUtils());
// expect: EXEC-DYNAMIC-MEMBER@+1
function kgfixDefault({ drop } = new TableUtils('x_acme_tmp')) {
  drop();
}
kgfixDefault();
// expect: EXEC-DYNAMIC-MEMBER@+1
var kgfixArrow = ({ dropTableAndExtensions: kgfixAll }) => kgfixAll('x_acme_tmp');
kgfixArrow(new TableUtils());
// expect: EXEC-DYNAMIC-MEMBER@+1
for (var { drop: kgfixLoop } of [new TableUtils()]) kgfixLoop('x_acme_tmp');
try {
  throw new TableUtils();
  // expect: EXEC-DYNAMIC-MEMBER@+1
} catch ({ drop: kgfixCaught }) {
  kgfixCaught('x_acme_tmp');
}
var kgfixHolder = { tu: new TableUtils('x_acme_tmp') };
// expect: EXEC-DYNAMIC-MEMBER@+1
var { tu: { drop: kgfixNested } } = kgfixHolder;
kgfixNested();
// expect: EXEC-DYNAMIC-MEMBER@+1
var [{ dropAndClean: kgfixElement }] = [new TableUtils('x_acme_tmp')];
kgfixElement();
// expect: EXEC-DYNAMIC-MEMBER@+1 EXEC-DYNAMIC-MEMBER@+2
var { prototype: { drop: kgfixProto } } = TableUtils;
Reflect.apply(kgfixProto, new TableUtils(), ['x_acme_tmp']);
function kgfixPassOn(x, target) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  var { drop } = x;
  var run = drop;
  return Reflect.apply(run, target, ['x_acme_tmp']);
}
kgfixPassOn(new TableUtils(), new TableUtils());
function kgfixKey(x, k) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  var { [k]: kgfixAny } = x;
  return kgfixAny('x_acme_tmp');
}
kgfixKey(new TableUtils(), 'drop');

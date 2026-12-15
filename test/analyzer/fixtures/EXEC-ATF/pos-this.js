// target: es2021 global
// A function the analyzer cannot resolve, run or bound with an sn_atf object as this, may be any of
// that object's members, in the forms the analyzer sees (as B-035's functionMethod judges a platform
// object). A function the script defines is judged in its body, a built-in runs none of the members,
// and a member read by its name is judged by that name: those lines get no EXEC-ATF.
var kgfixT = new sn_atf.TestHelper();
function kgfixRun(kgfixFns) {
  kgfixFns.forEach(function (kgfixF) {
    // expect: EXEC-ATF@+1
    kgfixF.call(kgfixT);
    // expect: EXEC-ATF@+1
    Reflect.apply(kgfixF, kgfixT, []);
    // expect: EXEC-ATF@+1
    var kgfixBound = kgfixF.bind(sn_atf.TestHelper.prototype);
    kgfixBound();
  });
}
kgfixRun(gs.getProperty('x_acme.fns', '').split(','));
function kgfixShow() {
  return 1;
}
kgfixShow.call(kgfixT);
gs.info(Array.prototype.join.call([1, 2], ','), Object.prototype.toString.call(kgfixT), kgfixT.getResults.call(kgfixT));

// target: es5 global
// The namespace taken as a value, and a method of a value the analyzer cannot type in a script that names it.
// expect: EXEC-ATF@+1
kgfixHand(sn_atf);
function kgfixGo(executor) {
  // expect: EXEC-ATF@+1
  return executor.start();
}
kgfixGo(sn_atf.TestHelper.make());

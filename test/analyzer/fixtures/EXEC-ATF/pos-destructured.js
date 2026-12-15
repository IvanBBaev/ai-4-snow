// target: es2021 global
// Destructuring the namespace, an object of one of its classes, and a value the analyzer does not see.
// expect: EXEC-ATF@+1 EXEC-ATF@+1
var { ScheduledRunsExecutor: Runs } = sn_atf;
// expect: EXEC-ATF@+1
var { runSuite } = new sn_atf.TestHelper();
// expect: EXEC-ATF@+1
function kgfixGo({ start }) {
  return start();
}
// expect: EXEC-ATF@+1
var { [kgfixKey]: picked } = new sn_atf.TestHelper();
// expect: EXEC-ATF@+1
var { ...members } = new sn_atf.TestHelper();

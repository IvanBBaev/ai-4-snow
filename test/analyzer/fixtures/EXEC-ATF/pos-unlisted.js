// target: es5 global
// Failing closed on the name: members the catalogue does not list whose names say they start or run tests.
// expect: EXEC-ATF@+1
new sn_atf.UserTestSuiteRunner().go();
var helper = new sn_atf.TestHelper();
// expect: EXEC-ATF@+1
helper.runSuite(kgfixSuiteId);
// expect: EXEC-ATF@+1
sn_atf.TestHelper.startAll();

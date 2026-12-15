// target: es5 global
// Through an alias of the class, of the namespace, and global.
// expect: EXEC-ATF@+1
var Runs = sn_atf.ScheduledRunsExecutor;
// expect: EXEC-ATF@+1
var first = new Runs();
// expect: EXEC-ATF@+1
first.start();
// expect: EXEC-ATF@+1
var atf = sn_atf;
// expect: EXEC-ATF@+1 EXEC-ATF@+1
new atf.ExecuteUserTest().start();
// expect: EXEC-ATF@+1 EXEC-ATF@+1
new global.sn_atf.ScheduledRunsExecutor().start();
var g = global;
// expect: EXEC-ATF@+1 EXEC-ATF@+1
new g.sn_atf.ExecuteUserTest().start();

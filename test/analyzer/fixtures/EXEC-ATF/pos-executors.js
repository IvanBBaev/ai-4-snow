// target: es5 global
// The documented executors: building one is the start's first step, and start() starts it.
// expect: EXEC-ATF@+1
var runs = new sn_atf.ScheduledRunsExecutor();
runs.setScheduleSysId(kgfixScheduleId);
// expect: EXEC-ATF@+1
runs.start();
// expect: EXEC-ATF@+1
var test = new sn_atf.ExecuteUserTest();
// expect: EXEC-ATF@+1
test.start();

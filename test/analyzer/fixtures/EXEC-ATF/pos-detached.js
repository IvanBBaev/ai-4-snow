// target: es5 global
// start() run through .call and from a variable (FIX-106).
// expect: EXEC-ATF@+1
var runs = new sn_atf.ScheduledRunsExecutor();
// expect: EXEC-ATF@+1
runs.start.call(runs);
var go = runs.start;
// expect: EXEC-ATF@+1
go.call(runs);

// target: es5 global
// A member of the namespace under a computed name: one the analyzer reads, and one it cannot read.
// expect: EXEC-ATF@+1
var Joined = sn_atf['ScheduledRuns' + 'Executor'];
// expect: EXEC-ATF@+1
new Joined().start();
// expect: EXEC-ATF@+1
var Picked = sn_atf[kgfixName];
// expect: EXEC-ATF@+1
new Picked().start();

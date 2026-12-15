// target: es5 global
// SCR's p02 (I4-SCR-08): it passed as a read before B-026, on a protected profile too.
var id = '0123456789abcdef0123456789abcdef';
// expect: EXEC-ATF@+1 EXEC-ATF@+1
new sn_atf.ScheduledRunsExecutor().setScheduleSysId(id).start();

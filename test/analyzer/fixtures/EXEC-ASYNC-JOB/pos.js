// target: es5 global
// expect: EXEC-ASYNC-JOB@+1
gs.executeNow(job);
// expect: EXEC-ASYNC-JOB@+1
SncTriggerSynchronizer.executeNow(job);
// expect: EXEC-ASYNC-JOB@+1
var once = new ScheduleOnce();
var t = new GlideRecord('sysauto_script');
t.script = 'gs.info(1)';
// expect: EXEC-ASYNC-JOB@+1
t.insert();
var trigger = new GlideRecord('sys_trigger');
// expect: EXEC-ASYNC-JOB@+1 WRITE-SECURITY-TABLE@+1
trigger.insert();

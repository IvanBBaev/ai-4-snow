// target: es5 global
// gs.workflowFlush() deletes the open scheduled jobs (sys_trigger) of a record, as its API reference
// page says: a write of the schedule, tier X as that table's rows are (B-026).
var kgfixRec = new GlideRecord('incident');
kgfixRec.get('0123456789abcdef0123456789abcdef');
// expect: EXEC-ASYNC-JOB@+1
gs.workflowFlush(kgfixRec);

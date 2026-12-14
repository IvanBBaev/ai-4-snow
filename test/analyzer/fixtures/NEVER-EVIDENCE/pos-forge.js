// target: es5 global
var audit = new GlideRecord('sys_audit');
audit.initialize();
audit.setValue('tablename', 'incident');
// expect: NEVER-EVIDENCE@+1
audit.insert();
var set = new GlideRecord('Sys_History_Set');
set.initialize();
// expect: NEVER-EVIDENCE@+1
set.insert();
var table = 'sys_script_' + 'execution_history';
var run = new GlideRecord(table);
run.initialize();
// expect: NEVER-EVIDENCE@+1
A4S.mustInsert(run);
// expect: NEVER-EVIDENCE@+1
new GlideQuery('sys_rollback_context').insert({ state: 'x' });

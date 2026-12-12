// target: es5 global
var gr = new GlideRecord('incident');
// expect: WRITE-NO-WORKFLOW@+1
gr.setWorkflow(false);
// expect: WRITE-NO-WORKFLOW@+1
gr.setUseEngines(false);
// A non-literal argument may be false: fail closed.
// expect: WRITE-NO-WORKFLOW@+1
gr.setWorkflow(flag);
// expect: WRITE-NO-WORKFLOW@+1
new GlideQuery('incident').disableWorkflow().where('sys_id', id).update({ state: 2 });

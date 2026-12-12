// target: es5 global
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.query();
// expect: PERF-GETROWCOUNT@+1
var open = gr.getRowCount();
var logs = new GlideRecord('sys_journal_field');
logs.addQuery('element_id', A4S.params.id);
logs.query();
// expect: PERF-GETROWCOUNT@+1
return open + logs.getRowCount();

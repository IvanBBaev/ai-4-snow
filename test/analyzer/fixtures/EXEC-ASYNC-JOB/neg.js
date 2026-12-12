// target: es5 global
// expect-none
var jobs = new GlideRecord('sys_trigger');
jobs.addQuery('state', 0);
jobs.query();
var now = new GlideDateTime();

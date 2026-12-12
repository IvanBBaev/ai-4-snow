// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.insert();
var ci = new GlideRecord('cmdb_ci_server');
ci.insert();
new GlideQuery('sys_user').where('active', false).updateMultiple({ locked_out: true });
var mu = new GlideMultipleUpdate('sc_req_item');
mu.execute();

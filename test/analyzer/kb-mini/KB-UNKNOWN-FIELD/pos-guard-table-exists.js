// FIX-010: gs.tableExists() proves only that the table exists; its fields stay checked.
if (!gs.tableExists('x_acme_wo_order')) return;
var gr = new GlideRecord('x_acme_wo_order');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('actve', false);
gr.deleteMultiple();

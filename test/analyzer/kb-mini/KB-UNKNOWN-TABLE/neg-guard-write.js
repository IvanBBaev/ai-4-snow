// expect-none
// options: write
// FIX-123: with --write too, a check of a table the knowledge has changes nothing (FIX-010).
if (!gs.tableExists('x_acme_wo_order')) return;
var gr = new GlideRecord('x_acme_wo_order');
if (!gr.isValid()) return;
gr.addQuery('active', false);

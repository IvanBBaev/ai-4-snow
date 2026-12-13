// FIX-010: isValid() on the record proves only that its table exists; its fields stay checked.
var gr = new GlideRecord('x_acme_wo_order');
if (!gr.isValid()) return;
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('actve', false);
gr.deleteMultiple();

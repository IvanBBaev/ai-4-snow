var gr = new GlideRecord('x_acme_wo_order');
if (gr.isValidField('actve')) gr.getValue('actve');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('actve', false);
gr.deleteMultiple();

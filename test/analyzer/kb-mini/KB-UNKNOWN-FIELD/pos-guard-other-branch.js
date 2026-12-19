var gr = new GlideRecord('x_acme_wo_order');
if (gr.isValidField('actve')) {
  gr.setValue('actve', true);
} else {
  // expect: KB-UNKNOWN-FIELD@+1
  gr.setValue('actve', false);
}
gr.update();

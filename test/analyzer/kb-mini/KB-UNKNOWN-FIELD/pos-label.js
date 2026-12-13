// options: rollback
// FIX-008: a field written as its label, or with capitals or spaces, in a filter or write-target
// position is no field name: a certain miss that names the field whose label it is.
var gr = new GlideRecord('incident');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('Assignment group', A4S.params.group);
// expect: KB-UNKNOWN-FIELD@+1
gr.addNotNullQuery('Caller');
// expect: KB-UNKNOWN-FIELD@+1
gr.orderBy('Opened at');
gr.query();
while (gr.next()) {
  // expect: KB-UNKNOWN-FIELD@+1
  gr.setValue('Short description', 'Printer down');
  // expect: KB-UNKNOWN-FIELD@+1
  gr['Assignment group'] = A4S.params.group;
  gr.update();
}

// expect-none
// options: rollback
// FIX-008: field names, full-text searches and catalog variables are no labels; without
// knowledge no other name is checked.
var gr = new GlideRecord('incident');
gr.addQuery('assignment_group', A4S.params.group);
gr.addQuery('123TEXTQUERY321', 'printer');
gr.addQuery('u_missing', 'x');
gr.orderByDesc('opened_at');
gr.query();
while (gr.next()) {
  gr.setValue('short_description', 'Printer down');
  gr.priority = 1;
  gr.update();
}
var item = new GlideRecord('sc_req_item');
if (item.get(A4S.params.item)) {
  item.variables.Requested_For = A4S.params.user;
  item.update();
}
return gr.getRowCount();

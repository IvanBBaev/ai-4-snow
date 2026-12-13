// FIX-010: field names are lower case. A name with capitals is looked up in lower case and
// reported against the field it means, in arguments and in members.
var gr = new GlideRecord('incident');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('Active', true);
// expect: KB-UNKNOWN-FIELD@+1
gr.orderByDesc('Opened_at');
gr.setLimit(5);
gr.query();
var rows = [];
while (gr.next()) {
  // expect: KB-UNKNOWN-FIELD@+1
  var text = gr.getValue('Short_Description');
  // expect: KB-UNKNOWN-FIELD@+1
  rows.push([text, gr.caller_id.Name + '']);
}
var created = new GlideRecord('incident');
created.initialize();
// expect: KB-UNKNOWN-FIELD@+1
created.Short_description = 'Printer down';
// expect: KB-UNKNOWN-FIELD@+1
created.setValue('Priority', 2);
return [rows, created.insert()];

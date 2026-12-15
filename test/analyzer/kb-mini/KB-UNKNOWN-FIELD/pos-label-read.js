// FIX-034: a field written as its label, or with capitals, in a read position is a certain miss:
// a warning that names the field whose label it is.
var gr = new GlideRecord('incident');
gr.setLimit(5);
gr.query();
var rows = [];
while (gr.next()) {
  rows.push({
    // expect: KB-UNKNOWN-FIELD@+1
    group: gr.getValue('Assignment group'),
    // expect: KB-UNKNOWN-FIELD@+1
    caller: gr.getDisplayValue('Caller'),
    // expect: KB-UNKNOWN-FIELD@+1
    text: gr.getElement('Short description').toString()
  });
}
// expect: KB-UNKNOWN-FIELD@+1
var names = new GlideQuery('sys_user').select('Name', 'user_name').toArray(5);
return [rows, names];

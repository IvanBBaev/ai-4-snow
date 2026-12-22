// target: es5 global
// expect-none
// 'NULL' clears the field; an empty string on a record written by update() is no updateMultiple().
var gr = new GlideRecord('incident');
gr.addQuery('active', false);
gr.setValue('assigned_to', 'NULL');
gr.setValue('state', 7);
gr.updateMultiple();
var one = new GlideRecord('incident');
if (one.get(A4S.params.id)) {
  one.setValue('assigned_to', '');
  one.update();
}
// A value that is not an empty string, and a setValue() after the write.
var other = new GlideRecord('incident');
other.addQuery('active', false);
other.setValue('short_description', ' ');
other.setValue('state', A4S.params.state);
other.updateMultiple();
other.setValue('assigned_to', '');
return 1;

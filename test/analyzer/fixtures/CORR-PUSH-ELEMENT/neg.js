// target: es5 global
// expect-none
var ids = [];
var gr = new GlideRecord('incident');
gr.setLimit(10);
gr.query();
while (gr.next()) {
  ids.push(String(gr.sys_id));
  ids.push(gr.getValue('number'));
  ids.push({ number: gr.number.toString(), state: gr.getDisplayValue('state') });
  var target = new GlideRecord('problem');
  target.initialize();
  target.short_description = gr.short_description;
}
var one = new GlideRecord('incident');
if (one.get('number', 'INC0010001')) ids.push(one.sys_id);
return ids;

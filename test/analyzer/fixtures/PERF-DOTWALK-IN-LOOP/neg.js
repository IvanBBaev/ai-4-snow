// target: es5 global
// expect-none
var out = [];
var gr = new GlideRecord('incident');
gr.setLimit(100);
gr.query();
while (gr.next()) {
  out.push(gr.caller_id.name.toString(), gr.assignment_group.getDisplayValue());
}
var one = new GlideRecord('incident');
if (one.get('number', 'INC0010001')) out.push(one.caller_id.manager.name.toString());
return out;

// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.get('number', 'INC0010001');
function helper() {
  return gr;
}
return { id: gr.getUniqueValue(), caller: String(gr.caller_id.name), same: helper() === gr };

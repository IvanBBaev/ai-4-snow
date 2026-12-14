// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
if (!gr.get('number', 'INC0010001')) {
  return 'not found';
}
gr.setValue('state', 7);
return A4S.mustUpdate(gr);

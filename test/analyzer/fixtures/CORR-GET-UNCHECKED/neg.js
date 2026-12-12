// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
if (!gr.get('number', 'INC0010001')) return null;
var other = new GlideRecord('problem');
other.get('number', 'PRB0000001');
return gr.getValue('short_description');

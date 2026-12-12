// target: es5 global
// expect-none
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getValue('number'));
new GlideQuery('incident').where('active', true).select('number').toArray(10);
return out;

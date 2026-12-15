// target: es5 global
// expect-none
var gr = new GlideRecord('x_acme_request');
gr.addQuery('active', false);
gr.query();
while (gr.next()) gr.deleteRecord();
var table = A4S.params.closed ? 'x_acme_request' : 'x_acme_' + 'task';
var b = new GlideRecord(table);
if (b.get(A4S.params.id)) b.update();
new GlideQuery('x_acme_request').where('active', false).updateMultiple({ active: true });
var md = new GlideMultipleDelete('x_acme_request');
md.addQuery('active', false);
md.execute();
gr.update.call(gr);

// target: es5 global
// expect-none
// Every call of the helper gives a record on a literal table, through another helper too.
function save(r) {
  r.update();
}
function close(r) {
  var target = r;
  target.setValue('active', false);
  save(target);
}
var gr = new GlideRecord('x_acme_request');
gr.addQuery('active', true);
gr.query();
while (gr.next()) close(gr);
var task = A4S.table('x_acme_task');
if (task.get(A4S.params.id)) save(task);

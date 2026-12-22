// target: es5 global
// expect-none
// A limit on a read, and on a loop of update() calls (keyset batches).
var rows = new GlideRecord('incident');
rows.addQuery('active', true);
rows.setLimit(50);
rows.query();
var batch = new GlideRecord('incident');
batch.addQuery('active', false);
batch.addQuery('sys_id', '>', A4S.params.after);
batch.orderBy('sys_id');
batch.setLimit(200);
batch.query();
var last = null;
while (batch.next()) {
  batch.setValue('state', 7);
  batch.update();
  last = batch.getUniqueValue();
}
// updateMultiple() without a limit, and a limit after it, which does not change what it wrote.
var bulk = new GlideRecord('incident');
bulk.addQuery('active', false);
bulk.setValue('state', 7);
bulk.updateMultiple();
bulk.setLimit(1);
return { last: last, more: rows.hasNext() };

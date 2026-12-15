// target: es5 global
// A name from a property, a lookup, an argument or a function's parameter, even when the call passes a literal.
var a = new GlideRecord(gs.getProperty('x_acme.table'));
a.initialize();
// expect: WRITE-UNRESOLVED-TABLE@+1
a.insert();
var tables = { request: 'x_acme_request' };
var b = new GlideRecord(tables[A4S.params.kind]);
b.addQuery('active', false);
// expect: WRITE-UNRESOLVED-TABLE@+1
b.deleteMultiple();
function close(table, id) {
  var c = new GlideRecord(table);
  if (!c.get(id)) return;
  c.setValue('active', false);
  // expect: WRITE-UNRESOLVED-TABLE@+1
  c.update();
}
close('x_acme_request', A4S.params.id);
function open() {
  var d = new GlideRecord(arguments[0]);
  d.initialize();
  // expect: WRITE-UNRESOLVED-TABLE@+1
  A4S.mustInsert(d);
}
open('x_acme_request');

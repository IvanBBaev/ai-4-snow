// options: frame
// A query term the analyzer cannot resolve to a literal: a parameter, a value read from a record,
// a function's argument, a name joined or decoded at run time.
// expect: FRAME-READ-STRICT@+1
var gr = new GlideRecord(A4S.params.table);
// expect: FRAME-READ-STRICT@+1
gr.addQuery('number', A4S.params.number);
var other = new GlideRecord('x_acme_task');
other.get('62826bf03710200044e0bfc8bcbe5df1');
// expect: FRAME-READ-STRICT@+1
gr.addQuery('parent', other.getUniqueValue());
// expect: FRAME-READ-STRICT@+1
var joined = new GlideRecord(['x_acme', 'task'].join('_'));
// expect: FRAME-READ-STRICT@+1
joined.addQuery('number', String.fromCharCode(84, 65, 83, 75));
// expect: FRAME-READ-STRICT@+1
gr.orderBy(A4S.params.sort);
// expect: FRAME-READ-STRICT@+1
var helper = A4S.table(A4S.params.table);
// expect: FRAME-READ-STRICT@+1
helper.get(A4S.params.id);
var ga = new GlideAggregate('x_acme_task');
// expect: FRAME-READ-STRICT@+1
ga.addAggregate('MAX', A4S.params.field);
// expect: FRAME-READ-STRICT@+1
var open = A4S.count('x_acme_task', A4S.params.query);
gr.setLimit(1);
gr.query();
function byNumber(number) {
  var r = new GlideRecord('x_acme_task');
  // expect: FRAME-READ-STRICT@+1
  r.addQuery('number', number);
  r.setLimit(1);
  r.query();
  return r.next();
}
return gr.next() && byNumber('TASK0001') && open > 0;

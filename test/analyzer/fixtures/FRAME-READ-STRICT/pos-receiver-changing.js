// options: frame
// A method that changes its receiver, on a value the script does not own (a parameter, the run's
// parameters) or borrowed onto a record: a write to that value.
function add(list, value) {
  // expect: FRAME-READ-STRICT@+1
  list.push(value);
  // expect: FRAME-READ-STRICT@+1
  list.sort();
  return list;
}
// expect: FRAME-READ-STRICT@+1
A4S.params.kgfix_list.push(1);
var gr = new GlideRecord('x_acme_task');
// expect: FRAME-READ-STRICT@+1
Array.prototype.push.call(gr, 1);
return add([], 1).length;

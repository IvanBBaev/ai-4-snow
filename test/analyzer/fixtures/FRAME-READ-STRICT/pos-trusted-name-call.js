// options: frame
// A call on the script's own object, or on a value the analyzer cannot type, runs whatever stands
// under the method's name: here a value that may be a function the script did not write (a member
// of a value the analyzer cannot type, an element), put there by a literal, a write, a getter or a
// prototype. In a story frame such a call is refused.
function wrap(api, list) {
  // expect: FRAME-READ-STRICT@+1
  var own = { map: api.kgfix_fn };
  // expect: FRAME-READ-STRICT@+1
  own.map('x_kg_task', A4S.params.kgfix_q);
  var box = {};
  box.concat = list[0];
  // expect: FRAME-READ-STRICT@+1
  box.concat(',');
  // expect: FRAME-READ-STRICT@+1
  var lazy = { get filter() { return api.kgfix_fn; } };
  // expect: FRAME-READ-STRICT@+1
  lazy.filter(0);
  var child = Object.create(own);
  // expect: FRAME-READ-STRICT@+1
  child.map(1);
  return api;
}
function call(value) {
  // expect: FRAME-READ-STRICT@+1
  return value.map('x_kg_task');
}
return [wrap({}, []), call({})].length;

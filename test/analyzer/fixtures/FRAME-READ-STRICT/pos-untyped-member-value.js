// options: frame
// A member of a value the analyzer cannot type, read as a value under a name that is neither a
// field's nor a method the list has, by a dot, a computed name or destructuring: it may be a write
// helper or an evaluator, taken without a call.
function pick(api) {
  // expect: FRAME-READ-STRICT@+1
  var helper = api.kgfixInsert;
  // expect: FRAME-READ-STRICT@+1
  var run = api['eval'];
  // expect: FRAME-READ-STRICT@+1
  var { kgfixUpdate: taken } = api;
  return [helper, run, taken];
}
return pick({}).length;

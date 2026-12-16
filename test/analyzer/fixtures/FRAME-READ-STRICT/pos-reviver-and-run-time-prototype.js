// options: frame
// A call on a value is judged by what may stand under the name: a reviver's returns stand under
// any key of the parsed value, and a write by a key the analyzer cannot tell may set the
// prototype, so the written value's members stand under the object's names too.
function wrap(api) {
  var parsed = JSON.parse('{"map":1}', function (key, value) {
    // expect: FRAME-READ-STRICT@+1
    return key === 'map' ? api.kgfix_fn : value;
  });
  // expect: FRAME-READ-STRICT@+1
  parsed.map('x_kg_task', A4S.params.kgfix_q);
  var box = {};
  // expect: FRAME-READ-STRICT@+1
  box[A4S.params.kgfix_k] = { concat: api.kgfix_fn };
  // expect: FRAME-READ-STRICT@+1
  box.concat('x_kg_task');
  return [parsed, box];
}
return wrap({}).length;

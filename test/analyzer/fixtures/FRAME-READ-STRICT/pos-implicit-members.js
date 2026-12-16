// options: frame
// A member the language or a built-in calls by itself (toJSON, a conversion, join) holds only the
// script's own function or no function, and a getter there returns only such: JSON.stringify calls
// toJSON with a key the script chose. A lower-case member of a value the analyzer cannot type read
// as a value may be a field the platform converts by its own code (B-967; FIX-152).
function wrap(record, api, key) {
  // expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
  var holder = { toJSON: api.kgfix_run };
  var other = {};
  // expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
  other.valueOf = record.getValue;
  // expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
  other[key] = api.kgfix_run;
  // expect: FRAME-READ-STRICT@+1
  var list = { join: gs.getProperty, length: 1 };
  // expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
  var lazy = { get toJSON() { return api.kgfix_run; } };
  return JSON.stringify([holder, other, list, lazy]);
}
return wrap(null, {}, 'x');

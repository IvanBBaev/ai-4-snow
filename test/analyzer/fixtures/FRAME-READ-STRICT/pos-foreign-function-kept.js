// options: frame
// A function the script did not write (a listed static or method, a built-in, a bound function, a
// listed function's member the analyzer cannot name), kept or handed on, to the script's own method
// under a built-in's name too: called later under another name, it would run unchecked. In a story
// frame it is only called where it is named, or given at once to a built-in that calls it.
var gr = new GlideRecord('x_acme_task');
// expect: FRAME-READ-STRICT@+1
var count = A4S.count;
// expect: FRAME-READ-STRICT@+1
var holder = { map: A4S.count };
// expect: FRAME-READ-STRICT@+1
var list = [gs.getProperty];
var other = {};
// expect: FRAME-READ-STRICT@+1
other.filter = gr.getValue;
function keep(fn) {
  return fn;
}
// expect: FRAME-READ-STRICT@+1
keep(Math.max);
function give() {
  // expect: FRAME-READ-STRICT@+1
  return [].concat;
}
// expect: FRAME-READ-STRICT@+1
var lazy = { get find() { return A4S.table; } };
// expect: FRAME-READ-STRICT@+1
var child = Object.create({ some: JSON.parse });
// expect: FRAME-READ-STRICT@+1
var parsed = JSON.parse('{"a":1}', function (key, value) { return key ? value : A4S.count; });
// expect: FRAME-READ-STRICT@+1
var bound = gr.addEncodedQuery.bind(gr);
var own = { map: function (fn) { return fn; } };
// expect: FRAME-READ-STRICT@+1
own.map(gs.getProperty);
// expect: FRAME-READ-STRICT@+1
var ctor = Math.max[A4S.params.kgfix_k];
return [count, holder, list, other, give(), lazy, child, parsed, bound, own, ctor].length;

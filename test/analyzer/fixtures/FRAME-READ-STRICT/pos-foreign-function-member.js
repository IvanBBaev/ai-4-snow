// options: frame
// A function the script did not write is never a value: nothing is read off it, neither .valueOf,
// which hands it back, nor .call, .apply or .bind, nor any other name, and no prototype is read.
// It is only called where it is named.
var gr = new GlideRecord('x_acme_task');
// expect: FRAME-READ-STRICT@+1
var count = A4S.count.valueOf();
// expect: FRAME-READ-STRICT@+1
var name = gs.getProperty.call(null, 'x_acme.flag');
// expect: FRAME-READ-STRICT@+1
var top = Math.max.apply(null, [1, 2]);
// expect: FRAME-READ-STRICT@+1
var arity = JSON.parse.length;
// expect: FRAME-READ-STRICT@+1
var number = gr.getValue.call(gr, 'number');
// expect: FRAME-READ-STRICT@+1
var text = String.call(null, 1);
// expect: FRAME-READ-STRICT@+1
var parsed = parseInt.apply(null, ['1']);
var rows = [];
// expect: FRAME-READ-STRICT@+1
[].push.apply(rows, [1, 2]);
// expect: FRAME-READ-STRICT@+1
var has = Object.prototype.hasOwnProperty.call(rows, '0');
function list() {
  // expect: FRAME-READ-STRICT@+1
  return Array.prototype.slice.call(arguments);
}
function read(rec) {
  // expect: FRAME-READ-STRICT@+1
  return rec.getValue.valueOf();
}
return [count, name, top, arity, number, text, parsed, has, list(1), read({})].length;

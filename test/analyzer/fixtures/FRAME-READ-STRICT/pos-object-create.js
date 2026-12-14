// options: frame
// Object.create's property descriptors define getters and setters, which run a function on a read
// or a write; a prototype the script does not own answers for the new object; through .call it
// hides what it is given.
function make(proto, fn) {
  // expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
  var holder = Object.create(null, { 0: { set: fn } });
  // expect: FRAME-READ-STRICT@+1
  var child = Object.create(proto);
  // expect: FRAME-READ-STRICT@+1
  var hidden = Object.create.call(null, null);
  return [holder, child, hidden];
}
return make({}, null).length;

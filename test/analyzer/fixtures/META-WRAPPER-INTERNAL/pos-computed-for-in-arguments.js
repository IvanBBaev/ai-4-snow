// target: es5 global
// FIX-041 (review round 1): a declared `arguments` is still the arguments object, and a write of
// `arguments[i]` re-points the parameter a for-in loop runs over.
function each(o) {
  // expect: META-WRAPPER-INTERNAL@+1
  for (var k in o) return o[k];
}
function declared() {
  var arguments;
  return each(arguments);
}
function repoint(o, other) {
  for (var k in o) {
    arguments[0] = other;
    // expect: META-WRAPPER-INTERNAL@+1
    return o[k];
  }
}
return [declared(), repoint({ x: 1 }, A4S.table)];

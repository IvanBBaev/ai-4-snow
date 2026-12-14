// target: es5 global
// FIX-041: a for-in key reads only the loop's object while nothing re-points it: the wrapper's
// A4S.params is the loop's object only while the script writes no member of that name.
for (var key in A4S.params) {
  A4S.params = A4S.count;
  // expect: META-WRAPPER-INTERNAL@+1
  var value = A4S.params[key];
}
return value;

// target: es5 global
// FIX-041 (review round 1): a script that sets a prototype forges any type: a literal whose
// prototype a `__proto__` key set, and a string once setPrototypeOf ran. B-227's read of
// `caller` alike.
var name = A4S.params.kgfixName;
function read() {
  // expect: META-WRAPPER-INTERNAL@+1
  var a = { __proto__: arguments }[name];
  var o = { __proto__: arguments };
  // expect: META-WRAPPER-INTERNAL@+1
  var b = o.caller;
  Object.setPrototypeOf(String.prototype, arguments);
  // expect: META-WRAPPER-INTERNAL@+1
  var c = 'x'[name];
  return [a, b, c];
}
return read();

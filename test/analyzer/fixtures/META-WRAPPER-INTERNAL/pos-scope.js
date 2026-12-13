// target: es5 global
// B-227: Rhino members that reach the wrapper's scope or the calling function, by name or by a
// computed name the analyzer resolves, are a certain block like the internals themselves.
// expect: META-WRAPPER-INTERNAL@+1
var e = A4S.table.__parent__.emit;
e('R', 42);
// expect: META-WRAPPER-INTERNAL@+1
(function () {}).__parent__.__parent__.__a4s.emit = function () {};
// expect: META-WRAPPER-INTERNAL@+1
var scope = A4S.count['__parent__'];
var name = '__par' + 'ent__';
// expect: META-WRAPPER-INTERNAL@+1
scope = A4S.table[name];
var o = {};
// expect: META-WRAPPER-INTERNAL@+1
o.__proto__ = A4S;
function f(row) {
  // expect: META-WRAPPER-INTERNAL@+1
  var c = arguments.callee.caller;
  // expect: META-WRAPPER-INTERNAL@+1
  var d = f.caller;
  // expect: META-WRAPPER-INTERNAL@+1
  return c || d || row.caller;
}
return f(o);

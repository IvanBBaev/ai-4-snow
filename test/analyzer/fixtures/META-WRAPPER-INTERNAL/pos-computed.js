// target: es5 global
// FIX-041: a member read by a computed name the analyzer cannot resolve, from a function,
// arguments, this or a value it cannot type, is a certain block: the name may be __parent__,
// __proto__ or caller. The review's three names (join, +=, String.fromCharCode) first.
var joined = ['__par', 'ent__'].join('');
// expect: META-WRAPPER-INTERNAL@+1
var scope = (function () {})[joined];
var grown = '__par';
grown += 'ent__';
// expect: META-WRAPPER-INTERNAL@+1
scope = (function () {})[grown];
var decoded = String.fromCharCode(95, 95, 112, 97, 114, 101, 110, 116, 95, 95);
// expect: META-WRAPPER-INTERNAL@+1
scope = (function () {})[decoded];
function helper() {}
var alias = helper;
// expect: META-WRAPPER-INTERNAL@+1
scope = alias[joined];
// expect: META-WRAPPER-INTERNAL@+1
scope = A4S.table[joined];
var holder = { fn: helper };
// expect: META-WRAPPER-INTERNAL@+1
scope = holder.fn[joined];
function read(fn, name) {
  // expect: META-WRAPPER-INTERNAL@+1
  return fn[name];
}
scope = read(A4S.count, joined);
function calling() {
  var name = ['cal', 'ler'].join('');
  // expect: META-WRAPPER-INTERNAL@+1
  var before = arguments[name];
  // expect: META-WRAPPER-INTERNAL@+1
  var self = arguments.callee[name];
  var index = 0;
  index = name;
  // expect: META-WRAPPER-INTERNAL@+1
  var counted = arguments[index];
  for (var key in A4S.params) {
    // expect: META-WRAPPER-INTERNAL@+1
    counted = arguments[key];
  }
  var source = { caller: 1 };
  for (var own in source) {
    source = arguments;
    // expect: META-WRAPPER-INTERNAL@+1
    counted = source[own];
  }
  // expect: META-WRAPPER-INTERNAL@+1
  return this[name] || before || self || counted;
}
var o = { m: calling };
var plain = 'length';
with ({ plain: '__parent__' }) {
  // expect: META-WRAPPER-INTERNAL@+1
  scope = helper[plain];
}
return [scope, o.m()];

// target: es5 global
// expect-none
// FIX-041: a constructor's copy `this[k] = opts[k]` by the key of a loop over `opts`, a method
// that reads its own members by the keys of a loop over `this`, and members only written or
// deleted by a name the analyzer cannot resolve read no scope member.
function Row(opts) {
  for (var key in opts) this[key] = opts[key];
}
Row.prototype.values = function () {
  var list = [];
  for (var name in this) list.push(this[name]);
  delete this[list[0]];
  return list;
};
function label() {}
label[A4S.params.kind] = 'row';
return new Row({ a: 1 }).values();

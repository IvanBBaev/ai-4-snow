// target: es5 global
// FIX-041 (review rounds 1 and 2): a type the script can forge vouches for nothing. Only a record,
// a record's field, a literal and a string vouch: not `new` of another class (which may return what
// it is given, or be a script include), a GlideQuery, a user; nor a record from a wrapper helper
// the script replaced, nor a member a record may fall through to. B-227's read of `caller` alike.
var name = A4S.params.kgfixName;
function same(x) {
  return x;
}
this.KgfixSame = same;
A4S.table = same;
gs.getUser = same;
GlideQuery.prototype.where = same;
Object.prototype.kgfix_missing = same;
function read() {
  // expect: META-WRAPPER-INTERNAL@+1
  var a = new Object(arguments)[name];
  // expect: META-WRAPPER-INTERNAL@+1
  var b = new KgfixSame(arguments).caller;
  // expect: META-WRAPPER-INTERNAL@+1
  var c = A4S.table(arguments)[name];
  // expect: META-WRAPPER-INTERNAL@+1
  var d = gs.getUser(arguments).caller;
  // expect: META-WRAPPER-INTERNAL@+1
  var e = new GlideQuery('x_kg_table').where(arguments)[name];
  // expect: META-WRAPPER-INTERNAL@+1
  var f = new GlideRecord('x_kg_table').kgfix_missing[name];
  // expect: META-WRAPPER-INTERNAL@+1
  var g = new GlideDateTime()[name];
  return [a, b, c, d, e, f, g];
}
return read();

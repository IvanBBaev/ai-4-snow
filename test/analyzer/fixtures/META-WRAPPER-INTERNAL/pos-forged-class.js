// target: es5 global
// FIX-041 (reviews rounds 1 and 2): a constructor's `prototype` becomes its instances'
// prototype, so a script that re-assigns a record class's forges the records' type; a script
// include's instance, made by the global `Class.create` the script may replace, vouches for
// nothing. B-227's read of `caller` alike.
var name = A4S.params.kgfixName;
function read() {
  GlideRecord.prototype = arguments;
  // expect: META-WRAPPER-INTERNAL@+1
  var a = new GlideRecord('x_kg_table')[name];
  Class.create = function () {
    return function (x) {
      return x;
    };
  };
  // expect: META-WRAPPER-INTERNAL@+1
  var b = new ArrayUtil(arguments).caller;
  return [a, b];
}
return read();

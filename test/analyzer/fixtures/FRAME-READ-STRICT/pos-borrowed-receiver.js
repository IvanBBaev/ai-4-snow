// options: frame
// A borrowed built-in runs on the receiver .call, .apply or .bind gives it: in Rhino a missing or
// null receiver is the global object, and another value may be a record or an object every script
// shares. A var read before its declaration runs is undefined.
function borrow(value) {
  // expect: FRAME-READ-STRICT@+1
  var top = [].concat.call(null);
  // expect: FRAME-READ-STRICT@+1
  var same = Object.prototype.valueOf.call();
  // expect: FRAME-READ-STRICT@+1
  var text = ''.concat.apply(value, ['x']);
  // expect: FRAME-READ-STRICT@+1
  var bound = [].slice.bind(undefined);
  // expect: FRAME-READ-STRICT@+1
  var early = [].concat.call(later);
  var later = [];
  return [top, same, text, bound, early];
}
return borrow('x').length;

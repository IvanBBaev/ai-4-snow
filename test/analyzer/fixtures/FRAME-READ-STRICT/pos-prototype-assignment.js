// options: frame
// An assignment to a prototype, and a prototype handed to a call that changes it.
// expect: FRAME-READ-STRICT@+1
String.prototype.kgfixTrim = function () {
  return 'x';
};
// expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
Object.defineProperty(Array.prototype, 'kgfixFirst', { value: 1 });
return 'a'.length;

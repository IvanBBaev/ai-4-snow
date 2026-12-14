// options: frame
// Reflective names written on the script's own literals: Rhino's call and iteration hooks, the
// getter and setter definers, constructor, caller, and an object literal's prototype key.
var own = {};
// expect: FRAME-READ-STRICT@+1
own.__noSuchMethod__ = function () {
  return 1;
};
// expect: FRAME-READ-STRICT@+1
own['__iterator__'] = 1;
// expect: FRAME-READ-STRICT@+1
own.constructor = 1;
// expect: FRAME-READ-STRICT@+1
var child = { __proto__: own };
// expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
var other = { caller: 1, '__defineGetter__': 2 };
return [child, other].length;

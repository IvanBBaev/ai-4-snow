// options: frame
// An assignment to a global: a name written without var, and a member of a global object.
var count = 0;
// expect: FRAME-READ-STRICT@+1
kgfixSeen = count;
// expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
JSON.kgfixParse = JSON.parse;
return count;

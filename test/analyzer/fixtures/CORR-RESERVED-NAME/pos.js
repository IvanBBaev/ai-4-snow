// target: es5 global
// expect: CORR-RESERVED-NAME@+1
var A4S = { params: {} };
// B-227: the wrapper's internals are META-WRAPPER-INTERNAL, a certain block.
// expect: META-WRAPPER-INTERNAL@+1
function __ai4snowResult() {}
return A4S.params;

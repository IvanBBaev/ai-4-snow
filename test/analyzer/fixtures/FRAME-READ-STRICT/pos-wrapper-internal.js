// options: frame
// The run's wrapper, by its name and in a string.
// expect: FRAME-READ-STRICT@+1
var api = __a4s.api;
// expect: FRAME-READ-STRICT@+1
var key = '__a' + '4s';
return typeof api + key;

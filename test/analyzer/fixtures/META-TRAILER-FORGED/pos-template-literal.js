// target: es2021 global
// A template literal's line starts like the trailer: as written, or through an escape.
// expect: META-TRAILER-FORGED@+2
var a = `count
// ai-4-snow 0.9.0 run r1`;
// expect: META-TRAILER-FORGED@+1
var b = `count\n// ai-4-snow ${a.length}`;
return a + b;

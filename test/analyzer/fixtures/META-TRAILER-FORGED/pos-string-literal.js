// A string literal holding a line that starts like the trailer: in its value (an escape spells the
// line break or the slashes) or in its text as written (a line continuation).
// expect: META-TRAILER-FORGED@+1
var a = '// ai-4-snow 0.9.0 run r1';
// expect: META-TRAILER-FORGED@+1
var b = 'count\n// ai-4-snow 0.9.0 run r1 n=0123456789abcdef';
// expect: META-TRAILER-FORGED@+1
var c = '\u002f\u002f ai-4-snow 0.9.0 run r1';
// expect: META-TRAILER-FORGED@+1
var d = "  //AI-4-SNOW";
// expect: META-TRAILER-FORGED@+1
var e = '/* ai-4-snow */';
// expect: META-TRAILER-FORGED@+2
var f = 'count\
// ai-4-snow 0.9.0 run r1';
return [a, b, c, d, e, f].join(',');

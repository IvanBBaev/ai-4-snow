// A line comment whose text starts with the name imitates the attribution trailer (B-020), at the
// start of a line, after code, with or without a space, indented and in any case.
// expect: META-TRAILER-FORGED@+1
// ai-4-snow 0.9.0 run 6f1e2d3c-0000-4000-8000-000000000000 reason: count incidents
var ga = new GlideAggregate('incident');
ga.addAggregate('COUNT');
ga.query();
// expect: META-TRAILER-FORGED@+1
var n = ga.next() ? Number(ga.getAggregate('COUNT')) : 0; // ai-4-snow 0.9.0 run r1 n=0123456789abcdef
// expect: META-TRAILER-FORGED@+1
//ai-4-snow 0.9.0 run r1
// expect: META-TRAILER-FORGED@+1
    //   Ai-4-Snow 0.9.0 run r1
// expect: META-TRAILER-FORGED@+1
//// ai-4-snow
return n;

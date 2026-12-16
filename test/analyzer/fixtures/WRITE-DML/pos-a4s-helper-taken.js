// target: es5 global
// B-227: the wrapper's write helpers taken without a call still write (fail closed).
var gr = new GlideRecord('incident');
gr.initialize();
var h = A4S;
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
var save = A4S.mustInsert;
save(gr);
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
A4S.mustInsert.call(null, gr);
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
A4S.mustUpdate.apply(A4S, [gr]);
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
var bound = h.mustUpdate.bind(h);
bound(gr);
// A4S given to bind: the helper may not be the wrapper's, so its write may be on any table (FIX-141).
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
h.mustInsert(gr);
if (A4S.mustInsert) gs.info('only tested: no write');
return 1;

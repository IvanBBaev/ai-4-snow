// target: es2021 global
// B-227: destructuring the wrapper's write helpers still writes (fail closed).
const gr = new GlideRecord('incident');
gr.initialize();
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
const { mustInsert } = A4S;
mustInsert(gr);
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
const { mustUpdate: save } = A4S;
save(gr);
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
function apply({ mustInsert: write }, record) {
  return write(record);
}
apply(A4S, gr);
const { count } = A4S;
return count('incident', 'active=true');

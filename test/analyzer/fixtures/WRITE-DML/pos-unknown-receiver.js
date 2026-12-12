// target: es5 global
// Unknown receivers fail closed: the write-method name is enough.
function touch(rec) {
  // expect: WRITE-DML@+1 WRITE-UPDATESET@+1
  rec.update();
}
// expect: WRITE-DML@+1 WRITE-UPDATESET@+1
current.insert();

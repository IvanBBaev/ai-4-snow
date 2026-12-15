// target: es5 global
// B-035: TableUtils.dropAndClean() by the class's own name: the table in the constructor, then in the method.
// expect: WRITE-SCHEMA@+1
new TableUtils('x_acme_tmp').dropAndClean();
var tu = new TableUtils();
// expect: WRITE-SCHEMA@+1
tu.dropAndClean('x_acme_tmp');

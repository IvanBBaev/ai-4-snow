// target: es5 global
// B-035: TableUtils.drop() by the class's own name: the table in the constructor, then in the method.
// expect: WRITE-SCHEMA@+1
new TableUtils('x_acme_tmp').drop();
var tu = new TableUtils();
// expect: WRITE-SCHEMA@+1
tu.drop('x_acme_tmp');

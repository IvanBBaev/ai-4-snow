// target: es5 global
// B-035: TableUtils.dropAndClean() through a local alias of the class.
var T = TableUtils;
var tu = new T('x_acme_tmp');
// expect: WRITE-SCHEMA@+1
tu.dropAndClean();

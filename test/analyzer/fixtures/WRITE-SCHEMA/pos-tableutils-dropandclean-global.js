// target: es5 global
// B-035: TableUtils.dropAndClean() through global.TableUtils.
// expect: WRITE-SCHEMA@+1
new global.TableUtils('x_acme_tmp').dropAndClean('x_acme_tmp');

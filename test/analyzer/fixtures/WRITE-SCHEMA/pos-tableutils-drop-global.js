// target: es5 global
// B-035: TableUtils.drop() through global.TableUtils.
// expect: WRITE-SCHEMA@+1
new global.TableUtils('x_acme_tmp').drop('x_acme_tmp');

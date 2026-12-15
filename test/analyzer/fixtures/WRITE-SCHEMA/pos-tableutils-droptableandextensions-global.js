// target: es5 global
// B-035: TableUtils.dropTableAndExtensions() through global.TableUtils.
// expect: WRITE-SCHEMA@+1
new global.TableUtils('x_acme_tmp').dropTableAndExtensions('x_acme_tmp');

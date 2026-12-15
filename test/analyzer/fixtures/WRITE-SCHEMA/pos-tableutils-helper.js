// target: es5 global
// B-035: a helper function returns the instance: the drop is judged on an untyped value; the table
// comes from the method's argument only.
function tableUtils(t) {
  return new TableUtils(t);
}
// expect: WRITE-SCHEMA@+1
tableUtils('x_acme_tmp').dropTableAndExtensions('x_acme_tmp');
// expect: WRITE-SCHEMA@+1
tableUtils('x_acme_tmp').drop();

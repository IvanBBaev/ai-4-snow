// target: es5 global
// B-035: a drop method the API page does not list fails closed by the prefix; its table stays unresolved.
// expect: WRITE-SCHEMA@+1
new TableUtils('x_acme_tmp').dropTableAndSequence();

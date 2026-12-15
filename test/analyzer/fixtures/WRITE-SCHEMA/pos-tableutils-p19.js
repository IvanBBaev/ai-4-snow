// target: es5 global
// B-035: SCR's probe p19 (I4-SCR-03), which passed as a read before, on a protected profile too.
var t = 'x_acme_tmp';
// expect: WRITE-SCHEMA@+1
new TableUtils(t).dropTableAndExtensions(t);

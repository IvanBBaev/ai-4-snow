// target: es5 global
// B-035: a drop by a computed name the analyzer resolves.
var u = new TableUtils('x_acme_tmp');
// expect: WRITE-SCHEMA@+1
u['dro' + 'p']();
var name = 'dropAnd' + 'Clean';
// expect: WRITE-SCHEMA@+1
u[name]('x_acme_tmp');

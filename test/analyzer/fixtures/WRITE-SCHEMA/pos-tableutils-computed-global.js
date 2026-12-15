// target: es5 global
// B-035: the class reached by a computed member of global. The analyzer does not type it (FIX-069),
// so the drop is judged on an untyped value and its table stays unresolved.
// expect: WRITE-SCHEMA@+1 EXEC-DYNAMIC-MEMBER@+1
new global['TableUtils']('x_acme_tmp').drop();

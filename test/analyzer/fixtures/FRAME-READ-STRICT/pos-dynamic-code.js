// options: frame
// Code from a string: eval, the Function constructor reached through .constructor, and import().
// expect: FRAME-READ-STRICT@+1
var two = eval('1 + 1');
// expect: FRAME-READ-STRICT@+1
var make = [].constructor;
// expect: FRAME-READ-STRICT@+1
var loaded = import('x_acme_module');
return two + make.length + loaded;

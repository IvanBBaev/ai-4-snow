// options: frame
// An unknown class: platform classes off the list are refused, read-only ones and GlideQuery too.
// expect: FRAME-READ-STRICT@+1
var tables = new GlideTableHierarchy('x_acme_task').getTables();
// expect: FRAME-READ-STRICT@+1
var numbers = new GlideQuery('x_acme_task').select('number').toArray(10);
return { tables: tables.length, numbers: numbers.length };

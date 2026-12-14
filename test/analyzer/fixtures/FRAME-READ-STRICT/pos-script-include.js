// options: frame
// A script include, of an application's namespace or a global one: its code is not on the list.
// expect: FRAME-READ-STRICT@+1
var reader = new x_acme_app.IncidentReader();
// expect: FRAME-READ-STRICT@+1
var unique = new ArrayUtil().unique(['a', 'a']);
return { open: reader.openCount(), unique: unique.length };

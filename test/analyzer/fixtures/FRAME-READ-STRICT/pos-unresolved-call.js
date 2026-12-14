// options: frame
// Calls the analyzer cannot resolve: a method it cannot name (a parameter, a joined name), an
// indirect call, a method taken as a value and called later, a callback it cannot see, an alias of
// a listed global, a tagged template.
var gr = new GlideRecord('x_acme_task');
gr.get('62826bf03710200044e0bfc8bcbe5df1');
// expect: FRAME-READ-STRICT@+1
gr[A4S.params.method]();
// expect: FRAME-READ-STRICT@+1
gr[['dele', 'teRecord'].join('')]();
// expect: FRAME-READ-STRICT@+1
(0, gr.query)();
// expect: FRAME-READ-STRICT@+1
var method = gr['dele' + 'teRecord'];
// expect: FRAME-READ-STRICT@+1
method.call(gr);
function each(fn, target) {
  // expect: FRAME-READ-STRICT@+1
  [0].forEach(fn, target);
}
// expect: FRAME-READ-STRICT@+1
each(gr.update, gr);
// expect: FRAME-READ-STRICT@+1
var Record = GlideRecord;
// expect: FRAME-READ-STRICT@+1
var copy = new Record('x_acme_task');
// expect: FRAME-READ-STRICT@+1 FRAME-READ-STRICT@+1
return gr.getValue`number`;

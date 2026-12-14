// options: frame
// Printing is outside the list: the result comes back through return.
var gr = new GlideRecord('x_acme_task');
gr.setLimit(1);
gr.query();
// expect: FRAME-READ-STRICT@+1
gs.info('rows: ' + gr.hasNext());
// expect: FRAME-READ-STRICT@+1
gs.print('done');
return gr.hasNext();

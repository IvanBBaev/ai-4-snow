// options: frame
// javascript: in a query value.
var gr = new GlideRecord('x_acme_task');
// expect: FRAME-READ-STRICT@+1
gr.addQuery('assigned_to', 'javascript:gs.getUserID()');
gr.setLimit(1);
gr.query();
return gr.next();

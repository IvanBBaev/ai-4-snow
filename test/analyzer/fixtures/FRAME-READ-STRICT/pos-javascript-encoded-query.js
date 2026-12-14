// options: frame
// javascript: in an encoded query, and in A4S.count's.
var gr = new GlideRecord('x_acme_task');
// expect: FRAME-READ-STRICT@+1
gr.addEncodedQuery('active=true^assigned_to=javascript:gs.getUserID()');
gr.setLimit(1);
gr.query();
// expect: FRAME-READ-STRICT@+1
return { first: gr.next(), mine: A4S.count('x_acme_task', 'assigned_to=javascript:gs.getUserID()') };

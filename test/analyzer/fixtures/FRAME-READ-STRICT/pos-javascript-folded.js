// options: frame
// javascript: as Java folds case, and with characters inside the keyword: each is refused.
var gr = new GlideRecord('x_acme_task');
// expect: FRAME-READ-STRICT@+1
gr.addEncodedQuery('assigned_to=JAVASCRIPT:gs.getUserID()');
// expect: FRAME-READ-STRICT@+1
gr.addEncodedQuery('assigned_to=java\u017Fcript:gs.getUserID()');
// expect: FRAME-READ-STRICT@+1
gr.addEncodedQuery('assigned_to=javascr\u0131pt:gs.getUserID()');
// expect: FRAME-READ-STRICT@+1
gr.addEncodedQuery('assigned_to=javascr\u0130pt:gs.getUserID()');
// expect: FRAME-READ-STRICT@+1
gr.addEncodedQuery('assigned_to=java\tscript:gs.getUserID()');
// expect: FRAME-READ-STRICT@+1
gr.addEncodedQuery('assigned_to=java\u200Bscript :gs.getUserID()');
// expect: FRAME-READ-STRICT@+1
gr.addEncodedQuery('assigned_to=\uFF4A\uFF41\uFF56\uFF41script:gs.getUserID()');
// expect: FRAME-READ-STRICT@+1
var built = 'java' + 'script:gs.getUserID()';
gr.setLimit(1);
gr.query();
return gr.next() + built;

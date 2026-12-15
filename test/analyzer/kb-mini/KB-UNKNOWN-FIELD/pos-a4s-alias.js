// FIX-089: a record of A4S.table through an alias of A4S is on its table.
var api = A4S;
var gr = api.table('incident');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('u_missing', 'x');
gr.setLimit(1);
gr.query();
// expect: KB-UNKNOWN-FIELD@+1
return gr.next() ? gr.getValue('short_descripton') : '';

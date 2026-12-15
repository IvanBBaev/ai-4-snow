// FIX-089: the table of A4S.table and A4S.count, through an alias of A4S.
var api = A4S;
// expect: KB-UNKNOWN-TABLE@+1
var gr = api.table('incidnt');
gr.setLimit(1);
gr.query();
// expect: KB-UNKNOWN-TABLE@+1
return [gr.hasNext(), api.count('incidnt')];

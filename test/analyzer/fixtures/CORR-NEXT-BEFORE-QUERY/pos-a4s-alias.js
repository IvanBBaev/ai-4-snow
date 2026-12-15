// target: es5 global
var api = A4S;
var rows = [];
var gr = api.table('incident');
gr.addQuery('active', true);
gr.setLimit(10);
// expect: CORR-NEXT-BEFORE-QUERY@+1
while (gr.next()) {
  rows.push(gr.getValue('number'));
}
return rows;

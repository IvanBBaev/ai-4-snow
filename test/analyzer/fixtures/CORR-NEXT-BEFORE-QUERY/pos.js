// target: es5 global
var rows = [];
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.setLimit(10);
// expect: CORR-NEXT-BEFORE-QUERY@+1
while (gr.next()) {
  rows.push(gr.getValue('number'));
}
var one = new GlideRecord('problem');
one.addQuery('number', 'PRB0000001');
// expect: CORR-NEXT-BEFORE-QUERY@+1
return { rows: rows, state: one.getValue('state') };

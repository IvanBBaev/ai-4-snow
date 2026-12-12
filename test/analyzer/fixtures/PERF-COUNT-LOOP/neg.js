// target: es5 global
// expect-none
var n = 0;
var rows = [];
var gr = new GlideRecord('incident');
gr.setLimit(10);
gr.query();
while (gr.next()) {
  n++;
  rows.push(gr.getValue('number'));
}
for (var i = 0; i < 10; i++) n++;
return { n: n, rows: rows };

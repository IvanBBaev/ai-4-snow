// target: es5 global
var n = 0;
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.setLimit(1000);
gr.query();
// expect: PERF-COUNT-LOOP@+1
while (gr.next()) {
  n++;
}
return n;

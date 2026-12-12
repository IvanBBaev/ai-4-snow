// target: es5 global
var count = 0;
var gr = new GlideRecord('incident');
gr.setLimit(10);
gr.query();
while (gr.next()) {
  // expect: CORR-UNDEFINED-VAR@+1
  cuont++;
}
// expect: CORR-UNDEFINED-VAR@+1
var limit = maxRows;
return count + limit;

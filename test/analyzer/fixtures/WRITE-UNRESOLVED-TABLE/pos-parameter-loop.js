// target: es5 global
// p18: the table comes from the run's parameters, which the analyzer does not read.
var gr = new GlideRecord(A4S.params.t);
gr.addQuery('active', false);
gr.query();
while (gr.next()) {
  // expect: WRITE-UNRESOLVED-TABLE@+1
  gr.deleteRecord();
}

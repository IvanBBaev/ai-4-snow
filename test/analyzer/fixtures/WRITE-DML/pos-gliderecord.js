// target: es5 global
var gr = new GlideRecord('incident');
gr.initialize();
gr.short_description = 'x';
// expect: WRITE-DML@+1
gr.insert();
if (gr.get(id)) {
  gr.state = 2;
  // expect: WRITE-DML@+1
  gr.update();
  // expect: WRITE-DML@+1
  gr.deleteRecord();
}
var sec = new GlideRecordSecure('problem');
// expect: WRITE-DML@+1
sec.insertWithReferences();
// expect: WRITE-DML@+1
sec['updateWithReferences']();

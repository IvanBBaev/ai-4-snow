// options: rollback
// FIX-008: without knowledge too, a field written as its label, or with capitals or spaces, in a
// filter or write-target position is no field name (the other KB-UNKNOWN-FIELD cases need
// knowledge: test/analyzer/kb-mini/).
var gr = new GlideRecord('incident');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('Assignment group', A4S.params.group);
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('Priority', 'IN', '1,2');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('caller_id.First name', 'Abel');
// expect: KB-UNKNOWN-FIELD@+1
gr.orderByDesc('Opened at');
gr.query();
while (gr.next()) {
  // expect: KB-UNKNOWN-FIELD@+1
  gr.setValue('Short description', 'Printer down');
  // expect: KB-UNKNOWN-FIELD@+1
  gr.Priority = 1;
  gr.update();
}
var open = new GlideQuery('incident')
  // expect: KB-UNKNOWN-FIELD@+1
  .where('State', 2)
  .select('number')
  .toArray(10);
return open;

// FIX-034: on a record or query whose table is not a literal, and in every literal a name may hold,
// a field written as its label is a certain miss all the same.
function escalate(table) {
  var gr = new GlideRecord(table);
  // expect: KB-UNKNOWN-FIELD@+1
  gr.addQuery('Assignment group', 'network');
  gr.query();
  while (gr.next()) {
    // expect: KB-UNKNOWN-FIELD@+1
    gr['Short description'] = 'Escalated';
    gr.update();
  }
}
escalate(A4S.params.table);
var inc = new GlideRecord(A4S.params.table || 'incident');
// expect: KB-UNKNOWN-FIELD@+1
inc.addNotNullQuery('Caller');
inc.setLimit(5);
inc.query();
if (inc.next()) {
  var caller = inc.caller_id.getRefRecord();
  // expect: KB-UNKNOWN-FIELD@+1
  caller.setValue('Email', 'kgfix@example.com');
  caller.update();
}
var states = new GlideQuery(A4S.params.table)
  // expect: KB-UNKNOWN-FIELD@+1
  .where('State', 2)
  .select('number')
  .toArray(5);
var f = 'Assignment group';
if (A4S.params.mine) f = 'Assigned to';
var mine = new GlideRecord('incident');
// expect: KB-UNKNOWN-FIELD@+1 KB-UNKNOWN-FIELD@+1
mine.addQuery(f, A4S.params.who);
mine.setLimit(5);
mine.query();
return [states, mine.next()];

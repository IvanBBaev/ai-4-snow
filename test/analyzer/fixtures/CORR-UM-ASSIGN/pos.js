// target: es5 global
// A field set by direct assignment on the record of a later updateMultiple(): the platform asks
// for setValue(), and a direct assignment can update every record of the table.
var gr = new GlideRecord('incident');
gr.addQuery('active', false);
// expect: CORR-UM-ASSIGN@+1
gr.state = 7;
gr.updateMultiple();

// A computed name, a compound assignment and the helper's record.
var api = A4S.table('incident');
api.addQuery('priority', 5);
// expect: CORR-UM-ASSIGN@+1
api['short_description'] = 'closed in bulk';
// expect: CORR-UM-ASSIGN@+1
api[A4S.params.field] = A4S.params.value;
// expect: CORR-UM-ASSIGN@+1
api.work_notes += ' (bulk)';
api.updateMultiple();

// A plain alias, before and after the assignment.
var task = new GlideRecord('problem');
var same = task;
task.addQuery('active', false);
// expect: CORR-UM-ASSIGN@+1
same.state = 4;
var again = task;
again.updateMultiple();

// Both variables of one assignment chain hold the record.
var other;
var chained = (other = new GlideRecord('change_request'));
chained.addQuery('active', false);
// expect: CORR-UM-ASSIGN@+1
other.state = 3;
chained.updateMultiple();

// A function that sets the field may run before the write; a call by another form is still updateMultiple().
var late = new GlideRecord('incident');
function fill() {
  // expect: CORR-UM-ASSIGN@+1
  late.state = 6;
}
late.addQuery('active', false);
fill();
late['updateMultiple']();
return 1;

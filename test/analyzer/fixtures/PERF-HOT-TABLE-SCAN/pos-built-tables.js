// FIX-124: a large table whose name the script builds, keeps in a property or gets from a helper.
var TABLES = { work: 'task', notes: 'sys_journal_field' };
var built = new GlideRecord(['ta', 'sk'].join(''));
built.addQuery('short_description', 'CONTAINS', 'vpn');
// expect: PERF-HOT-TABLE-SCAN@+1
built.query();
var kept = new GlideRecord(TABLES.notes);
kept.addQuery('value', 'CONTAINS', 'vpn');
// expect: PERF-HOT-TABLE-SCAN@+1
kept.query();
function work() {
  return TABLES.work;
}
// expect: PERF-HOT-TABLE-SCAN@+1
var rows = new GlideQuery(work()).where('short_description', 'CONTAINS', 'vpn').select('number').toArray(100);
// A filter on one of its selective fields.
var one = new GlideRecord(TABLES.work);
one.addQuery('assigned_to', A4S.params.user);
one.query();
return [built.next(), kept.next(), one.next(), rows];

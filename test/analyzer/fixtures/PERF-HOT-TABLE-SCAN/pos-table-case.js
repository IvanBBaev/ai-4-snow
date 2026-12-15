// target: es5 global
// A table name in any letter case is the same table (FIX-096).
var ga = new GlideAggregate('SYS_JOURNAL_FIELD');
ga.addQuery('element', 'comments');
ga.addAggregate('COUNT');
// expect: PERF-HOT-TABLE-SCAN@+1
ga.query();
// expect: PERF-HOT-TABLE-SCAN@+1
var tasks = A4S.count('Task');
return [ga.next() && ga.getAggregate('COUNT'), tasks];

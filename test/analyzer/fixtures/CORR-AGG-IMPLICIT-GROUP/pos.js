// target: es5 global
// An aggregate on a field, without groupBy() or setGroup(false), read with one next(): the rows
// are grouped by that field and the script reads the first group only.
var out = {};
var ga = new GlideAggregate('incident');
ga.addQuery('priority', 1);
// expect: CORR-AGG-IMPLICIT-GROUP@+1
ga.addAggregate('MAX', 'opened_at');
ga.query();
out.newest = ga.next() ? ga.getAggregate('MAX', 'opened_at') : null;

var low = new GlideAggregate('incident');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
low.addAggregate('min', 'opened_at');
low.setGroup(true);
low.query();
if (low.next()) {
  out.oldest = low.getAggregate('MIN', 'opened_at');
}

var sum = new GlideAggregate('incident');
sum.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
sum.addAggregate('SUM', A4S.params.field);
sum.query();
sum.next();
out.count = Number(sum.getAggregate('COUNT'));

var tables = ['incident', 'problem'];
for (var i = 0; i < tables.length; i++) {
  var avg = new GlideAggregate(tables[i]);
  // expect: CORR-AGG-IMPLICIT-GROUP@+1
  avg.addAggregate('AVG', 'reassignment_count');
  avg.query();
  if (avg.hasNext() && avg.next()) out[tables[i]] = avg.getAggregate('AVG', 'reassignment_count');
}

// setGroup(false) after query() is too late: the rows are already grouped.
var late = new GlideAggregate('incident');
late.addQuery('priority', 1);
// expect: CORR-AGG-IMPLICIT-GROUP@+1
late.addAggregate('MAX', 'opened_at');
late.query();
// expect: CORR-QUERY-ORDER@+1
late.setGroup(false);
out.late = late.next() ? late.getAggregate('MAX', 'opened_at') : null;
return out;

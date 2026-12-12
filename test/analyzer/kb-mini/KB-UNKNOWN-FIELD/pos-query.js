// Unknown fields in conditions, encoded queries, ordering, reads and dot-walks.
var gr = new GlideRecord('incident');
// expect: KB-UNKNOWN-FIELD@+1
gr.addQuery('u_missing', 'x');
// expect: KB-UNKNOWN-FIELD@+1
gr.addEncodedQuery('active=true^u_mising_ci=1');
// expect: KB-UNKNOWN-FIELD@+1
gr.addNotNullQuery('asigned_to');
// expect: KB-UNKNOWN-FIELD@+1
gr.orderByDesc('opend_at');
gr.setLimit(10);
gr.query();
var rows = [];
while (gr.next()) {
  rows.push({
    // expect: KB-UNKNOWN-FIELD@+1
    text: gr.getValue('short_descripton'),
    // expect: KB-UNKNOWN-FIELD@+1
    nick: gr.caller_id.u_nickname.toString(),
    // expect: KB-UNKNOWN-FIELD@+1
    group: gr.getDisplayValue('assignment_group.u_region')
  });
}
var ga = new GlideAggregate('task');
// expect: KB-UNKNOWN-FIELD@+1
ga.addAggregate('COUNT', 'u_bucket');
// expect: KB-UNKNOWN-FIELD@+1
ga.groupBy('prority');
ga.query();
// expect: KB-UNKNOWN-FIELD@+1
var open = new GlideQuery('incident').where('actve', true).select('number').toArray(5);
// expect: KB-UNKNOWN-FIELD@+1
var critical = A4S.count('incident', 'activ=true^priority=1');
return { rows: rows, open: open, critical: critical };

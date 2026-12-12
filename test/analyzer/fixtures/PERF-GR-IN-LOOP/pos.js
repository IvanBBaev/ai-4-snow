// target: es5 global
var out = [];
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.setLimit(500);
gr.query();
while (gr.next()) {
  var user = new GlideRecord('sys_user');
  // expect: PERF-GR-IN-LOOP@+1
  if (user.get(gr.getValue('caller_id'))) out.push(user.getValue('name'));
  // expect: PERF-GR-IN-LOOP@+1
  var group = gr.assignment_group.getRefRecord();
  out.push(group.getValue('name'));
}
var tables = A4S.params.tables;
for (var i = 0; i < tables.length; i++) {
  var ga = new GlideAggregate(tables[i]);
  ga.addAggregate('COUNT');
  // expect: PERF-GR-IN-LOOP@+1
  ga.query();
}
tables.forEach(function (t) {
  // expect: PERF-GR-IN-LOOP@+1
  out.push(A4S.count(t, 'active=true'));
});
return out;

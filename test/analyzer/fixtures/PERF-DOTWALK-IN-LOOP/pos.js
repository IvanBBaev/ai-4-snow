// target: es5 global
var out = [];
var gr = new GlideRecord('incident');
gr.setLimit(100);
gr.query();
while (gr.next()) {
  // expect: PERF-DOTWALK-IN-LOOP@+1
  out.push(gr.caller_id.manager.name.toString());
  // expect: PERF-DOTWALK-IN-LOOP@+1
  out.push(gr.assignment_group.manager.department.getDisplayValue());
}
return out;

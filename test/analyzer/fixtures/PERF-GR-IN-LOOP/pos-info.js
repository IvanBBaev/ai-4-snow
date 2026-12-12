// target: es5 global
// A small outer loop (setLimit ≤ 50, or literal bounds) makes it info, still reported.
var out = [];
var gr = new GlideRecord('incident');
gr.setLimit(20);
gr.query();
while (gr.next()) {
  var u = new GlideRecord('sys_user');
  // expect: PERF-GR-IN-LOOP@+1
  out.push(u.get(gr.getValue('caller_id')));
}
for (var i = 0; i < 3; i++) {
  var p = new GlideRecord('problem');
  // expect: PERF-GR-IN-LOOP@+1
  out.push(p.get('number', 'PRB000000' + i));
}
return out;

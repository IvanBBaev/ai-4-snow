var T = "sys_dictionary", Q = "internal_type!=collection^nameISNOTEMPTY^elementISNOTEMPTY", A = "", N = 10000;
var S = "2026-12-01 10:00:00";
var F = ["name","element","column_label","internal_type","reference","max_length","mandatory","read_only","active","display","sys_scope","dependent_on_field","use_reference_qualifier","reference_qual","reference_qual_condition","dynamic_ref_qual","sys_id"];
var gr = new GlideRecord(T);
if (!gr.isValid()) return { missing: true, rows: [] };
var count = -1, updated = '';
try {
  var ga = new GlideAggregate(T);
  if (Q) ga.addEncodedQuery(Q);
  ga.addAggregate('COUNT');
  ga.query();
  if (ga.next()) count = parseInt(ga.getAggregate('COUNT'), 10);
} catch (e) { count = -1; }
try {
  var gm = new GlideAggregate(T);
  if (Q) gm.addEncodedQuery(Q);
  gm.addAggregate('MAX', 'sys_updated_on');
  gm.setGroup(false);
  gm.query();
  if (gm.next()) updated = String(gm.getAggregate('MAX', 'sys_updated_on') || '');
} catch (e) { updated = ''; }
if (Q) gr.addEncodedQuery(Q);
gr.addQuery('sys_updated_on', '>=', S);
if (A) gr.addQuery('sys_id', '>', A);
gr.orderBy('sys_id');
gr.setLimit(N);
gr.query();
var rows = [], first = '', last = '';
while (gr.next()) {
  var r = [];
  for (var j = 0; j < F.length; j++) { var v = gr.getValue(F[j]); r.push(v === null ? '' : String(v)); }
  rows.push(r);
  last = String(gr.getUniqueValue());
  if (!first) first = last;
}
return { rows: rows, first: first, last: last, count: count, updated: updated };
// ai-4-snow <version> discover <id> fields p1

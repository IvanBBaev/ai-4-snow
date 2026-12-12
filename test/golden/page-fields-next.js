var T = "sys_dictionary", Q = "internal_type!=collection^nameISNOTEMPTY^elementISNOTEMPTY", A = "0123456789abcdef0123456789abcdef", N = 10000;
var F = ["name","element","column_label","internal_type","reference","max_length","mandatory","read_only","active","display","sys_scope","dependent_on_field","use_reference_qualifier","reference_qual","reference_qual_condition","dynamic_ref_qual","sys_id"];
var gr = new GlideRecord(T);
if (!gr.isValid()) return { missing: true, rows: [] };
if (Q) gr.addEncodedQuery(Q);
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
return { rows: rows, first: first, last: last };
// ai-4-snow <version> discover <id> fields p2

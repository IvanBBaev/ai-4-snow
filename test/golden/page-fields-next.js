var T = "sys_dictionary", Q = "internal_type!=collection^nameISNOTEMPTY^elementISNOTEMPTY";
var F = ["name","element","column_label","internal_type","reference","max_length","mandatory","read_only","active","display","sys_scope"], O = ["name","element","sys_id"];
var gr = new GlideRecord(T);
if (!gr.isValid()) return { missing: true, rows: [] };
if (Q) gr.addEncodedQuery(Q);
for (var i = 0; i < O.length; i++) { if (gr.isValidField(O[i])) gr.orderBy(O[i]); }
gr.chooseWindow(25000, 50000);
gr.query();
var rows = [];
while (gr.next()) {
  var r = [];
  for (var j = 0; j < F.length; j++) { var v = gr.getValue(F[j]); r.push(v === null ? '' : String(v)); }
  rows.push(r);
}
return { rows: rows };

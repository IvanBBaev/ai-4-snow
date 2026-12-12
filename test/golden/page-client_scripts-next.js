var T = "sys_script_client", Q = "";
var F = ["sys_id","table","name","type","field_name","ui_type","active","sys_scope"], O = ["table","name","sys_id"];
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

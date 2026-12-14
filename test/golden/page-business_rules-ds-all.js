var T = "sys_script", Q = "", A = "", N = 10000;
var F = ["sys_id","collection","name","when","order","active","action_insert","action_update","action_delete","action_query","sys_scope","advanced","filter_condition","sys_updated_on","sys_domain","sys_overrides","sys_domain_path"];
var gr = new GlideRecord(T);
if (!gr.isValid()) return { missing: true, rows: [] };
var V = [];
for (var k = 0; k < F.length; k++) V.push(gr.isValidField(F[k]));
var count = -1, updated = '';
if (Q) gr.addEncodedQuery(Q);
if (A) gr.addQuery('sys_id', '>', A);
gr.orderBy('sys_id');
gr.setLimit(N);
if (typeof gr.queryNoDomain === 'function') gr.queryNoDomain(); else gr.query();
var rows = [], first = '', last = '';
while (gr.next()) {
  var r = [];
  for (var j = 0; j < F.length; j++) { var v = V[j] ? gr.getValue(F[j]) : null; r.push(v === null ? '' : String(v)); }
  rows.push(r);
  last = String(gr.getUniqueValue());
  if (!first) first = last;
}
return { rows: rows, first: first, last: last, count: count, updated: updated };
// ai-4-snow <version> discover <id> business_rules p1 domains=all

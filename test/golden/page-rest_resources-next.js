var T = "sys_ws_operation", Q = "", A = "0123456789abcdef0123456789abcdef", N = 10000;
var F = ["sys_id","web_service_definition","name","http_method","relative_path","operation_uri","requires_authentication","requires_acl_authorization","active","sys_scope","sys_updated_on"];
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
// ai-4-snow <version> discover <id> rest_resources p2

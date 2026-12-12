var T = "sys_ws_operation", Q = "", A = "", N = 10000;
var F = ["sys_id","web_service_definition","name","http_method","relative_path","operation_uri","requires_authentication","requires_acl_authorization","active","sys_scope","sys_updated_on"];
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
// ai-4-snow <version> discover <id> rest_resources p1

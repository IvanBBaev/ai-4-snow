// expect-none
// FIX-034: on a record whose table is not a literal only labels are checked, and of a name with
// several values only its labels: field names, a misspelt lower-case name and a member read pass.
function report(table) {
  var gr = new GlideRecord(table);
  gr.addQuery('assignment_group', 'network');
  gr.addQuery('u_missing', 'x');
  gr.addEncodedQuery('activ=true^u_other=1');
  gr.orderBy('opened_at');
  gr.setLimit(5);
  gr.query();
  var out = [];
  while (gr.next()) out.push(gr.getValue('u_missing') + gr.Active);
  return out;
}
var f = 'assignment_group';
if (A4S.params.mine) f = 'caller_id';
var inc = new GlideRecord(A4S.params.table || 'incident');
inc.addQuery(f, A4S.params.who);
inc.addQuery('u_missing', 'x');
inc.setLimit(5);
inc.query();
return [report(A4S.params.table), inc.next()];

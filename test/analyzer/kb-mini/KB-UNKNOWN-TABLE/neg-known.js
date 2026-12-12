// expect-none
// Known tables, views, names the script checks first, and names not known statically.
var probe = new GlideRecord('u_maybe_there');
if (!probe.isValid()) return 'no such table';
if (gs.tableExists('u_other')) {
  var other = new GlideRecord('u_other');
  other.setLimit(1);
  other.query();
}
var dynamic = new GlideRecord(A4S.params.table);
var view = new GlideRecord('u_incident_view');
var server = new GlideAggregate('cmdb_ci_server');
var users = new GlideQuery('sys_user').where('active', true).select('name').toArray(5);
var counts = [A4S.count('incident'), A4S.count(A4S.params.table, 'active=true')];
return [dynamic.getTableName(), view.getTableName(), server.getTableName(), users.length, counts];

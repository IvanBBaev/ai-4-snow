// target: es5 global
// expect-none
// An ordinary write through a helper whose record's query names sys_scope as a field: the field
// argument of a typed record's query method names no table.
function deactivate(r) {
  r.setValue('active', false);
  r.update();
}
var id = 'abc';
var si = new GlideRecord('sys_script_include');
si.addQuery('sys_scope', id);
si.addEncodedQuery('sys_scope.scope=x_acme_app^active=true');
si.orderBy('sys_scope');
si.query();
while (si.next()) deactivate(si);
// A GlideQuery read whose where, whereNotNull and select name sys_scope as a field.
var count = new GlideQuery('sys_metadata').where('sys_scope', id).whereNotNull('sys_scope').select('sys_scope', 'name').count();
var keys = [count + '_' + id, id + '_done'];

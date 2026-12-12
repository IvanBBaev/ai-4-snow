// expect-none
// Own, inherited and system fields, dot-walks, pseudo-fields, downcasts, guarded and dynamic names.
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.addQuery('caller_id.manager.name', 'STARTSWITH', 'A');
gr.addEncodedQuery('priority<=2^assigned_toISNOTEMPTY^ORDERBYDESCopened_at');
gr.addNotNullQuery('assignment_group');
gr.addQuery(A4S.params.field, 'x');
if (gr.isValidField('u_optional')) gr.addQuery('u_optional', 'x');
gr.orderByDesc('sys_updated_on');
gr.setLimit(5);
gr.query();
var out = [];
while (gr.next()) {
  out.push({
    number: gr.number.toString(),
    caller: gr.caller_id.getDisplayValue(),
    manager: gr.caller_id.manager.name + '',
    id: gr.sys_id + '',
    cls: gr.getValue('sys_class_name'),
    shown: gr.getDisplayValue(),
    label: gr.sys_meta.label + '',
    group: gr.getElement('assignment_group.name').toString(),
    length: gr.short_description.toString().length
  });
}
var t = new GlideRecord('task');
t.addEncodedQuery('ref_incident.caller_id.email=a@example.com');
t.addQuery('parent.number', 'INC0010001');
var view = new GlideRecord('u_incident_view');
view.addQuery('inc_number', 'INC0010001');
var server = new GlideRecord('cmdb_ci_server');
server.addQuery('os', 'Linux');
server.addQuery('name', 'web-01');
var counts = [A4S.count('incident', 'active=true^priority<=2^caller_id.name=Abel Tuter'), A4S.count('incident', A4S.params.query)];
return [out, counts];

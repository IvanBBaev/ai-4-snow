// The ten most recently updated change requests, newest first.
var rows = [];
var gr = new GlideRecord('change_request');
gr.addEncodedQuery('sys_updated_on>=javascript:gs.daysAgoStart(7)');
gr.orderByDesc('sys_updated_on');
gr.setLimit(10);
gr.query();
while (gr.next()) {
  rows.push({
    number: gr.getValue('number'),
    state: gr.getDisplayValue('state'),
    assignedTo: gr.getDisplayValue('assigned_to'),
    updated: gr.getValue('sys_updated_on')
  });
}
return rows;

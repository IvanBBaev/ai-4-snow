// Open incidents not updated for 30 days, with their age in days.
var now = new GlideDateTime();
var result = [];
var gr = new GlideRecord('incident');
gr.addActiveQuery();
gr.addQuery('sys_updated_on', '<', gs.daysAgoStart(30));
gr.orderBy('sys_updated_on');
gr.setLimit(100);
gr.query();
while (gr.next()) {
  var updated = new GlideDateTime(gr.getValue('sys_updated_on'));
  var ageMs = now.getNumericValue() - updated.getNumericValue();
  result.push({
    number: gr.getValue('number'),
    group: gr.assignment_group.getDisplayValue(),
    ageDays: Math.floor(ageMs / 86400000)
  });
}
return { total: result.length, incidents: result };

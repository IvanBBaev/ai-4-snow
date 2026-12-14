// Recent change requests read through the instance's own classes, each held in a variable named
// like its class.
var ciUtils = new CIUtils();
var helper = new Helper();
var rows = [];
var gr = new GlideRecord('change_request');
gr.addEncodedQuery('sys_updated_on>=javascript:gs.daysAgoStart(7)');
gr.orderByDesc('sys_updated_on');
gr.setLimit(10);
gr.query();
while (gr.next()) {
  var changeRequest = new ChangeRequest(gr);
  rows.push({
    number: gr.getValue('number'),
    state: gr.getDisplayValue('state'),
    model: typeof changeRequest
  });
}
return { rows: rows, utils: typeof ciUtils, helper: typeof helper };

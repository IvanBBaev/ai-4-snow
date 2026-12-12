// target: es5 global
var ids = [];
var rows = [];
var byNumber = {};
var gr = new GlideRecord('incident');
gr.setLimit(10);
gr.query();
while (gr.next()) {
  // expect: CORR-PUSH-ELEMENT@+1
  ids.push(gr.sys_id);
  // expect: CORR-PUSH-ELEMENT@+1
  rows.push({ number: gr.number, state: gr.getValue('state') });
  var row = {};
  // expect: CORR-PUSH-ELEMENT@+1
  row.caller = gr.caller_id;
  // expect: CORR-PUSH-ELEMENT@+1
  byNumber[gr.getValue('number')] = gr.short_description;
}
return { ids: ids, rows: rows, byNumber: byNumber, row: row };

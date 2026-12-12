// expect-none
// Stored values, numbers, non-equality operators, fields without choices and dynamic values.
var gr = new GlideRecord('incident');
gr.addQuery('state', 7);
gr.addQuery('state', '!=', '6');
gr.addQuery('priority', '<=', 2);
gr.addQuery('category', A4S.params.category);
gr.addQuery('short_description', 'Closed');
gr.addEncodedQuery('stateIN6,7^categoryINsoftware,hardware^state=^stateISNOTEMPTY');
gr.addQuery('category', 'CONTAINS', 'soft');
gr.setLimit(10);
gr.query();
return gr.getRowCount();

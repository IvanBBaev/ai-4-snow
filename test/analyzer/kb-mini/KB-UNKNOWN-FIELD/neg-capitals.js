// expect-none
// FIX-010: not field names: full-text searches, and members with capitals that name no field in
// lower case either (method references).
var gr = new GlideRecord('incident');
gr.addQuery('123TEXTQUERY321', 'printer');
gr.addQuery('IR_AND_OR_QUERY', 'printer');
gr.setLimit(5);
gr.query();
var methods = typeof gr.getValue === 'function' && typeof gr.getUniqueValue === 'function';
return [gr.next(), methods];

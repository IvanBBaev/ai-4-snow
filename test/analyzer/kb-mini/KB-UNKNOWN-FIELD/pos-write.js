// options: rollback
// Writes to fields the table does not have are silently ignored by the platform.
var gr = new GlideRecord('incident');
gr.initialize();
// expect: KB-UNKNOWN-FIELD@+1
gr.u_missing = 'x';
// expect: KB-UNKNOWN-FIELD@+1
gr.setValue('short_desc', 'Printer down');
gr.setValue('short_description', 'Printer down');
return gr.insert();

// A display value compared to a reference field, which stores a sys_id.
var gr = new GlideRecord('incident');
// expect: KB-REFERENCE-LITERAL@+1
gr.addQuery('caller_id', 'Abel Tuter');
// expect: KB-REFERENCE-LITERAL@+1
gr.addEncodedQuery('assigned_to=Beth Anglin');
gr.setLimit(10);
gr.query();
return gr.getRowCount();

// FIX-012: a value that is no sys_id, compared with a reference field by a negated operator,
// excludes nothing: the condition matches every row whose field has a value. In a list beside a
// sys_id, only that value is void (kb.test.js checks each message).
var gr = new GlideRecord('incident');
// expect: KB-REFERENCE-LITERAL@+1
gr.addQuery('assigned_to', '!=', 'admin');
// expect: KB-REFERENCE-LITERAL@+1 KB-REFERENCE-LITERAL@+1
gr.addEncodedQuery('active=true^assigned_toNOT INadmin,guest');
// expect: KB-REFERENCE-LITERAL@+1
gr.addQuery('assigned_to', 'NOT IN', '0123456789abcdef0123456789abcdef,admin');
// expect: KB-REFERENCE-LITERAL@+1
gr.addQuery('assigned_to', 'IN', '0123456789abcdef0123456789abcdef,admin');
gr.setLimit(10);
gr.query();
// expect: KB-REFERENCE-LITERAL@+1
var managed = new GlideQuery('incident').where('caller_id.manager', '!=', 'admin').select('number').toArray(5);
return [gr.getRowCount(), managed];

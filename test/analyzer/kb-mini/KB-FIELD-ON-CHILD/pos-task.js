// Fields that only child tables of task define.
var t = new GlideRecord('task');
// expect: KB-FIELD-ON-CHILD@+1
t.addQuery('caller_id', '681ccaf9c0a8016400b98a06818d57c7');
// expect: KB-FIELD-ON-CHILD@+1
t.addEncodedQuery('active=true^category=software');
t.setLimit(10);
t.query();
var out = [];
// expect: KB-FIELD-ON-CHILD@+1
while (t.next()) out.push(t.getValue('known_error'));
return out;

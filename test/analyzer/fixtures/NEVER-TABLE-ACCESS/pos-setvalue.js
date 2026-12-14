// target: es5 global
var name = 'sys_' + 'db_object';
var t = new GlideRecord(name);
t.get('name', 'x_acme_request');
t.setValue('WS_ACCESS', false);
t.read_access.setValue(false);
// expect: NEVER-TABLE-ACCESS@+1
t.update();

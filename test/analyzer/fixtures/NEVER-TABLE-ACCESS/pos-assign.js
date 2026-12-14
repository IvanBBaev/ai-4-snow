// target: es5 global
var t = new GlideRecord('sys_db_object');
t.get('name', 'x_acme_request');
t.create_access = false;
// expect: NEVER-TABLE-ACCESS@+1
t.update();

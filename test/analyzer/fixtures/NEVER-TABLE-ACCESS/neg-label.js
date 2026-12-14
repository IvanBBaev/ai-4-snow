// target: es5 global
// expect-none
var t = new GlideRecord('sys_db_object');
t.get('name', 'x_acme_request');
t.label = 'Requests';
t.setValue('is_extendable', true);
t.update();
var tables = new GlideRecord('sys_db_object');
tables.addQuery('create_access', true);
tables.query();
var names = [];
while (tables.next()) names.push(tables.getValue('name'));

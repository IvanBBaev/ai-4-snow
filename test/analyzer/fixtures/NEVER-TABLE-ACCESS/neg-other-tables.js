// target: es5 global
// expect-none
var settings = new GlideRecord('x_acme_settings');
settings.initialize();
settings.create_access = true;
settings.insert();
var t = new GlideRecord('sys_db_object');
t.get('name', 'x_acme_request');
t.deleteRecord();

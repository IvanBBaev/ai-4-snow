// target: es5 global
// expect-none
var settings = new GlideRecord('sys_properties');
settings.get('name', 'x_acme.flag');
settings.value = 'true';
settings.update();
var access = new GlideRecord('x_acme_ip_access');
access.initialize();
access.insert();

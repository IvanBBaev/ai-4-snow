// target: es5 global
// expect-none
var production = gs.getProperty('glide.installation.production', 'false');
var role = gs.getProperty('glide.script_processor.admin');
gs.setProperty('glide.security.strict_elevate_privilege', 'true');
gs.setProperty('x_acme.rollback.window', '5');
gs.setProperty('glide.rollbacks', 'x');
gs.setProperty('ai4snow.policy', 'x');
var name = gs.getProperty('x_acme.property_name');
gs.setProperty(name, 'x');
var ip = new GlideRecord('ip_access');
ip.addQuery('active', true);
ip.query();

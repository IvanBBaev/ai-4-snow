// target: es5 global
// expect: WRITE-SCHEMA@+1
var tc = new GlideTableCreator('u_tmp', 'Temp');
// expect: WRITE-SCHEMA@+1
new GlidePluginManager().activatePlugin('com.x_acme.plugin');
var d = new GlideRecord('sys_dictionary');
d.name = 'incident';
// WRITE-SCHEMA is a named group (B-259): its own rule ID, not the sys_* catch-all.
// expect: WRITE-SCHEMA@+1
d.insert();

// target: es5 global
// expect: WRITE-SCHEMA@+1
var tc = new GlideTableCreator('u_tmp', 'Temp');
// expect: WRITE-SCHEMA@+1
new GlidePluginManager().activatePlugin('com.x_acme.plugin');
var d = new GlideRecord('sys_dictionary');
d.name = 'incident';
// expect: WRITE-SCHEMA@+1 WRITE-SECURITY-TABLE@+1
d.insert();

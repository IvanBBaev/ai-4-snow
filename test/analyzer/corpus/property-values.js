// Read a few system properties.
var names = ['glide.ui.session_timeout', 'glide.product.name', 'glide.sys.date_format'];
var values = {};
for (var i = 0; i < names.length; i++) {
  values[names[i]] = gs.getProperty(names[i], '(not set)');
}
values.instanceName = gs.getProperty('instance_name');
return values;

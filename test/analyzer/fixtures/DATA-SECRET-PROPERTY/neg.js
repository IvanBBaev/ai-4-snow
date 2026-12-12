// target: es5 global
// expect-none
var uri = gs.getProperty('glide.servlet.uri');
var reset = gs.getProperty('glide.password.reset.enabled');
var expiry = gs.getProperty('x_acme.token.expiry_days', '30');
var dynamic = gs.getProperty(propertyName);
var local = config.getProperty('x_acme.password');

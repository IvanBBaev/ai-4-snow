// target: es5 global
// expect-none
// FIX-063: GlideProperties' reads write nothing.
var flag = GlideProperties.get('x_acme.flag', 'false');
var mode = global.GlideProperties.get('x_acme.mode', 'off');
return flag + ' ' + mode;

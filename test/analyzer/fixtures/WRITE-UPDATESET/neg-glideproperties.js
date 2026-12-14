// target: es5 global
// expect-none
// FIX-063: GlideProperties.set is a property write (WRITE-PROPERTY), never an update-set switch.
GlideProperties.set('x_acme.flag', 'true');
var props = GlideProperties;
props.set('x_acme.flag', 'false');
global.GlideProperties.set('x_acme.mode', 'on');
GlideProperties['set']('x_acme.mode', 'off');
return GlideProperties.get('x_acme.mode', 'off');

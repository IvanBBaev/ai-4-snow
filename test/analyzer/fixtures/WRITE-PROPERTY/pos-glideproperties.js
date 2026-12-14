// target: es5 global
// FIX-063: GlideProperties.set changes a system property, as gs.setProperty does: on the class, an
// alias, global., a computed name, and on a value the analyzer cannot type in a script that names
// the class.
// expect: WRITE-PROPERTY@+1
GlideProperties.set('x_acme.flag', 'true');
var props = GlideProperties;
// expect: WRITE-PROPERTY@+1
props.set('x_acme.flag', 'false');
// expect: WRITE-PROPERTY@+1
global.GlideProperties.set('x_acme.mode', 'on');
// expect: WRITE-PROPERTY@+1
GlideProperties['s' + 'et']('x_acme.mode', 'off');
function save(target, name, value) {
  // expect: WRITE-PROPERTY@+1
  target.set(name, value);
}
save(GlideProperties, 'x_acme.flag', 'true');

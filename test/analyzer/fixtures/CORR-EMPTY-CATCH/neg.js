// target: es5 global
// expect-none
var n = 0;
try {
  n = Number(gs.getProperty('x_acme.limit'));
} catch (e) {
  // the property may not exist on older instances
}
try {
  n++;
} catch (e) {
  gs.error(String(e));
}
return n;

// target: es5 global
// expect-none
function close(id) {
  var gr = new GlideRecord('incident');
  if (!gr.get(id)) return false;
  gr.state = 7;
  gr.update();
  return true;
}
var shared = new GlideRecord('problem');
function resolve(number) {
  if (!shared.get('number', number)) return false;
  shared.state = 4;
  return A4S.mustUpdate(shared);
}
return [close('abc'), resolve('PRB0000001')];

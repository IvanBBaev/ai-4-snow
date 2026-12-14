// target: es5 global
var names = ['a', 'b'];
for (var i = 0; i < names.length; i++) {
  var rec = new GlideRecord('incident');
  rec.short_description = names[i];
  // expect: CORR-UPDATE-UNLOADED@+1
  rec.update();
}
function save(text) {
  var gr = new GlideRecord('incident');
  gr.short_description = text;
  // expect: CORR-UPDATE-UNLOADED@+1
  return gr.update();
}
var twice = new GlideRecord('incident');
twice.state = 1;
// expect: CORR-UPDATE-UNLOADED@+1
twice.update();
twice.state = 2;
twice.update();
return save('x');

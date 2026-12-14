// target: es5 global
// A get() in a helper function: the analyzer does not follow it, so the write stays uncertain.
function load(record, id) {
  return record.get(id);
}
var gr = new GlideRecord('incident');
if (load(gr, 'abc')) {
  gr.state = 7;
  // expect: CORR-UPDATE-UNLOADED@+1
  gr.update();
}
var shared = new GlideRecord('problem');
function find(number) {
  return shared.get('number', number);
}
if (find('PRB0000001')) {
  // expect: CORR-UPDATE-UNLOADED@+1
  shared.update();
}
function close(id) {
  var rec = new GlideRecord('incident');
  rec.get(id);
  rec.state = 7;
  // expect: CORR-UPDATE-UNLOADED@+1
  rec.update();
}
close('abc');
var touched = new GlideRecord('incident');
function touch(record) {
  record.work_notes = 'seen';
}
touch(touched);
// expect: CORR-UPDATE-UNLOADED@+1
touched.update();
return 1;

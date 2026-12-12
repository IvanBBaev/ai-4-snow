// target: es5 global
var gr = new GlideRecord('incident');
function call(rec, method) {
  // expect: EXEC-DYNAMIC-MEMBER@+1
  return rec[method]();
}
// expect: EXEC-DYNAMIC-MEMBER@+1
this[name]('x');
// expect: EXEC-DYNAMIC-MEMBER@+1
var del = gr.deleteRecord;
// expect: EXEC-DYNAMIC-MEMBER@+1
gs.setProperty.call(gs, 'a', 'b');
// expect: EXEC-DYNAMIC-MEMBER@+1
handler.apply(gr, []);
// expect: EXEC-DYNAMIC-MEMBER@+1
var api = sn_ws[name];
// expect: EXEC-DYNAMIC-MEMBER@+1
with (gr) {
  get(id);
}

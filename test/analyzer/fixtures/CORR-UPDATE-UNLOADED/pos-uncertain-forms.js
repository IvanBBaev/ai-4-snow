// target: es5 global
var gr = new GlideRecord('incident');
var alias = gr;
gr.get('abc');
// expect: CORR-UPDATE-UNLOADED@+1
alias.update();
var first = new GlideRecord('incident');
var old = first;
first = new GlideRecord('incident');
if (first.get('abc')) {
  // expect: CORR-UPDATE-UNLOADED@+1
  old.update();
}
var a = new GlideRecord('incident');
a.get('abc');
// expect: CORR-UPDATE-UNLOADED@+1
a['update']();
var b = new GlideRecord('incident');
b.get('abc');
var method = 'delete' + 'Record';
// expect: CORR-UPDATE-UNLOADED@+1
b[method]();
var c = new GlideRecord('incident');
c.get('abc');
var api = A4S;
// expect: CORR-UPDATE-UNLOADED@+1
api.mustUpdate(c);
var d = new GlideRecord('incident');
d.get('abc');
// expect: CORR-UPDATE-UNLOADED@+1
d.update.call(d);
var inc = new GlideRecord('incident');
if (!inc.get('abc')) return null;
var caller = inc.caller_id.getRefRecord();
caller.name = 'x';
// expect: CORR-UPDATE-UNLOADED@+1
caller.update();
return 1;
